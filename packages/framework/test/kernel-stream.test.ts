import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    createCompressionMiddleware,
    routeRegistry,
    startServer,
    stopServer,
    type RequestContext,
} from "../src/index.ts";

describe("Kernel : corps de réponse en flux", () => {
    beforeEach(() => {
        routeRegistry.clear();
        vi.stubEnv("CORS_ENABLED", undefined);
        vi.stubEnv("SECURITY_HEADERS", undefined);
    });

    afterEach(() => {
        routeRegistry.clear();
        vi.unstubAllEnvs();
        vi.restoreAllMocks();
    });

    async function withServer(callback: (baseUrl: string) => Promise<void>): Promise<void> {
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

    it("envoie un flux morceau par morceau, en 200 et application/octet-stream par défaut", async () => {
        routeRegistry.get("/flux", () => ({ body: Readable.from([Buffer.from("un "), Buffer.from("deux")]) })).register();

        await withServer(async (baseUrl) => {
            const response = await fetch(`${baseUrl}/flux`);

            expect(response.status).toBe(200);
            expect(response.headers.get("content-type")).toBe("application/octet-stream");
            expect(response.headers.get("x-content-type-options")).toBe("nosniff");
            expect(await response.text()).toBe("un deux");
        });
    });

    it("garde le statut et le Content-Type choisis par le contrôleur", async () => {
        routeRegistry
            .get("/flux", () => ({
                status: 206,
                headers: { "Content-Type": "text/plain; charset=utf-8" },
                body: Readable.from(["partiel"]),
            }))
            .register();

        await withServer(async (baseUrl) => {
            const response = await fetch(`${baseUrl}/flux`);

            expect(response.status).toBe(206);
            expect(response.headers.get("content-type")).toBe("text/plain; charset=utf-8");
            expect(await response.text()).toBe("partiel");
        });
    });

    it("ferme le flux sans journaliser d'erreur quand le client part en cours de route", async () => {
        const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
        // Flux sans fin : seul le départ du client peut l'arrêter.
        const source = new Readable({
            read() {
                this.push(Buffer.alloc(16 * 1024, 0x61));
            },
        });
        const closed = new Promise((resolve) => source.once("close", resolve));
        routeRegistry.get("/infini", () => ({ body: source })).register();

        await withServer(async (baseUrl) => {
            const abort = new AbortController();
            const response = await fetch(`${baseUrl}/infini`, { signal: abort.signal });

            await response.body?.getReader().read();
            abort.abort();
            await closed;
            // Laisse à pipeline le temps de signaler la fin du flux.
            await new Promise((resolve) => setTimeout(resolve, 20));
        });

        expect(source.destroyed).toBe(true);
        expect(consoleError).not.toHaveBeenCalled();
    });

    it("journalise une erreur de lecture et coupe la connexion", async () => {
        const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
        let sent = false;
        const source = new Readable({
            read() {
                if (sent) {
                    this.destroy(new Error("lecture impossible"));
                    return;
                }
                sent = true;
                this.push(Buffer.from("début"));
            },
        });
        routeRegistry.get("/casse", () => ({ body: source })).register();

        await withServer(async (baseUrl) => {
            // Selon le moment de l'erreur, la connexion tombe avant les en-têtes ou pendant le corps.
            await expect(fetch(`${baseUrl}/casse`).then((response) => response.text())).rejects.toThrow();
            await vi.waitFor(() =>
                expect(consoleError).toHaveBeenCalledWith(expect.objectContaining({ message: "lecture impossible" }))
            );
        });
    });
});

describe("Compression d'un corps en flux", () => {
    it("ne compresse pas un flux, même d'un type compressible", async () => {
        const compression = createCompressionMiddleware({ minimumSizeBytes: 0 });
        const body = Readable.from(["texte"]);
        const context: RequestContext = {
            method: "GET",
            url: "/",
            path: "/",
            params: {},
            query: {},
            headers: { "accept-encoding": "gzip" },
            body: undefined,
        };

        const response = await compression(context, async () => ({
            headers: { "Content-Type": "text/plain" },
            body,
        }));

        expect(response.body).toBe(body);
        expect(response.headers).toEqual({ "Content-Type": "text/plain", Vary: "Accept-Encoding" });
    });
});
