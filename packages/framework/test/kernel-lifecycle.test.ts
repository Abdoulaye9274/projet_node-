import { request as httpRequest } from "node:http";
import { Readable } from "node:stream";
import type { Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    createCompressionMiddleware,
    createKernel,
    HttpError,
    loadConfig,
    routeRegistry,
    stopServer,
    type Kernel,
} from "../src/index.ts";

// Le module `pg` est remplacé par un faux : le kernel peut ouvrir et fermer « sa » base
// sans PostgreSQL démarré.
const pg = vi.hoisted(() => ({ Pool: vi.fn() }));
vi.mock("pg", () => pg);

function createFakePool() {
    const pool = {
        query: vi.fn().mockResolvedValue({ rows: [], rowCount: 0 }),
        end: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
        on: vi.fn(),
    };

    pg.Pool.mockImplementation(function () {
        return pool;
    });

    return pool;
}

const DATABASE_URL = "postgres://carnet:secret@localhost:5432/carnet_voyage";

function portOf(server: Server): number {
    const address = server.address();

    if (address === null || typeof address === "string") {
        throw new Error("Impossible de récupérer le port");
    }

    return address.port;
}

/** Le gestionnaire de signal ajouté par kernel.start(), appelé directement : émettre un vrai
 *  SIGTERM atteindrait aussi les écouteurs du lanceur de tests. */
function newSignalHandler(before: Function[]): () => void {
    const added = process.listeners("SIGTERM").filter((listener) => !before.includes(listener));

    expect(added).toHaveLength(1);
    return added[0] as () => void;
}

describe("Cycle de vie du kernel", () => {
    let kernel: Kernel | undefined;
    const previousExitCode = process.exitCode;

    beforeEach(() => {
        routeRegistry.clear();
        pg.Pool.mockReset();
    });

    afterEach(async () => {
        await kernel?.stop();
        kernel = undefined;
        routeRegistry.clear();
        process.exitCode = previousExitCode;
        vi.unstubAllEnvs();
        vi.restoreAllMocks();
    });

    it("charge la configuration depuis l'environnement quand aucune n'est fournie", async () => {
        vi.stubEnv("SERVER_HOST", "127.0.0.1");
        vi.stubEnv("SERVER_PORT", "0");
        vi.stubEnv("DATABASE_URL", undefined);
        kernel = createKernel();

        const server = await kernel.start();

        expect(server.listening).toBe(true);
        expect(kernel.config.server.port).toBe(0);
    });

    it("peut être arrêté sans avoir démarré, et refuse un second démarrage", async () => {
        const stopped = createKernel({ config: loadConfig({ SERVER_PORT: "0" }) });

        await expect(stopped.stop()).resolves.toBeUndefined();
        await expect(stopped.start()).rejects.toThrow("déjà été démarré ou arrêté");

        kernel = createKernel({ config: loadConfig({ SERVER_PORT: "0" }) });
        await kernel.start();
        await expect(kernel.start()).rejects.toThrow("déjà été démarré ou arrêté");
    });

    it("ouvre la base, la passe aux routes et la ferme à l'arrêt", async () => {
        const pool = createFakePool();
        const registerRoutes = vi.fn();
        kernel = createKernel({
            config: loadConfig({ SERVER_PORT: "0", DATABASE_URL }),
            registerRoutes,
        });

        await kernel.start();

        expect(pool.query).toHaveBeenCalledWith("SELECT 1");
        expect(registerRoutes).toHaveBeenCalledWith(expect.objectContaining({ execute: expect.any(Function) }));

        await kernel.stop();

        expect(pool.end).toHaveBeenCalledTimes(1);
    });

    it("ferme la base ouverte si le démarrage échoue ensuite", async () => {
        const pool = createFakePool();
        kernel = createKernel({
            config: loadConfig({ SERVER_PORT: "0", DATABASE_URL }),
            registerRoutes: () => {
                throw new Error("route invalide");
            },
        });

        await expect(kernel.start()).rejects.toThrow("route invalide");
        expect(pool.end).toHaveBeenCalledTimes(1);
    });

    it("remonte l'échec du démarrage quand aucune base n'est configurée", async () => {
        kernel = createKernel({
            config: loadConfig({ SERVER_PORT: "0" }),
            registerRoutes: () => {
                throw new Error("route invalide");
            },
        });

        await expect(kernel.start()).rejects.toThrow("route invalide");
        expect(pg.Pool).not.toHaveBeenCalled();
    });

    it("s'arrête sur SIGTERM et fixe le code de sortie à 0", async () => {
        const before = process.listeners("SIGTERM");
        kernel = createKernel({ config: loadConfig({ SERVER_PORT: "0" }) });
        const server = await kernel.start();

        newSignalHandler(before)();
        await vi.waitFor(() => expect(process.exitCode).toBe(0));

        expect(server.listening).toBe(false);
        // Le gestionnaire est retiré : un second signal ne relance pas l'arrêt.
        expect(process.listeners("SIGTERM")).toEqual(before);
    });

    it("fixe le code de sortie à 1 si l'arrêt échoue", async () => {
        const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
        const pool = createFakePool();
        pool.end.mockRejectedValue(new Error("base injoignable"));
        const before = process.listeners("SIGTERM");
        kernel = createKernel({ config: loadConfig({ SERVER_PORT: "0", DATABASE_URL }) });
        await kernel.start();

        newSignalHandler(before)();
        await vi.waitFor(() => expect(process.exitCode).toBe(1));

        expect(error).toHaveBeenCalledWith("Échec de l'arrêt du serveur :", expect.any(Error));
        // L'arrêt a déjà eu lieu (et échoué) : rien à refaire après le test.
        kernel = undefined;
    });

    it("rejette l'arrêt d'un serveur qui n'écoute plus", async () => {
        kernel = createKernel({ config: loadConfig({ SERVER_PORT: "0" }) });
        const server = await kernel.start();

        await stopServer(server);

        await expect(stopServer(server)).rejects.toThrow("Server is not running");
        // Le kernel remonte la même erreur, après avoir retiré ses gestionnaires de signal.
        await expect(kernel.stop()).rejects.toThrow("Server is not running");
        kernel = undefined;
    });
});

describe("Kernel : requêtes inhabituelles", () => {
    let kernel: Kernel | undefined;

    afterEach(async () => {
        await kernel?.stop();
        kernel = undefined;
        routeRegistry.clear();
        vi.restoreAllMocks();
    });

    async function start(env: Record<string, string> = {}): Promise<number> {
        kernel = createKernel({ config: loadConfig({ SERVER_PORT: "0", ...env }) });
        return portOf(await kernel.start());
    }

    it("répond 413 à un corps envoyé par morceaux sans Content-Length qui dépasse la limite", async () => {
        const controller = vi.fn(() => ({ body: "ok" }));
        routeRegistry.post("/notes", controller).register();
        const port = await start({ HTTP_MAX_BODY_SIZE_BYTES: "10" });

        const status = await new Promise<number>((resolve, reject) => {
            const outgoing = httpRequest(
                { port, host: "127.0.0.1", method: "POST", path: "/notes", headers: { "Content-Type": "text/plain" } },
                (incoming) => {
                    incoming.resume();
                    resolve(incoming.statusCode ?? 0);
                }
            );
            outgoing.on("error", reject);

            // Plusieurs morceaux : ceux qui arrivent après le dépassement sont lus sans être gardés.
            const chunks = ["aaaaaaaa", "bbbbbbbb", "cccccccc", "dddddddd"];
            const writeNext = () => {
                const chunk = chunks.shift();

                if (chunk === undefined) {
                    outgoing.end();
                    return;
                }

                outgoing.write(chunk);
                setTimeout(writeNext, 5);
            };
            writeNext();
        });

        expect(status).toBe(413);
        expect(controller).not.toHaveBeenCalled();
    });

    it("journalise une requête interrompue pendant la lecture du corps", async () => {
        const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
        const controller = vi.fn(() => ({ body: "ok" }));
        routeRegistry.post("/notes", controller).register();
        const port = await start();

        const outgoing = httpRequest({
            port,
            host: "127.0.0.1",
            method: "POST",
            path: "/notes",
            headers: { "Content-Type": "application/json", "Content-Length": "1000" },
        });
        outgoing.on("error", () => undefined);
        outgoing.write('{"title":');
        await new Promise((resolve) => setTimeout(resolve, 50));
        outgoing.destroy();

        await vi.waitFor(() => expect(error).toHaveBeenCalled());
        expect(controller).not.toHaveBeenCalled();
    });

    it("répond 500 quand une réponse encodée n'a pas un corps en octets", async () => {
        const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
        routeRegistry.get("/broken", () => ({ headers: { "Content-Encoding": "gzip" }, body: { a: 1 } })).register();
        const port = await start();

        const response = await fetch(`http://127.0.0.1:${port}/broken`);

        expect(response.status).toBe(500);
        expect(await response.json()).toEqual({
            error: { code: "INTERNAL_SERVER_ERROR", message: "Internal Server Error" },
        });
        expect(response.headers.get("x-content-type-options")).toBe("nosniff");
        expect(error).toHaveBeenCalledWith(expect.any(TypeError));
    });

    it("envoie l'HttpError levée par un middleware, avec les en-têtes de sécurité", async () => {
        const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
        routeRegistry.use(() => {
            throw new HttpError(401, "UNAUTHORIZED", "Missing token");
        });
        routeRegistry.get("/private", () => ({ body: "secret" })).register();
        const port = await start();

        const response = await fetch(`http://127.0.0.1:${port}/private`);

        expect(response.status).toBe(401);
        expect(await response.json()).toEqual({ error: { code: "UNAUTHORIZED", message: "Missing token" } });
        expect(response.headers.get("x-frame-options")).toBe("DENY");
        // Une erreur attendue n'est pas journalisée comme une panne.
        expect(error).not.toHaveBeenCalled();
    });

    it("ferme la connexion si l'erreur elle-même ne peut pas être envoyée", async () => {
        const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
        routeRegistry.use(() => {
            // BigInt n'a pas de forme JSON : la réponse d'erreur ne peut pas être sérialisée.
            throw new HttpError(409, "CONFLICT", "Conflict", { version: 1n });
        });
        routeRegistry.get("/conflict", () => ({ body: "ok" })).register();
        const port = await start();

        await expect(fetch(`http://127.0.0.1:${port}/conflict`)).rejects.toThrow();
        expect(error).toHaveBeenCalledWith(expect.any(TypeError));
    });
});

describe("Kernel : réponses sans corps", () => {
    let kernel: Kernel | undefined;

    afterEach(async () => {
        await kernel?.stop();
        kernel = undefined;
        routeRegistry.clear();
    });

    async function start(): Promise<string> {
        kernel = createKernel({ config: loadConfig({ SERVER_PORT: "0" }) });
        return `http://127.0.0.1:${portOf(await kernel.start())}`;
    }

    it("envoie un 204 vide pour un contrôleur qui ne renvoie que son statut", async () => {
        routeRegistry.delete("/journeys/{id}", () => ({ status: 204 })).register();
        const baseUrl = await start();

        const response = await fetch(`${baseUrl}/journeys/1`, { method: "DELETE" });

        expect(response.status).toBe(204);
        expect(await response.text()).toBe("");
        expect(response.headers.get("content-type")).toBeNull();
        expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    });

    it("n'envoie pas le corps d'un 304, et ferme un flux jamais lu", async () => {
        const stream = Readable.from(["contenu"]);
        routeRegistry.get("/cached", () => ({ status: 304, body: { ignored: true } })).register();
        routeRegistry.get("/stream", () => ({ status: 204, body: stream })).register();
        const baseUrl = await start();

        const cached = await fetch(`${baseUrl}/cached`);
        const streamed = await fetch(`${baseUrl}/stream`);

        expect(cached.status).toBe(304);
        expect(await cached.text()).toBe("");
        expect(streamed.status).toBe(204);
        expect(stream.destroyed).toBe(true);
    });

    it("envoie un 200 vide, sans Content-Type, quand le corps est absent, même avec la compression", async () => {
        routeRegistry.use(createCompressionMiddleware({ minimumSizeBytes: 0 }));
        routeRegistry.get("/empty", () => ({})).register();
        const baseUrl = await start();

        const response = await fetch(`${baseUrl}/empty`, { headers: { "Accept-Encoding": "gzip" } });

        expect(response.status).toBe(200);
        expect(await response.text()).toBe("");
        expect(response.headers.get("content-type")).toBeNull();
        expect(response.headers.get("content-encoding")).toBeNull();
        expect(response.headers.get("content-length")).toBe("0");
    });

    it("garde un null explicite comme corps JSON", async () => {
        routeRegistry.get("/nothing", () => ({ body: null })).register();
        const baseUrl = await start();

        const response = await fetch(`${baseUrl}/nothing`);

        expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
        expect(await response.text()).toBe("null");
    });
});
