import { request as httpRequest } from "node:http";
import { Readable } from "node:stream";
import { gunzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import {
    createKernel,
    createCompressionMiddleware,
    createLoggerMiddleware,
    createRateLimiter,
    HttpError,
    loadConfig,
    routeRegistry,
    startServer,
    stopServer,
    type Controller,
    type HttpResponse,
    type Middleware,
    type RequestContext,
} from "../src/index.ts";

describe("Kernel HTTP", () => {
    // Le kernel utilise le registre central: un test ne doit pas hériter des routes d'un autre.
    beforeEach(() => {
        routeRegistry.clear();
        routeRegistry.setDefaultApiVersion("v1");
    });

    afterEach(() => {
        routeRegistry.clear();
        routeRegistry.setDefaultApiVersion("v1");
        vi.restoreAllMocks();
    });

    async function withServer(
        callback: (baseUrl: string) => Promise<void>
    ): Promise<void> {
        // Le port 0 demande au système un port libre, évitant les conflits entre tests.
        const server = await startServer(0);

        try {
            const address = server.address();

            if (address === null || typeof address === "string") {
                throw new Error("Impossible de récupérer le port");
            }

            await callback(`http://127.0.0.1:${address.port}`);
        } finally {
            await stopServer(server);
        }
    }

    it("doit démarrer un serveur HTTP", async () => {
        const server = await startServer(0);

        try {
            expect(server.listening).toBe(true);
        } finally {
            await stopServer(server);
        }
    });

    it("crée un kernel qui configure les routes et s'arrête proprement", async () => {
        const config = loadConfig({
            SERVER_HOST: "127.0.0.1",
            SERVER_PORT: "0",
            API_DEFAULT_VERSION: "v2",
        });
        const kernel = createKernel({
            config,
            registerRoutes: (database) => {
                expect(database).toBeUndefined();
                routeRegistry
                    .get("/users", (context) => ({
                        body: { version: context.apiVersion },
                    }))
                    .name("users.index");
            },
        });

        const server = await kernel.start();

        try {
            expect(routeRegistry.urlFor("users.index")).toBe("/v2/users");
            const address = server.address();

            if (address === null || typeof address === "string") {
                throw new Error("Impossible de récupérer le port");
            }

            const response = await fetch(
                `http://127.0.0.1:${address.port}/v2/users`
            );

            expect(await response.json()).toEqual({ version: "v2" });
        } finally {
            await kernel.stop();
        }

        expect(server.listening).toBe(false);
    });

    it("attend une réponse en cours avant de terminer son arrêt", async () => {
        let releaseController: () => void = () => undefined;
        let markControllerStarted: () => void = () => undefined;
        const controllerGate = new Promise<void>((resolve) => {
            releaseController = resolve;
        });
        const controllerStarted = new Promise<void>((resolve) => {
            markControllerStarted = resolve;
        });
        const kernel = createKernel({
            config: loadConfig({ SERVER_HOST: "127.0.0.1", SERVER_PORT: "0" }),
            registerRoutes: () => {
                routeRegistry.get("/slow", async () => {
                    markControllerStarted();
                    await controllerGate;
                    return { body: { complete: true } };
                }).register();
            },
        });
        const server = await kernel.start();
        const address = server.address();

        if (address === null || typeof address === "string") {
            throw new Error("Impossible de récupérer le port");
        }

        const responsePromise = fetch(`http://127.0.0.1:${address.port}/slow`);

        try {
            await controllerStarted;
            let stopped = false;
            const stopPromise = kernel.stop().then(() => {
                stopped = true;
            });

            await new Promise((resolve) => setTimeout(resolve, 0));
            expect(stopped).toBe(false);

            releaseController();
            expect(await (await responsePromise).json()).toEqual({
                complete: true,
            });
            await stopPromise;
            expect(stopped).toBe(true);
        } finally {
            releaseController();
            await kernel.stop();
        }
    });
    it("coupe les connexions encore ouvertes une fois le délai d'arrêt écoulé", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        let markControllerStarted: () => void = () => undefined;
        const controllerStarted = new Promise<void>((resolve) => {
            markControllerStarted = resolve;
        });
        const kernel = createKernel({
            config: loadConfig({
                SERVER_HOST: "127.0.0.1",
                SERVER_PORT: "0",
                SHUTDOWN_TIMEOUT_MS: "50",
            }),
            registerRoutes: () => {
                // Une requête qui ne se termine jamais : sans délai, l'arrêt l'attendrait toujours.
                routeRegistry.get("/stuck", async () => {
                    markControllerStarted();
                    return new Promise<HttpResponse>(() => undefined);
                }).register();
            },
        });
        const server = await kernel.start();
        const address = server.address();

        if (address === null || typeof address === "string") {
            throw new Error("Impossible de récupérer le port");
        }

        const responsePromise = fetch(`http://127.0.0.1:${address.port}/stuck`);

        await controllerStarted;
        await kernel.stop();

        await expect(responsePromise).rejects.toThrow();
        expect(server.listening).toBe(false);
        expect(warn).toHaveBeenCalledWith(expect.stringContaining("50 ms"));
    });
    it("utilise SERVER_HOST sans casser la signature précédente", async () => {
        // Le test modifie l'environnement temporairement puis restaure sa valeur initiale.
        const previousHost = process.env.SERVER_HOST;
        process.env.SERVER_HOST = "127.0.0.1";
        const server = await startServer(0);

        try {
            const address = server.address();

            expect(address).not.toBeNull();
            expect(typeof address).not.toBe("string");

            if (address !== null && typeof address !== "string") {
                expect(address.address).toBe("127.0.0.1");
            }
        } finally {
            await stopServer(server);

            if (previousHost === undefined) {
                delete process.env.SERVER_HOST;
            } else {
                process.env.SERVER_HOST = previousHost;
            }
        }
    });
    it("doit arrêter correctement le serveur HTTP", async () => {
        const server = await startServer(0);

        expect(server.listening).toBe(true);

        await stopServer(server);

        expect(server.listening).toBe(false);
    });
    it("doit rejeter le démarrage si le port est occupé", async () => {
        const server = await startServer(0);

        try {
            const address = server.address();

            if (!address || typeof address === "string") {
                throw new Error("Impossible de récupérer le port");
            }

            const occupiedPort = address.port;

            await expect(startServer(occupiedPort)).rejects.toMatchObject({
                code: "EADDRINUSE",
            });
        } finally {
            await stopServer(server);
        }
    });

    it("sert le résultat d'une route GET et exécute son handler", async () => {
        let handlerCalls = 0;

        routeRegistry.register({
            method: "GET",
            path: "/journeys",
            handler: () => {
                handlerCalls += 1;
                return { body: { message: "Liste des carnets" } };
            },
        });

        await withServer(async (baseUrl) => {
            const response = await fetch(`${baseUrl}/journeys`);

            expect(response.status).toBe(200);
            expect(response.headers.get("content-type")).toContain("application/json");
            expect(await response.json()).toEqual({
                message: "Liste des carnets",
            });
        });

        expect(handlerCalls).toBe(1);
    });

    it("sert une route POST", async () => {
        routeRegistry.register({
            method: "POST",
            path: "/journeys",
            handler: () => ({ body: { message: "Carnet créé" } }),
        });

        await withServer(async (baseUrl) => {
            const response = await fetch(`${baseUrl}/journeys`, {
                method: "POST",
            });

            expect(response.status).toBe(200);
            expect(await response.json()).toEqual({ message: "Carnet créé" });
        });
    });

    it("résout une route avec un paramètre dynamique", async () => {
        const controller: Controller = (
            context: RequestContext
        ): HttpResponse => ({
            body: {
                method: context.method,
                url: context.url,
                path: context.path,
                id: context.params.id,
                hasIp: context.ip !== undefined,
            },
        });

        routeRegistry.register({
            method: "GET",
            path: "/journeys/{id}",
            handler: controller,
        });

        await withServer(async (baseUrl) => {
            const response = await fetch(`${baseUrl}/journeys/12`);

            expect(response.status).toBe(200);
            expect(await response.json()).toEqual({
                method: "GET",
                url: "/journeys/12",
                path: "/journeys/12",
                id: "12",
                hasIp: true,
            });
        });
    });

    it("ignore la query string lors de la résolution", async () => {
        routeRegistry.register({
            method: "GET",
            path: "/journeys",
            handler: (context) => ({ body: context.query }),
        });

        await withServer(async (baseUrl) => {
            const response = await fetch(`${baseUrl}/journeys?page=2`);

            expect(response.status).toBe(200);
            expect(await response.json()).toEqual({ page: "2" });
        });
    });

    it("renvoie 404 lorsqu'aucune route ne correspond", async () => {
        await withServer(async (baseUrl) => {
            const response = await fetch(`${baseUrl}/unknown`);

            expect(response.status).toBe(404);
            expect(await response.json()).toEqual({
                error: { code: "NOT_FOUND", message: "Not Found" },
            });
        });
    });

    it("renvoie 405 et l'en-tête Allow pour une méthode refusée", async () => {
        routeRegistry.register({
            method: "GET",
            path: "/journeys",
            handler: () => ({ body: { message: "Liste des carnets" } }),
        });

        await withServer(async (baseUrl) => {
            const response = await fetch(`${baseUrl}/journeys`, {
                method: "POST",
            });

            expect(response.status).toBe(405);
            expect(response.headers.get("allow")).toBe("GET");
            expect(await response.json()).toEqual({
                error: {
                    code: "METHOD_NOT_ALLOWED",
                    message: "Method Not Allowed",
                    details: { allowedMethods: ["GET"] },
                },
            });
        });
    });

    it("transmet les en-têtes HTTP au contrôleur", async () => {
        routeRegistry.register({
            method: "GET",
            path: "/headers",
            handler: (context) => ({
                body: { requestId: context.headers["x-request-id"] },
            }),
        });

        await withServer(async (baseUrl) => {
            const response = await fetch(`${baseUrl}/headers`, {
                headers: { "x-request-id": "request-123" },
            });

            expect(await response.json()).toEqual({
                requestId: "request-123",
            });
        });
    });

    it("transmet un corps JSON analysé au contrôleur sans validation métier", async () => {
        routeRegistry.register({
            method: "POST",
            path: "/journeys",
            handler: (context) => ({ body: context.body }),
        });

        await withServer(async (baseUrl) => {
            const response = await fetch(`${baseUrl}/journeys`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ title: "Voyage" }),
            });

            expect(await response.json()).toEqual({ title: "Voyage" });
        });
    });

    it("utilise JSON comme format de réponse par défaut", async () => {
        routeRegistry.register({
            method: "GET",
            path: "/json",
            handler: () => ({ body: { ok: true } }),
        });

        await withServer(async (baseUrl) => {
            const response = await fetch(`${baseUrl}/json`);

            expect(response.headers.get("content-type")).toContain(
                "application/json"
            );
            expect(await response.json()).toEqual({ ok: true });
        });
    });

    it("applique le statut et les en-têtes définis par le contrôleur", async () => {
        routeRegistry.register({
            method: "POST",
            path: "/created",
            handler: () => ({
                status: 201,
                headers: { Location: "/journeys/12", "X-Request-Id": "abc" },
                body: { id: 12 },
            }),
        });

        await withServer(async (baseUrl) => {
            const response = await fetch(`${baseUrl}/created`, {
                method: "POST",
            });

            expect(response.status).toBe(201);
            expect(response.headers.get("location")).toBe("/journeys/12");
            expect(response.headers.get("x-request-id")).toBe("abc");
            expect(await response.json()).toEqual({ id: 12 });
        });
    });

    it("envoie un corps texte avec son Content-Type explicite", async () => {
        routeRegistry.register({
            method: "GET",
            path: "/text",
            handler: () => ({
                headers: { "Content-Type": "text/plain; charset=utf-8" },
                body: "Réponse texte",
            }),
        });

        await withServer(async (baseUrl) => {
            const response = await fetch(`${baseUrl}/text`);

            expect(response.headers.get("content-type")).toBe(
                "text/plain; charset=utf-8"
            );
            expect(await response.text()).toBe("Réponse texte");
        });
    });

    it("envoie un corps Readable en flux sans le convertir en JSON", async () => {
        routeRegistry.register({
            method: "GET",
            path: "/stream",
            handler: () => ({
                headers: { "Content-Type": "text/plain; charset=utf-8" },
                body: Readable.from(["premier ", "deuxième"]),
            }),
        });

        await withServer(async (baseUrl) => {
            const response = await fetch(`${baseUrl}/stream`);

            expect(response.headers.get("content-type")).toBe(
                "text/plain; charset=utf-8"
            );
            expect(await response.text()).toBe("premier deuxième");
        });
    });

    it("convertit une HttpError levée par un contrôleur au format commun", async () => {
        routeRegistry.register({
            method: "GET",
            path: "/private",
            handler: () => {
                throw new HttpError(403, "FORBIDDEN", "Access denied", {
                    resource: "journey",
                });
            },
        });

        await withServer(async (baseUrl) => {
            const response = await fetch(`${baseUrl}/private`);

            expect(response.status).toBe(403);
            expect(await response.json()).toEqual({
                error: {
                    code: "FORBIDDEN",
                    message: "Access denied",
                    details: { resource: "journey" },
                },
            });
        });
    });

    it("attend le résultat d'un contrôleur asynchrone", async () => {
        routeRegistry.register({
            method: "GET",
            path: "/async",
            handler: async () => {
                await Promise.resolve();
                return { body: { complete: true } };
            },
        });

        await withServer(async (baseUrl) => {
            const response = await fetch(`${baseUrl}/async`);

            expect(response.status).toBe(200);
            expect(await response.json()).toEqual({ complete: true });
        });
    });

    it("renvoie 400 pour un corps JSON invalide", async () => {
        routeRegistry.register({
            method: "POST",
            path: "/journeys",
            handler: () => ({ body: { shouldNotRun: true } }),
        });

        await withServer(async (baseUrl) => {
            const response = await fetch(`${baseUrl}/journeys`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: "{invalid",
            });

            expect(response.status).toBe(400);
            expect(await response.json()).toEqual({
                error: {
                    code: "INVALID_JSON",
                    message: "The request body contains invalid JSON.",
                },
            });
        });
    });

    it("fait passer un JSON invalide par le logger et le rate limiter", async () => {
        const log = vi.fn();
        const limiter = createRateLimiter({
            maxRequests: 2,
            windowMs: 30_000,
        });
        routeRegistry.use(limiter);
        routeRegistry.use(createLoggerMiddleware(log));
        routeRegistry.register({
            method: "POST",
            path: "/journalized-json",
            handler: () => ({ body: { shouldNotRun: true } }),
        });

        try {
            await withServer(async (baseUrl) => {
                const response = await fetch(
                    `${baseUrl}/journalized-json`,
                    {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: "{invalid",
                    }
                );

                expect(response.status).toBe(400);
                expect(await response.json()).toEqual({
                    error: {
                        code: "INVALID_JSON",
                        message: "The request body contains invalid JSON.",
                    },
                });
                expect(log).toHaveBeenCalledWith(
                    expect.objectContaining({ status: 400 })
                );
                expect(limiter.trackedClientCount()).toBe(1);
            });
        } finally {
            limiter.clear();
        }
    });

    it("renvoie 413 lorsque la taille du corps dépasse la configuration", async () => {
        // La variable est réglée avant le démarrage, car la configuration est lue à ce moment.
        const previousLimit = process.env.HTTP_MAX_BODY_SIZE_BYTES;
        process.env.HTTP_MAX_BODY_SIZE_BYTES = "10";
        routeRegistry.register({
            method: "POST",
            path: "/limited-body",
            handler: () => ({ body: { shouldNotRun: true } }),
        });

        try {
            await withServer(async (baseUrl) => {
                const response = await fetch(
                    `${baseUrl}/limited-body`,
                    {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ name: "too-large" }),
                    }
                );

                expect(response.status).toBe(413);
                expect(await response.json()).toEqual({
                    error: {
                        code: "PAYLOAD_TOO_LARGE",
                        message: "Payload Too Large",
                    },
                });
            });
        } finally {
            if (previousLimit === undefined) {
                delete process.env.HTTP_MAX_BODY_SIZE_BYTES;
            } else {
                process.env.HTTP_MAX_BODY_SIZE_BYTES = previousLimit;
            }
        }
    });

    it("accepte un corps dont la taille est exactement la limite", async () => {
        const previousLimit = process.env.HTTP_MAX_BODY_SIZE_BYTES;
        process.env.HTTP_MAX_BODY_SIZE_BYTES = "10";
        routeRegistry.register({
            method: "POST",
            path: "/exact-body-limit",
            handler: (context) => ({
                body: {
                    size: Buffer.isBuffer(context.body)
                        ? context.body.length
                        : -1,
                },
            }),
        });

        try {
            await withServer(async (baseUrl) => {
                const response = await fetch(
                    `${baseUrl}/exact-body-limit`,
                    {
                        method: "POST",
                        headers: { "Content-Type": "text/plain" },
                        body: "1234567890",
                    }
                );

                expect(response.status).toBe(200);
                expect(await response.json()).toEqual({ size: 10 });
            });
        } finally {
            if (previousLimit === undefined) {
                delete process.env.HTTP_MAX_BODY_SIZE_BYTES;
            } else {
                process.env.HTTP_MAX_BODY_SIZE_BYTES = previousLimit;
            }
        }
    });

    it("arrête de bufferiser un corps chunked dès que la limite est dépassée", async () => {
        // Sans Content-Length, le dépassement ne peut être détecté qu'en lisant les morceaux reçus.
        const previousLimit = process.env.HTTP_MAX_BODY_SIZE_BYTES;
        process.env.HTTP_MAX_BODY_SIZE_BYTES = "10";
        const handler = vi.fn(() => ({ body: { shouldNotRun: true } }));
        routeRegistry.register({
            method: "POST",
            path: "/chunked-body-limit",
            handler,
        });

        try {
            await withServer(async (baseUrl) => {
                const response = await new Promise<{
                    statusCode: number | undefined;
                    body: string;
                }>((resolve, reject) => {
                    const outgoing = httpRequest(
                        `${baseUrl}/chunked-body-limit`,
                        {
                            method: "POST",
                            headers: { "Content-Type": "text/plain" },
                        },
                        (incoming) => {
                            const chunks: Buffer[] = [];
                            incoming.on("data", (chunk: Buffer | string) => {
                                chunks.push(
                                    Buffer.isBuffer(chunk)
                                        ? chunk
                                        : Buffer.from(chunk)
                                );
                            });
                            incoming.on("end", () => {
                                resolve({
                                    statusCode: incoming.statusCode,
                                    body: Buffer.concat(chunks).toString("utf8"),
                                });
                            });
                        }
                    );

                    outgoing.on("error", reject);
                    outgoing.write("123456");
                    outgoing.end("789012");
                });

                expect(response.statusCode).toBe(413);
                expect(JSON.parse(response.body)).toEqual({
                    error: {
                        code: "PAYLOAD_TOO_LARGE",
                        message: "Payload Too Large",
                    },
                });
            });

            expect(handler).not.toHaveBeenCalled();
        } finally {
            if (previousLimit === undefined) {
                delete process.env.HTTP_MAX_BODY_SIZE_BYTES;
            } else {
                process.env.HTTP_MAX_BODY_SIZE_BYTES = previousLimit;
            }
        }
    });

    it("expose la version par défaut du contexte et celle déclarée sur la route", async () => {
        routeRegistry.register({
            method: "GET",
            path: "/unversioned",
            handler: (context) => ({ body: { version: context.apiVersion } }),
        });
        routeRegistry.versionedGroup(
            { prefix: "/api", version: "v2" },
            (v2) => {
                v2.get("/health", (context) => ({
                    body: { version: context.apiVersion },
                })).register();
            }
        );

        await withServer(async (baseUrl) => {
            const defaultResponse = await fetch(`${baseUrl}/unversioned`);
            const v2Response = await fetch(`${baseUrl}/api/v2/health`);

            expect(await defaultResponse.json()).toEqual({ version: "v1" });
            expect(await v2Response.json()).toEqual({ version: "v2" });
        });
    });

    it("masque les détails d'une erreur de contrôleur asynchrone", async () => {
        const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});

        routeRegistry.register({
            method: "GET",
            path: "/failure",
            handler: async () => {
                throw new Error("private controller detail");
            },
        });

        await withServer(async (baseUrl) => {
            const response = await fetch(`${baseUrl}/failure`);
            const responseBody = await response.text();

            expect(response.status).toBe(500);
            expect(responseBody).toBe(
                '{"error":{"code":"INTERNAL_SERVER_ERROR","message":"Internal Server Error"}}'
            );
            expect(responseBody).not.toContain("private controller detail");
            expect(errorLog).toHaveBeenCalled();
        });
    });

    it("exécute les middlewares globaux, imbriqués et de route autour du contrôleur", async () => {
        // L'ordre observé avant puis après next() montre la forme « oignon » de la chaîne.
        const order: string[] = [];
        const logs: unknown[] = [];
        const wrap = (name: string): Middleware => async (_context, next) => {
            order.push(`${name}:avant`);
            const result = await next();
            order.push(`${name}:après`);
            return result;
        };

        routeRegistry.use(createLoggerMiddleware((record) => logs.push(record)));
        routeRegistry.use(wrap("global"));
        routeRegistry.group(
            {
                prefix: "/api",
                namePrefix: "api.",
                middleware: [wrap("externe")],
            },
            (api) => {
                api.group(
                    {
                        prefix: "/v1",
                        namePrefix: "v1.",
                        middleware: [wrap("interne")],
                    },
                    (version) => {
                        version
                            .get("/journeys/{id}", (context) => {
                                order.push("contrôleur");
                                return { body: { id: context.params.id } };
                            })
                            .middleware(wrap("route"))
                            .name("journeys.show");
                    }
                );
            }
        );

        await withServer(async (baseUrl) => {
            const response = await fetch(
                `${baseUrl}/api/v1/journeys/12`
            );

            expect(response.status).toBe(200);
            expect(await response.json()).toEqual({ id: "12" });
        });

        expect(order).toEqual([
            "global:avant",
            "externe:avant",
            "interne:avant",
            "route:avant",
            "contrôleur",
            "route:après",
            "interne:après",
            "externe:après",
            "global:après",
        ]);
        expect(logs).toEqual([
            expect.objectContaining({
                status: 200,
                routeName: "api.v1.journeys.show",
            }),
        ]);
    });

    it("renvoie 429 et Retry-After par HTTP lorsqu'une IP dépasse sa limite", async () => {
        const limiter = createRateLimiter({
            maxRequests: 1,
            windowMs: 30_000,
        });
        routeRegistry.use(limiter);
        routeRegistry.register({
            method: "GET",
            path: "/limited",
            handler: () => ({ body: { ok: true } }),
        });

        try {
            await withServer(async (baseUrl) => {
                const first = await fetch(`${baseUrl}/limited`);
                const second = await fetch(`${baseUrl}/limited`);

                expect(first.status).toBe(200);
                expect(second.status).toBe(429);
                expect(second.headers.get("retry-after")).toBe("30");
                expect(await second.json()).toEqual({
                    error: {
                        code: "TOO_MANY_REQUESTS",
                        message: "Too Many Requests",
                    },
                });
            });
        } finally {
            limiter.clear();
        }
    });

    it("limite chaque client séparément derrière un proxy quand TRUST_PROXY=true", async () => {
        vi.stubEnv("TRUST_PROXY", "true");
        const limiter = createRateLimiter({ maxRequests: 1, windowMs: 30_000 });
        const seenIps: (string | undefined)[] = [];
        routeRegistry.use(limiter);
        routeRegistry.register({
            method: "GET",
            path: "/behind-proxy",
            handler: ({ ip }) => {
                seenIps.push(ip);
                return { body: { ok: true } };
            },
        });

        try {
            await withServer(async (baseUrl) => {
                // Toutes les requêtes arrivent de la même connexion (le proxy) : seul
                // X-Forwarded-For distingue les clients.
                const client = (forwardedFor: string) =>
                    fetch(`${baseUrl}/behind-proxy`, {
                        headers: { "X-Forwarded-For": forwardedFor },
                    });

                expect((await client("203.0.113.7")).status).toBe(200);
                expect((await client("198.51.100.4")).status).toBe(200);
                // Une adresse inventée par le client devant celle du proxy ne contourne pas la limite.
                expect((await client("10.0.0.1, 203.0.113.7")).status).toBe(429);
                expect(seenIps).toEqual(["203.0.113.7", "198.51.100.4"]);
            });
        } finally {
            limiter.clear();
            vi.unstubAllEnvs();
        }
    });

    it("ignore X-Forwarded-For sans TRUST_PROXY", async () => {
        const limiter = createRateLimiter({ maxRequests: 1, windowMs: 30_000 });
        routeRegistry.use(limiter);
        routeRegistry.register({
            method: "GET",
            path: "/direct",
            handler: () => ({ body: { ok: true } }),
        });

        try {
            await withServer(async (baseUrl) => {
                const first = await fetch(`${baseUrl}/direct`, {
                    headers: { "X-Forwarded-For": "203.0.113.7" },
                });
                // Changer l'en-tête ne suffit pas à obtenir un nouveau quota.
                const second = await fetch(`${baseUrl}/direct`, {
                    headers: { "X-Forwarded-For": "198.51.100.4" },
                });

                expect(first.status).toBe(200);
                expect(second.status).toBe(429);
            });
        } finally {
            limiter.clear();
        }
    });

    it("envoie une réponse compressée brute avec gzip et Vary", async () => {
        routeRegistry.use(
            createCompressionMiddleware({ minimumSizeBytes: 1 })
        );
        routeRegistry.register({
            method: "GET",
            path: "/compressed",
            handler: () => ({
                body: { text: "long response ".repeat(20) },
            }),
        });

        await withServer(async (baseUrl) => {
            const rawResponse = await new Promise<{
                statusCode: number | undefined;
                headers: Record<string, string | string[] | undefined>;
                body: Buffer;
            }>((resolve, reject) => {
                const request = httpRequest(
                    `${baseUrl}/compressed`,
                    { headers: { "Accept-Encoding": "gzip" } },
                    (response) => {
                        const chunks: Buffer[] = [];
                        response.on("data", (chunk: Buffer | string) => {
                            chunks.push(
                                Buffer.isBuffer(chunk)
                                    ? chunk
                                    : Buffer.from(chunk)
                            );
                        });
                        response.on("end", () => {
                            resolve({
                                statusCode: response.statusCode,
                                headers: response.headers,
                                body: Buffer.concat(chunks),
                            });
                        });
                    }
                );

                request.on("error", reject);
                request.end();
            });

            expect(rawResponse.statusCode).toBe(200);
            expect(rawResponse.headers["content-encoding"]).toBe("gzip");
            expect(rawResponse.headers.vary).toContain("Accept-Encoding");
            expect(
                JSON.parse(gunzipSync(rawResponse.body).toString("utf8"))
            ).toEqual({ text: "long response ".repeat(20) });
        });
    });

    it("convertit une erreur middleware et un double next en une seule réponse 500", async () => {
        const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
        const controller = vi.fn(() => ({ body: { shouldRunOnce: true } }));
        const doubleNext: Middleware = async (_context, next) => {
            await next();
            await next();
            return { body: "unreachable" };
        };

        routeRegistry.register({
            method: "GET",
            path: "/double-next",
            handler: controller,
            middleware: [doubleNext],
        });

        await withServer(async (baseUrl) => {
            const response = await fetch(`${baseUrl}/double-next`);
            const body = await response.text();

            expect(response.status).toBe(500);
            expect(body).toBe(
                '{"error":{"code":"INTERNAL_SERVER_ERROR","message":"Internal Server Error"}}'
            );
        });

        expect(controller).toHaveBeenCalledTimes(1);
        expect(errorLog).toHaveBeenCalledTimes(1);
    });

    it("renvoie une réponse interne générique quand un middleware échoue après next", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {});
        const failure: Middleware = async (_context, next) => {
            await next();
            throw new Error("middleware private detail");
        };

        routeRegistry.register({
            method: "GET",
            path: "/middleware-error",
            handler: () => ({ body: { ok: true } }),
            middleware: [failure],
        });

        await withServer(async (baseUrl) => {
            const response = await fetch(`${baseUrl}/middleware-error`);

            expect(response.status).toBe(500);
            expect(await response.text()).not.toContain(
                "middleware private detail"
            );
        });
    });
});