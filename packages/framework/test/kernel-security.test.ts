import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startServer, stopServer } from "../src/kernel.ts";
import { createRateLimiter, routeRegistry } from "../src/index.ts";

const FRONT = "https://carnet.example.com";

describe("Kernel : en-têtes de sécurité et CORS", () => {
    beforeEach(() => {
        routeRegistry.clear();
        // loadConfig lit process.env : on neutralise ce que le poste du développeur
        // aurait défini, pour que chaque test parte de la même configuration.
        vi.stubEnv("SECURITY_HEADERS", undefined);
        vi.stubEnv("CORS_ENABLED", undefined);
        vi.stubEnv("CORS_ORIGINS", undefined);
    });

    afterEach(() => {
        routeRegistry.clear();
        vi.unstubAllEnvs();
        vi.restoreAllMocks();
    });

    async function withServer(
        callback: (baseUrl: string) => Promise<void>
    ): Promise<void> {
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

    function enableCors(): void {
        vi.stubEnv("CORS_ENABLED", "true");
        vi.stubEnv("CORS_ORIGINS", `${FRONT},http://localhost:5173`);
    }

    function expectDefaultSecurityHeaders(response: Response): void {
        expect(response.headers.get("x-content-type-options")).toBe("nosniff");
        expect(response.headers.get("x-frame-options")).toBe("DENY");
        expect(response.headers.get("referrer-policy")).toBe(
            "strict-origin-when-cross-origin"
        );
        expect(response.headers.get("content-security-policy")).toBe(
            "default-src 'none'; frame-ancestors 'none'"
        );
    }

    it("ajoute les en-têtes de sécurité aux réponses 200, 404 et 405", async () => {
        routeRegistry.get("/journeys", () => ({ body: [] })).register();

        await withServer(async (baseUrl) => {
            const found = await fetch(`${baseUrl}/journeys`);
            const notFound = await fetch(`${baseUrl}/inconnu`);
            const notAllowed = await fetch(`${baseUrl}/journeys`, {
                method: "DELETE",
            });

            expect([found.status, notFound.status, notAllowed.status]).toEqual([
                200, 404, 405,
            ]);
            expectDefaultSecurityHeaders(found);
            expectDefaultSecurityHeaders(notFound);
            expectDefaultSecurityHeaders(notAllowed);
        });
    });

    it("ajoute les en-têtes de sécurité à la réponse 500 de secours", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {});
        routeRegistry
            .get("/failure", () => {
                throw new Error("détail interne");
            })
            .register();

        await withServer(async (baseUrl) => {
            const response = await fetch(`${baseUrl}/failure`);

            expect(response.status).toBe(500);
            expect(await response.json()).toEqual({
                error: {
                    code: "INTERNAL_SERVER_ERROR",
                    message: "Internal Server Error",
                },
            });
            expectDefaultSecurityHeaders(response);
        });
    });

    it("remplace les en-têtes par défaut par ceux de SECURITY_HEADERS", async () => {
        vi.stubEnv(
            "SECURITY_HEADERS",
            JSON.stringify({ "X-Frame-Options": "SAMEORIGIN" })
        );
        routeRegistry.get("/journeys", () => ({ body: [] })).register();

        await withServer(async (baseUrl) => {
            const response = await fetch(`${baseUrl}/journeys`);

            expect(response.headers.get("x-frame-options")).toBe("SAMEORIGIN");
            expect(response.headers.get("x-content-type-options")).toBeNull();
        });
    });

    it("répond au préflight d'une origine autorisée au lieu du 405 du routeur", async () => {
        enableCors();
        routeRegistry.post("/journeys", () => ({ status: 201, body: {} })).register();

        await withServer(async (baseUrl) => {
            const response = await fetch(`${baseUrl}/journeys`, {
                method: "OPTIONS",
                headers: {
                    Origin: FRONT,
                    "Access-Control-Request-Method": "POST",
                    "Access-Control-Request-Headers": "authorization, content-type",
                },
            });

            expect(response.status).toBe(204);
            expect(await response.text()).toBe("");
            expect(response.headers.get("access-control-allow-origin")).toBe(FRONT);
            expect(response.headers.get("access-control-allow-methods")).toBe(
                "GET, POST, PUT, PATCH, DELETE"
            );
            expect(response.headers.get("access-control-allow-headers")).toBe(
                "Authorization, Content-Type"
            );
            expect(response.headers.get("vary")).toBe("Origin");
            expectDefaultSecurityHeaders(response);
        });
    });

    it("refuse une origine non autorisée avant d'atteindre le contrôleur", async () => {
        enableCors();
        const handler = vi.fn(() => ({ body: [] }));
        routeRegistry.get("/journeys", handler).register();

        await withServer(async (baseUrl) => {
            const response = await fetch(`${baseUrl}/journeys`, {
                headers: { Origin: "https://pirate.example.com" },
            });

            expect(response.status).toBe(403);
            expect(await response.json()).toEqual({
                error: {
                    code: "CORS_ORIGIN_NOT_ALLOWED",
                    message: "This origin is not allowed to call the API.",
                },
            });
            expect(response.headers.get("access-control-allow-origin")).toBeNull();
            expectDefaultSecurityHeaders(response);
            expect(handler).not.toHaveBeenCalled();
        });
    });

    it("rend lisible par le navigateur le 429 du rate limiter de l'application", async () => {
        // Le CORS du kernel passe avant les middlewares globaux de l'application.
        enableCors();
        routeRegistry.use(createRateLimiter({ maxRequests: 1, windowMs: 60_000 }));
        routeRegistry.get("/journeys", () => ({ body: [] })).register();

        await withServer(async (baseUrl) => {
            const headers = { Origin: FRONT };
            const first = await fetch(`${baseUrl}/journeys`, { headers });
            const limited = await fetch(`${baseUrl}/journeys`, { headers });

            expect(first.status).toBe(200);
            expect(first.headers.get("access-control-allow-origin")).toBe(FRONT);
            expect(limited.status).toBe(429);
            expect(limited.headers.get("access-control-allow-origin")).toBe(FRONT);
            expect(limited.headers.get("access-control-expose-headers")).toBe(
                "Retry-After"
            );
            expect(limited.headers.get("retry-after")).not.toBeNull();
        });
    });

    it("sans CORS actif, laisse le préflight recevoir le 405 du routeur, sans en-tête CORS", async () => {
        routeRegistry.post("/journeys", () => ({ status: 201, body: {} })).register();

        await withServer(async (baseUrl) => {
            const response = await fetch(`${baseUrl}/journeys`, {
                method: "OPTIONS",
                headers: {
                    Origin: FRONT,
                    "Access-Control-Request-Method": "POST",
                },
            });

            expect(response.status).toBe(405);
            expect(response.headers.get("allow")).toBe("POST");
            expect(response.headers.get("access-control-allow-origin")).toBeNull();
            expectDefaultSecurityHeaders(response);
        });
    });
});
