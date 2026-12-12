import { request } from "node:http";
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    createFileService,
    routeRegistry,
    startServer,
    stopServer,
    type HttpResponse,
    type RequestContext,
} from "../src/index.ts";

const PNG = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.alloc(40, 7)]);

function serveContext(params: Record<string, string>): RequestContext {
    return {
        method: "GET",
        url: "/files",
        path: "/files",
        params,
        query: {},
        headers: {},
        body: undefined,
    };
}

/** Lit le corps en flux d'une réponse, ce qui ferme aussi le fichier. */
async function readBody(response: HttpResponse): Promise<Buffer> {
    expect(response.body).toBeInstanceOf(Readable);
    return buffer(response.body as Readable);
}

describe("Service de fichiers", () => {
    let root: string;
    let directory: string;

    beforeEach(async () => {
        // `directory` est le répertoire servi ; `root` contient aussi un fichier qui doit rester inaccessible.
        root = await mkdtemp(join(tmpdir(), "framework-serve-"));
        directory = join(root, "uploads");
        await mkdir(join(directory, "carnets"), { recursive: true });
        await writeFile(join(directory, "photo.png"), PNG);
        await writeFile(join(directory, "carnets", "plage.JPG"), "jpeg");
        await writeFile(join(directory, "notes"), "texte");
        await writeFile(join(root, "secret.txt"), "secret");
    });

    afterEach(async () => {
        await rm(root, { recursive: true, force: true });
        routeRegistry.clear();
        vi.unstubAllEnvs();
        vi.restoreAllMocks();
    });

    function files() {
        return createFileService({ directory, maxSizeBytes: 1024, allowedTypes: ["image/png"] });
    }

    describe("fichier servi", () => {
        it("envoie le fichier en flux, avec son type et sa taille", async () => {
            const response = await files().serve()(serveContext({ path: "photo.png" }));

            expect(response.status).toBe(200);
            expect(response.headers).toEqual({
                "Content-Type": "image/png",
                "Content-Length": String(PNG.length),
            });
            expect(await readBody(response)).toEqual(PNG);
        });

        it("sert un fichier d'un sous-dossier, et devine le type d'après l'extension", async () => {
            const nested = await files().serve()(serveContext({ path: "carnets/plage.JPG" }));
            const withoutExtension = await files().serve()(serveContext({ path: "notes" }));

            expect(nested.headers?.["Content-Type"]).toBe("image/jpeg");
            expect((await readBody(nested)).toString()).toBe("jpeg");
            expect(withoutExtension.headers?.["Content-Type"]).toBe("application/octet-stream");
            await readBody(withoutExtension);
        });

        it("sert le répertoire choisi par la route, avec un autre nom de paramètre", async () => {
            const serve = files().serve({ directory: join(directory, "carnets"), parameter: "file" });

            const response = await serve(serveContext({ file: "plage.JPG" }));

            expect((await readBody(response)).toString()).toBe("jpeg");
        });

        it("suit un lien symbolique qui reste dans le répertoire", async () => {
            await symlink(join(directory, "photo.png"), join(directory, "lien.png"));

            const response = await files().serve()(serveContext({ path: "lien.png" }));

            expect(await readBody(response)).toEqual(PNG);
        });
    });

    describe("chemin forgé", () => {
        // Le contrôleur reçoit le paramètre déjà décodé par le routeur : « %2e%2e%2f » arrive « ../ ».
        const forged = [
            "../secret.txt",
            "carnets/../../secret.txt",
            ".env",
            "carnets/./plage.JPG",
            "carnets//plage.JPG",
            "carnets\\..\\..\\secret.txt",
            "photo.png\0.txt",
        ];

        it.each(forged)("refuse %s avec 400, sans toucher au disque", async (path) => {
            const response = await files().serve()(serveContext({ path }));

            expect(response).toEqual({
                status: 400,
                body: {
                    error: {
                        code: "INVALID_PATH",
                        message: "Le chemin du fichier est invalide.",
                        details: [
                            { field: "params.path", message: "ne doit pas sortir du répertoire des fichiers" },
                        ],
                    },
                },
            });
        });

        it("refuse un lien symbolique qui mène hors du répertoire", async () => {
            await symlink(join(root, "secret.txt"), join(directory, "evasion.txt"));

            const response = await files().serve()(serveContext({ path: "evasion.txt" }));

            expect(response.status).toBe(404);
        });
    });

    describe("fichier introuvable", () => {
        const notFound = {
            status: 404,
            body: { error: { code: "NOT_FOUND", message: "Fichier introuvable.", details: [] } },
        };

        it("répond 404 pour un fichier absent ou un dossier", async () => {
            expect(await files().serve()(serveContext({ path: "absent.png" }))).toEqual(notFound);
            expect(await files().serve()(serveContext({ path: "photo.png/x" }))).toEqual(notFound);
            expect(await files().serve()(serveContext({ path: "carnets" }))).toEqual(notFound);
        });

        it("répond 404 tant que le répertoire n'existe pas", async () => {
            const serve = files().serve({ directory: join(root, "pas-encore-cree") });

            expect(await serve(serveContext({ path: "photo.png" }))).toEqual(notFound);
        });
    });

    it("signale une route qui ne déclare pas le paramètre du chemin", async () => {
        await expect(files().serve()(serveContext({}))).rejects.toThrow(
            "files.serve : la route doit déclarer le paramètre {path...}"
        );
    });

    it("refuse un répertoire vide à la déclaration", () => {
        expect(() => files().serve({ directory: "" })).toThrow("files.serve : directory ne peut pas être vide");
    });

    describe("suppression", () => {
        it("supprime un fichier du répertoire par défaut ou d'un autre", async () => {
            await files().remove("photo.png");
            await files().remove("plage.JPG", join(directory, "carnets"));

            expect((await readdir(directory)).sort()).toEqual(["carnets", "notes"]);
            expect(await readdir(join(directory, "carnets"))).toEqual([]);
        });

        it("ne signale pas un fichier déjà absent", async () => {
            await expect(files().remove("absent.png")).resolves.toBeUndefined();
        });

        it("refuse un nom qui sortirait du répertoire", async () => {
            await expect(files().remove("../secret.txt")).rejects.toThrow(
                "files.remove : le nom de fichier ne doit pas sortir du répertoire"
            );
            expect(await readdir(root)).toContain("secret.txt");
        });
    });

    describe("à travers le kernel", () => {
        /** Requête brute : fetch normaliserait « .. » avant l'envoi, un attaquant non. */
        function rawGet(port: number, path: string): Promise<{ status: number; body: string }> {
            return new Promise((resolve, reject) => {
                const outgoing = request({ host: "127.0.0.1", port, path }, (incoming) => {
                    const chunks: Buffer[] = [];
                    incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
                    incoming.on("end", () =>
                        resolve({ status: incoming.statusCode ?? 0, body: Buffer.concat(chunks).toString() })
                    );
                });
                outgoing.on("error", reject);
                outgoing.end();
            });
        }

        it("sert un fichier et refuse un chemin forgé envoyé tel quel", async () => {
            vi.stubEnv("CORS_ENABLED", undefined);
            vi.stubEnv("SECURITY_HEADERS", undefined);
            routeRegistry.get("/files/{path...}", files().serve()).name("files.show");
            await writeFile(join(directory, "carnets", "plage bis.JPG"), "jpeg bis");
            const server = await startServer(0);

            try {
                const address = server.address();

                if (address === null || typeof address === "string") {
                    throw new Error("Impossible de récupérer le port");
                }

                const response = await fetch(`http://127.0.0.1:${address.port}/files/photo.png`);
                const forged = await rawGet(address.port, "/files/../secret.txt");
                const encoded = await rawGet(address.port, "/files/..%2Fsecret.txt");
                const dots = await rawGet(address.port, "/files/%2e%2e%2fsecret.txt");
                const backslashes = await rawGet(address.port, "/files/carnets%5C..%5C..%5Csecret.txt");
                const nul = await rawGet(address.port, "/files/photo.png%00.txt");
                // Décodé une seule fois : « %252e%252e » devient le nom littéral « %2e%2e », absent.
                const doubleEncoded = await rawGet(address.port, "/files/%252e%252e%252fsecret.txt");
                const malformed = await rawGet(address.port, "/files/%E0%A4%A");
                const spaced = await fetch(`http://127.0.0.1:${address.port}/files/carnets/plage%20bis.JPG`);

                expect(response.status).toBe(200);
                expect(response.headers.get("content-type")).toBe("image/png");
                expect(response.headers.get("content-length")).toBe(String(PNG.length));
                expect(response.headers.get("x-content-type-options")).toBe("nosniff");
                expect(Buffer.from(await response.arrayBuffer())).toEqual(PNG);
                expect(forged.status).toBe(400);
                expect(encoded.status).toBe(400);
                expect(dots.status).toBe(400);
                expect(backslashes.status).toBe(400);
                expect(nul.status).toBe(400);
                expect(doubleEncoded.status).toBe(404);
                expect(malformed.status).toBe(400);
                expect(JSON.parse(malformed.body)).toEqual({
                    error: {
                        code: "INVALID_PATH",
                        message: "The request path contains an invalid percent-encoding.",
                    },
                });
                expect(spaced.status).toBe(200);
                expect(await spaced.text()).toBe("jpeg bis");
                expect(forged.body).not.toContain("secret");
            } finally {
                await stopServer(server);
            }
        });
    });
});
