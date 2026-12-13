import {
    brotliDecompressSync,
    gunzipSync,
    inflateSync,
} from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
    createCompressionMiddleware,
    createErrorResponse,
    createLoggerMiddleware,
    createRateLimiter,
    routeRegistry,
    runMiddlewareChain,
    type Middleware,
    type RequestContext,
} from "../src/index.ts";

const context: RequestContext = {
    method: "GET",
    url: "/journeys?page=2",
    path: "/journeys",
    params: {},
    query: { page: "2" },
    headers: { "user-agent": "test-agent" },
    body: undefined,
    ip: "127.0.0.1",
    routeName: "journeys.index",
};

// Les timers du rate limiter sont simulés dans certains tests; on restaure l'horloge réelle ensuite.
afterEach(() => {
    vi.useRealTimers();
});

describe("Chaîne middleware", () => {
    it("exécute les middlewares en oignon autour du contrôleur", async () => {
        const order: string[] = [];

        const wrap = (name: string): Middleware => async (_context, next) => {
            order.push(`${name}:avant`);
            const response = await next();
            order.push(`${name}:après`);
            return response;
        };

        const response = await runMiddlewareChain(
            context,
            [wrap("global"), wrap("groupe"), wrap("route")],
            () => {
                order.push("contrôleur");
                return { body: "ok" };
            }
        );

        expect(order).toEqual([
            "global:avant",
            "groupe:avant",
            "route:avant",
            "contrôleur",
            "route:après",
            "groupe:après",
            "global:après",
        ]);
        expect(response).toEqual({ body: "ok" });
    });

    it("permet d'interrompre la chaîne sans appeler le contrôleur", async () => {
        // Un middleware peut répondre directement, par exemple pour refuser une requête.
        const controller = vi.fn(() => ({ body: "controller" }));
        const stop: Middleware = () =>
            createErrorResponse(401, "UNAUTHORIZED", "Unauthorized");

        const response = await runMiddlewareChain(
            context,
            [stop],
            controller
        );

        expect(response.status).toBe(401);
        expect(controller).not.toHaveBeenCalled();
    });

    it("attend la fin de next même si le middleware ne l'attend pas explicitement", async () => {
        let controllerFinished = false;
        const middleware: Middleware = (_context, next) => {
            void next();
            return { body: "middleware response" };
        };

        const response = await runMiddlewareChain(
            context,
            [middleware],
            async () => {
                await Promise.resolve();
                controllerFinished = true;
                return { body: "controller response" };
            }
        );

        expect(controllerFinished).toBe(true);
        expect(response).toEqual({ body: "middleware response" });
    });

    it("permet à un middleware de convertir une erreur de next en réponse", async () => {
        const recovery: Middleware = async (_context, next) => {
            try {
                return await next();
            } catch {
                return {
                    status: 503,
                    body: { error: "Service Unavailable" },
                };
            }
        };

        const response = await runMiddlewareChain(
            context,
            [recovery],
            () => {
                throw new Error("downstream failure");
            }
        );

        expect(response.status).toBe(503);
    });

    it.each(["avant next", "après next"])(
        "propage les erreurs asynchrones %s",
        async (failurePoint) => {
            const failure: Middleware = async (_context, next) => {
                if (failurePoint === "avant next") {
                    await Promise.resolve();
                    throw new Error("middleware failure");
                }

                await next();
                await Promise.resolve();
                throw new Error("middleware failure");
            };

            await expect(
                runMiddlewareChain(context, [failure], () => ({
                    body: "ok",
                }))
            ).rejects.toThrow("middleware failure");
        }
    );

    it("empêche un middleware d'appeler next plusieurs fois", async () => {
        const middleware: Middleware = async (_context, next) => {
            await next();
            return next();
        };

        await expect(
            runMiddlewareChain(context, [middleware], () => ({ body: "ok" }))
        ).rejects.toThrow("next() ne peut être appelée qu'une seule fois");
    });

    it("attend la suite avant de propager l'erreur d'un middleware qui n'a pas attendu next", async () => {
        const order: string[] = [];
        const middleware: Middleware = async (_context, next) => {
            void next();
            throw new Error("middleware");
        };

        await expect(
            runMiddlewareChain(context, [middleware], async () => {
                await new Promise((resolve) => setTimeout(resolve, 5));
                order.push("contrôleur terminé");
                throw new Error("contrôleur");
            })
        ).rejects.toThrow("middleware");
        // La suite a fini avant que l'erreur remonte, et son propre échec n'est pas laissé sans gestion.
        expect(order).toEqual(["contrôleur terminé"]);
    });
});

describe("Rate limiter", () => {
    it("limite par IP, renvoie Retry-After et libère l'entrée à expiration", async () => {
        // L'horloge simulée rend l'expiration reproductible sans attendre une vraie seconde.
        vi.useFakeTimers();
        const limiter = createRateLimiter({
            maxRequests: 1,
            windowMs: 1000,
        });
        const next = vi.fn(async () => ({ body: "accepted" }));

        expect(await limiter(context, next)).toEqual({ body: "accepted" });

        const blocked = await limiter(context, next);

        expect(blocked.status).toBe(429);
        expect(blocked.headers?.["Retry-After"]).toBe("1");
        expect(next).toHaveBeenCalledTimes(1);
        expect(limiter.trackedClientCount()).toBe(1);

        await vi.advanceTimersByTimeAsync(1001);

        expect(limiter.trackedClientCount()).toBe(0);
        expect(await limiter(context, next)).toEqual({ body: "accepted" });

        limiter.clear();
        expect(limiter.trackedClientCount()).toBe(0);
        expect(vi.getTimerCount()).toBe(0);
    });

    it("isole les compteurs par adresse IP", async () => {
        const limiter = createRateLimiter({
            maxRequests: 1,
            windowMs: 1000,
        });

        await limiter(context, async () => ({ body: "first" }));
        const secondIp = { ...context, ip: "127.0.0.2" };

        expect(
            await limiter(secondIp, async () => ({ body: "second" }))
        ).toEqual({ body: "second" });

        limiter.clear();
    });

    it("nettoie les timers enregistrés quand le registre est vidé", async () => {
        vi.useFakeTimers();
        routeRegistry.clear();
        const limiter = createRateLimiter({
            maxRequests: 1,
            windowMs: 1000,
        });
        routeRegistry.use(limiter);

        await limiter(context, async () => ({ body: "accepted" }));
        expect(vi.getTimerCount()).toBe(1);

        routeRegistry.clear();

        expect(limiter.trackedClientCount()).toBe(0);
        expect(vi.getTimerCount()).toBe(0);
    });

    it("garde les demandes récentes quand la plus ancienne sort de la fenêtre", async () => {
        vi.useFakeTimers();
        const limiter = createRateLimiter({ maxRequests: 2, windowMs: 1000 });
        const next = vi.fn(async () => ({ body: "accepted" }));

        await limiter(context, next);
        await vi.advanceTimersByTimeAsync(500);
        await limiter(context, next);
        expect((await limiter(context, next)).status).toBe(429);

        // La première demande expire : il reste la seconde, le client est encore suivi.
        await vi.advanceTimersByTimeAsync(501);
        expect(limiter.trackedClientCount()).toBe(1);
        expect(await limiter(context, next)).toEqual({ body: "accepted" });

        limiter.clear();
    });

    it("repart de zéro quand toutes les demandes ont expiré avant leur timer", async () => {
        vi.useFakeTimers();
        const limiter = createRateLimiter({ maxRequests: 1, windowMs: 1000 });
        const next = vi.fn(async () => ({ body: "accepted" }));

        await limiter(context, next);
        // L'horloge avance sans exécuter les timers : l'entrée existe encore, mais elle est périmée.
        vi.setSystemTime(Date.now() + 5000);

        expect(await limiter(context, next)).toEqual({ body: "accepted" });
        expect(vi.getTimerCount()).toBe(1);

        limiter.clear();
    });

    it("regroupe sous une même clé les requêtes sans adresse IP", async () => {
        const limiter = createRateLimiter({ maxRequests: 1, windowMs: 1000 });
        const { ip: _ip, ...withoutIp } = context;

        await limiter(withoutIp, async () => ({ body: "first" }));

        expect((await limiter(withoutIp, async () => ({ body: "second" }))).status).toBe(429);

        limiter.clear();
    });

    it.each([0, 1.5])("rejette maxRequests = %s", (maxRequests) => {
        expect(() => createRateLimiter({ maxRequests, windowMs: 1000 })).toThrow("maxRequests");
    });

    it("rejette une fenêtre incompatible avec setTimeout", () => {
        expect(() =>
            createRateLimiter({
                maxRequests: 1,
                windowMs: 2_147_483_648,
            })
        ).toThrow("windowMs");
    });
});

describe("Logger", () => {
    it("journalise la durée, la requête, le statut et le nom de route", async () => {
        // On injecte un logger espion pour vérifier les données sans écrire dans la console.
        const log = vi.fn();
        const middleware = createLoggerMiddleware(log);

        const response = await middleware(context, async () => ({
            status: 201,
            body: "created",
        }));

        expect(response.status).toBe(201);
        expect(log).toHaveBeenCalledWith({
            durationMs: expect.any(Number),
            ip: "127.0.0.1",
            url: "/journeys",
            userAgent: "test-agent",
            status: 201,
            routeName: "journeys.index",
        });
    });

    it("journalise le statut 500 si la suite échoue", async () => {
        const log = vi.fn();
        const middleware = createLoggerMiddleware(log);

        await expect(
            middleware(context, async () => {
                throw new Error("downstream error");
            })
        ).rejects.toThrow("downstream error");

        expect(log).toHaveBeenCalledWith(
            expect.objectContaining({ status: 500 })
        );
    });
});

describe("Logger par défaut", () => {
    it("écrit une ligne JSON sans les champs absents de la requête", async () => {
        const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
        const minimal: RequestContext = {
            method: "GET",
            url: "/health",
            path: "/health",
            params: {},
            query: {},
            headers: {},
            body: undefined,
        };

        await createLoggerMiddleware()(minimal, async () => ({ body: "ok" }));

        expect(info).toHaveBeenCalledTimes(1);
        const record: unknown = JSON.parse(String(info.mock.calls[0]?.[0]));

        expect(record).toEqual({ durationMs: expect.any(Number), url: "/health", status: 200 });
        info.mockRestore();
    });
});

describe("Compression", () => {
    it("respecte q=0 et un joker Accept-Encoding", async () => {
        // q=0 refuse explicitement un format; "*" accepte les formats non listés.
        const middleware = createCompressionMiddleware({
            minimumSizeBytes: 1,
        });

        const wildcard = await middleware(
            { ...context, headers: { "accept-encoding": "*;q=0.5" } },
            async () => ({ body: { text: "compressible ".repeat(20) } })
        );
        expect(wildcard.headers?.["Content-Encoding"]).toBe("br");

        const refused = await middleware(
            {
                ...context,
                headers: {
                    "accept-encoding": "gzip;q=0, *;q=1",
                },
            },
            async () => ({ body: { text: "compressible ".repeat(20) } })
        );
        expect(refused.headers?.["Content-Encoding"]).not.toBe("gzip");
    });

    it("conserve et complète un en-tête Vary existant", async () => {
        // Les caches doivent varier selon l'encodage tout en gardant les dimensions existantes.
        const middleware = createCompressionMiddleware({
            minimumSizeBytes: 1,
        });
        const result = await middleware(
            { ...context, headers: { "accept-encoding": "gzip" } },
            async () => ({
                headers: { Vary: "Origin", "X-Test": "keep" },
                body: { text: "compressible ".repeat(20) },
            })
        );

        expect(result.headers?.["Vary"]).toBe(
            "Origin, Accept-Encoding"
        );
        expect(result.headers?.["X-Test"]).toBe("keep");
    });

    it.each([
        ["gzip;q=1, br;q=0.2", "gzip"],
        ["gzip;q=0.3, br;q=0.9", "br"],
        ["deflate;q=1, gzip;q=0", "deflate"],
    // On décompresse le résultat pour vérifier aussi que les octets sont valides.
    ])("choisit l'encodage selon Accept-Encoding: %s", async (accept, encoding) => {
        const middleware = createCompressionMiddleware({
            minimumSizeBytes: 1,
        });
        const requestContext = {
            ...context,
            headers: { "accept-encoding": accept },
        };
        const result = await middleware(requestContext, async () => ({
            body: { text: "compressible ".repeat(20) },
        }));

        expect(result.headers?.["Content-Encoding"]).toBe(encoding);
        expect(result.headers?.["Vary"]).toBe("Accept-Encoding");
        expect(result.body).toBeInstanceOf(Uint8Array);

        if (!(result.body instanceof Uint8Array)) {
            throw new Error("Le corps compressé doit être un tableau d'octets");
        }

        const compressed = Buffer.from(result.body);
        const decompressed =
            encoding === "gzip"
                ? gunzipSync(compressed)
                : encoding === "br"
                  ? brotliDecompressSync(compressed)
                  : inflateSync(compressed);

        expect(JSON.parse(decompressed.toString("utf8"))).toEqual({
            text: "compressible ".repeat(20),
        });
    });

    it("ne compresse pas si le client ne l'accepte pas ou si le corps est trop court", async () => {
        const noEncoding = createCompressionMiddleware({
            minimumSizeBytes: 1,
        });
        const unsupported = await noEncoding(
            { ...context, headers: { "accept-encoding": "identity" } },
            async () => ({ body: { ok: true } })
        );

        expect(unsupported.headers?.["Vary"]).toBe("Accept-Encoding");
        expect(unsupported.headers?.["Content-Encoding"]).toBeUndefined();

        const tooShort = await createCompressionMiddleware({
            minimumSizeBytes: 1000,
        })(
            { ...context, headers: { "accept-encoding": "gzip" } },
            async () => ({ body: { ok: true } })
        );

        expect(tooShort.headers?.["Content-Encoding"]).toBeUndefined();
    });

    const largeBody = { text: "x".repeat(2000) };

    it("applique les valeurs par défaut : active, à partir de 1 024 octets", async () => {
        const middleware = createCompressionMiddleware();
        const small = await middleware(
            { ...context, headers: { "accept-encoding": "gzip" } },
            async () => ({ body: { ok: true } })
        );
        const large = await middleware(
            { ...context, headers: { "accept-encoding": "gzip" } },
            async () => ({ body: largeBody })
        );

        expect(small.headers?.["Content-Encoding"]).toBeUndefined();
        expect(large.headers?.["Content-Encoding"]).toBe("gzip");
    });

    it.each([-1, 1.5])("rejette minimumSizeBytes = %s", (minimumSizeBytes) => {
        expect(() => createCompressionMiddleware({ minimumSizeBytes })).toThrow("minimumSizeBytes");
    });

    it("laisse la réponse intacte quand la compression est désactivée", async () => {
        const response = { body: largeBody };
        const result = await createCompressionMiddleware({ enabled: false })(
            { ...context, headers: { "accept-encoding": "gzip" } },
            async () => response
        );

        expect(result).toBe(response);
    });

    it("ne compresse pas un type qui ne s'y prête pas, comme une image", async () => {
        const result = await createCompressionMiddleware({ minimumSizeBytes: 1 })(
            { ...context, headers: { "accept-encoding": "gzip" } },
            async () => ({ headers: { "Content-Type": "image/png" }, body: new Uint8Array(2000) })
        );

        expect(result.headers?.["Content-Encoding"]).toBeUndefined();
        expect(result.headers?.["Vary"]).toBe("Accept-Encoding");
    });

    it.each([
        "application/problem+json",
        "application/xml",
        "image/svg+xml; charset=utf-8",
        "application/javascript",
        "text/csv",
    ])("compresse le type %s", async (contentType) => {
        const result = await createCompressionMiddleware({ minimumSizeBytes: 1 })(
            { ...context, headers: { "accept-encoding": "deflate" } },
            async () => ({ headers: { "Content-Type": contentType }, body: "x".repeat(100) })
        );

        expect(result.headers?.["Content-Encoding"]).toBe("deflate");
        // Un type +json est sérialisé en JSON (guillemets compris), les autres envoyés tels quels.
        expect(inflateSync(result.body as Uint8Array).toString()).toContain("x".repeat(100));
    });

    it("lit un en-tête Accept-Encoding multiple, ignore les éléments vides et les paramètres inconnus", async () => {
        const result = await createCompressionMiddleware({ minimumSizeBytes: 1 })(
            {
                ...context,
                headers: { "accept-encoding": ["br;q=2", " , gzip;level=9;q=0.5"] as unknown as string },
            },
            async () => ({ body: largeBody })
        );

        // q=2 est hors plage : br est refusé, gzip reste accepté.
        expect(result.headers?.["Content-Encoding"]).toBe("gzip");
        expect(JSON.parse(gunzipSync(result.body as Uint8Array).toString())).toEqual(largeBody);
    });

    it("ne compresse pas sans en-tête Accept-Encoding", async () => {
        const result = await createCompressionMiddleware({ minimumSizeBytes: 1 })(
            { ...context, headers: {} },
            async () => ({ body: largeBody })
        );

        expect(result.headers?.["Content-Encoding"]).toBeUndefined();
    });

    it("retire un Content-Length devenu faux après compression", async () => {
        const result = await createCompressionMiddleware({ minimumSizeBytes: 1 })(
            { ...context, headers: { "accept-encoding": "br" } },
            async () => ({ headers: { "content-length": "2011" }, body: largeBody })
        );

        expect(result.headers?.["Content-Encoding"]).toBe("br");
        expect(result.headers?.["content-length"]).toBeUndefined();
        expect(JSON.parse(brotliDecompressSync(result.body as Uint8Array).toString())).toEqual(largeBody);
    });
});
