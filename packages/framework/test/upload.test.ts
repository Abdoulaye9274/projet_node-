import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    createFileService,
    routeRegistry,
    startServer,
    stopServer,
    v,
    validated,
    type Controller,
    type FileServiceOptions,
    type RequestContext,
    type UploadedFile,
} from "../src/index.ts";
import { MAX_PARTS, MAX_TEXT_BYTES } from "../src/files/upload.ts";

const BOUNDARY = "----limite-de-test";

const PNG = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.alloc(40, 7)]);
const JPEG = Buffer.concat([Buffer.from("ffd8ffe0", "hex"), Buffer.alloc(40, 3)]);
const GIF = Buffer.concat([Buffer.from("GIF89a", "latin1"), Buffer.alloc(40, 1)]);

type Part = { name: string; filename?: string; content: Buffer | string };

/** Corps multipart/form-data, écrit comme le ferait un navigateur. */
function multipart(parts: readonly Part[]): Buffer {
    const chunks: Buffer[] = [];

    for (const part of parts) {
        const filename = part.filename === undefined ? "" : `; filename="${part.filename}"`;
        chunks.push(
            Buffer.from(
                `--${BOUNDARY}\r\nContent-Disposition: form-data; name="${part.name}"${filename}\r\n` +
                    "Content-Type: application/octet-stream\r\n\r\n"
            ),
            Buffer.from(part.content),
            Buffer.from("\r\n")
        );
    }

    chunks.push(Buffer.from(`--${BOUNDARY}--\r\n`));
    return Buffer.concat(chunks);
}

async function* inChunks(data: Buffer, chunkSize: number): AsyncGenerator<Buffer> {
    for (let start = 0; start < data.length; start += chunkSize) {
        yield data.subarray(start, start + chunkSize);
    }
}

/** Contexte d'une requête multipart, tel que le kernel le prépare (corps laissé en flux). */
function multipartContext(
    body: AsyncIterable<Uint8Array>,
    contentType = `multipart/form-data; boundary=${BOUNDARY}`
): RequestContext {
    return {
        method: "POST",
        url: "/upload",
        path: "/upload",
        params: {},
        query: {},
        headers: { "content-type": contentType },
        body: undefined,
        bodyStream: body,
    };
}

function contextFor(parts: readonly Part[], chunkSize = 16): RequestContext {
    return multipartContext(inChunks(multipart(parts), chunkSize));
}

/** Contrôleur qui renvoie ce qu'il a reçu, avec 201. */
const echo: Controller = (context) => ({
    status: 201,
    body: { body: context.body, files: context.files },
});

function errorOf(response: { body?: unknown }): unknown {
    return (response.body as { error: unknown }).error;
}

describe("Téléversement de fichiers", () => {
    let directory: string;

    beforeEach(async () => {
        // Un répertoire neuf par test : aucun fichier ne passe d'un test à l'autre.
        directory = await mkdtemp(join(tmpdir(), "framework-upload-"));
    });

    afterEach(async () => {
        await rm(directory, { recursive: true, force: true });
        vi.restoreAllMocks();
    });

    function files(options: Partial<FileServiceOptions> = {}) {
        return createFileService({
            directory,
            maxSizeBytes: 1024,
            allowedTypes: ["image/png", "image/jpeg", "application/pdf"],
            ...options,
        });
    }

    async function storedFiles(path = directory): Promise<string[]> {
        return readdir(path);
    }

    describe("fichier accepté", () => {
        it("écrit le fichier sous un nom généré et passe les champs texte dans le corps", async () => {
            const controller = vi.fn(echo);
            const upload = files().upload({ avatar: {} }, controller);

            const response = await upload(
                contextFor([
                    { name: "displayName", content: "Théo" },
                    { name: "avatar", filename: "moi.png", content: PNG },
                ])
            );

            expect(response.status).toBe(201);
            const context = controller.mock.calls[0]?.[0];
            const avatar = context?.files?.avatar;

            expect(context?.body).toEqual({ displayName: "Théo" });
            expect(avatar).toEqual({
                field: "avatar",
                name: expect.stringMatching(/^[0-9a-f-]{36}\.png$/),
                path: join(directory, avatar?.name ?? ""),
                type: "image/png",
                size: PNG.length,
                originalName: "moi.png",
            });
            expect(await readFile(avatar?.path ?? "")).toEqual(PNG);
            expect(await storedFiles()).toEqual([avatar?.name]);
        });

        it("n'utilise jamais le nom du client dans le chemin, même forgé", async () => {
            const controller = vi.fn(echo);
            const upload = files().upload({ a: {}, b: {} }, controller);

            await upload(
                contextFor([
                    { name: "a", filename: "../../../etc/passwd.png", content: PNG },
                    { name: "b", filename: "C:\\Users\\moi\\Photo.JPEG", content: JPEG },
                ])
            );

            const received = controller.mock.calls[0]?.[0].files ?? {};

            expect(received.a?.originalName).toBe("passwd.png");
            expect(received.b?.originalName).toBe("Photo.JPEG");
            // Le fichier JPEG reçoit l'extension principale de son type, quelle que soit celle du client.
            expect(received.b?.name).toMatch(/\.jpg$/);
            expect((await storedFiles()).sort()).toEqual([received.a?.name, received.b?.name].sort());
        });

        it("écrit chaque champ dans le répertoire choisi par la route, créé au besoin", async () => {
            const controller = vi.fn(echo);
            const covers = join(directory, "carnets", "couvertures");
            const upload = files().upload({ cover: { directory: covers }, other: {} }, controller);

            await upload(
                contextFor([
                    { name: "cover", filename: "plage.png", content: PNG },
                    { name: "other", filename: "doc.png", content: PNG },
                ])
            );

            const received = controller.mock.calls[0]?.[0].files ?? {};
            expect(await storedFiles(covers)).toEqual([received.cover?.name]);
            expect(received.other?.path).toBe(join(directory, received.other?.name ?? ""));
        });

        it("accepte un fichier plus court que la signature la plus longue", async () => {
            const tinyJpeg = Buffer.from("ffd8ffdb00", "hex");
            const controller = vi.fn(echo);
            const upload = files().upload({ photo: {} }, controller);

            await upload(contextFor([{ name: "photo", filename: "mini.jpg", content: tinyJpeg }], 4));

            const photo = controller.mock.calls[0]?.[0].files?.photo;
            expect(photo?.size).toBe(5);
            expect(await readFile(photo?.path ?? "")).toEqual(tinyJpeg);
        });

        it("accepte un fichier facultatif absent ou laissé vide dans le formulaire", async () => {
            const controller = vi.fn(echo);
            const upload = files().upload({ avatar: { optional: true } }, controller);

            const absent = await upload(contextFor([{ name: "displayName", content: "Théo" }]));
            const empty = await upload(contextFor([{ name: "avatar", filename: "", content: "" }]));

            expect([absent.status, empty.status]).toEqual([201, 201]);
            expect(controller.mock.calls.map(([context]) => context.files)).toEqual([{}, {}]);
        });

        it("traite « __proto__ » comme un nom de champ ordinaire", async () => {
            const controller = vi.fn(echo);
            const upload = files().upload({}, controller);

            await upload(contextFor([{ name: "__proto__", content: "valeur" }]));

            const body = controller.mock.calls[0]?.[0].body;
            expect(Object.hasOwn(body as object, "__proto__")).toBe(true);
            expect(Object.getPrototypeOf(body)).toBe(Object.prototype);
        });

        it("garde les fichiers quand le contrôleur réussit, avec ou sans statut explicite", async () => {
            const upload = files().upload({ avatar: {} }, () => ({ body: "ok" }));

            const response = await upload(contextFor([{ name: "avatar", filename: "a.png", content: PNG }]));

            expect(response.status).toBeUndefined();
            expect(await storedFiles()).toHaveLength(1);
        });
    });

    describe("type de fichier", () => {
        async function expectUnsupported(
            part: Part,
            message: string,
            rules = { file: {} }
        ): Promise<void> {
            const controller = vi.fn(echo);
            const response = await files().upload(rules, controller)(contextFor([part]));

            expect(response.status).toBe(415);
            expect(errorOf(response)).toEqual({
                code: "UNSUPPORTED_MEDIA_TYPE",
                message: "Le type d'un fichier n'est pas accepté.",
                details: [{ field: "files.file", message }],
            });
            expect(controller).not.toHaveBeenCalled();
            expect(await storedFiles()).toEqual([]);
        }

        it("refuse un contenu d'un type non autorisé, quel que soit son nom", async () => {
            await expectUnsupported(
                { name: "file", filename: "anim.png", content: GIF },
                "doit être de type image/png, image/jpeg, application/pdf"
            );
        });

        it("refuse un contenu inconnu, même court", async () => {
            await expectUnsupported(
                { name: "file", filename: "script.png", content: "#!/bin/sh\nrm -rf /" },
                "doit être de type image/png, image/jpeg, application/pdf"
            );
            await expectUnsupported(
                { name: "file", filename: "a.png", content: "abc" },
                "doit être de type image/png, image/jpeg, application/pdf"
            );
        });

        it("applique les types de la route", async () => {
            await expectUnsupported(
                { name: "file", filename: "photo.jpg", content: JPEG },
                "doit être de type image/png",
                { file: { types: ["image/png"] } }
            );
        });

        it("refuse une extension qui ne correspond pas au contenu, ou absente", async () => {
            const message = "a une extension qui ne correspond pas à son contenu";

            await expectUnsupported({ name: "file", filename: "photo.jpg", content: PNG }, message);
            await expectUnsupported({ name: "file", filename: "photo", content: PNG }, message);
        });
    });

    describe("taille", () => {
        it("refuse un fichier trop gros sans le garder sur le disque", async () => {
            const big = Buffer.concat([PNG, Buffer.alloc(200)]);
            const upload = files().upload({ file: { maxSize: 100 } }, echo);

            const response = await upload(contextFor([{ name: "file", filename: "a.png", content: big }]));

            expect(response.status).toBe(413);
            expect(errorOf(response)).toEqual({
                code: "PAYLOAD_TOO_LARGE",
                message: "Le corps de la requête dépasse une limite de taille.",
                details: [{ field: "files.file", message: "dépasse la taille maximale de 100 octets" }],
            });
            expect(await storedFiles()).toEqual([]);
        });

        it("refuse un fichier trop gros avant même d'avoir lu sa signature", async () => {
            const upload = files().upload({ file: { maxSize: 5 } }, echo);

            const response = await upload(contextFor([{ name: "file", filename: "a.png", content: PNG }], 64));

            expect(response.status).toBe(413);
            expect(await storedFiles()).toEqual([]);
        });

        it("applique la taille de la configuration par défaut", async () => {
            const upload = files({ maxSizeBytes: 47 }).upload({ file: {} }, echo);

            const response = await upload(contextFor([{ name: "file", filename: "a.png", content: PNG }]));

            expect(response.status).toBe(413);
        });

        it("lit tout le corps après un refus, pour que le client reçoive la réponse", async () => {
            const data = multipart([
                { name: "file", filename: "a.png", content: Buffer.concat([PNG, Buffer.alloc(4000)]) },
            ]);
            let read = 0;

            async function* counted(): AsyncGenerator<Buffer> {
                for await (const chunk of inChunks(data, 100)) {
                    read += chunk.length;
                    yield chunk;
                }
            }

            const response = await files().upload({ file: {} }, echo)(multipartContext(counted()));

            expect(response.status).toBe(413);
            expect(read).toBe(data.length);
        });

        it("limite le nombre de parties", async () => {
            const parts = Array.from({ length: MAX_PARTS + 1 }, (_, index) => ({
                name: `champ${index}`,
                content: "x",
            }));

            const response = await files().upload({}, echo)(contextFor(parts, 4096));

            expect(response.status).toBe(413);
            expect(errorOf(response)).toMatchObject({
                details: [{ field: "body", message: `contient plus de ${MAX_PARTS} champs` }],
            });
        });

        it("limite la taille cumulée des champs texte", async () => {
            const response = await files().upload({}, echo)(
                contextFor([{ name: "summary", content: "a".repeat(MAX_TEXT_BYTES + 1) }], 64 * 1024)
            );

            expect(response.status).toBe(413);
            expect(errorOf(response)).toMatchObject({
                details: [
                    {
                        field: "body.summary",
                        message: "les champs texte dépassent 1 Mo au total",
                    },
                ],
            });
        });
    });

    describe("champs attendus", () => {
        async function expectInvalid(parts: Part[], details: unknown): Promise<void> {
            const controller = vi.fn(echo);
            const response = await files().upload({ avatar: {} }, controller)(contextFor(parts));

            expect(response.status).toBe(422);
            expect(errorOf(response)).toEqual({
                code: "VALIDATION_FAILED",
                message: "Les données envoyées sont invalides.",
                details,
            });
            expect(controller).not.toHaveBeenCalled();
            // Le fichier écrit avant le refus a été retiré.
            expect(await storedFiles()).toEqual([]);
        }

        it("signale un fichier obligatoire absent ou vide", async () => {
            const details = [{ field: "files.avatar", message: "est obligatoire" }];

            await expectInvalid([{ name: "displayName", content: "Théo" }], details);
            await expectInvalid([{ name: "avatar", filename: "", content: "" }], details);
        });

        it("refuse un fichier dans un champ non déclaré", async () => {
            await expectInvalid(
                [
                    { name: "avatar", filename: "a.png", content: PNG },
                    { name: "cv", filename: "cv.pdf", content: "%PDF-1.7" },
                ],
                [{ field: "files.cv", message: "n'est pas un champ de fichier attendu" }]
            );
        });

        it("refuse du texte dans un champ de fichier", async () => {
            await expectInvalid(
                [{ name: "avatar", content: "pas un fichier" }],
                [{ field: "files.avatar", message: "doit être un fichier" }]
            );
        });

        it("refuse un champ envoyé deux fois", async () => {
            await expectInvalid(
                [
                    { name: "avatar", filename: "a.png", content: PNG },
                    { name: "avatar", filename: "b.png", content: PNG },
                ],
                [{ field: "files.avatar", message: "ne doit contenir qu'un seul fichier" }]
            );
            await expectInvalid(
                [
                    { name: "avatar", filename: "a.png", content: PNG },
                    { name: "title", content: "a" },
                    { name: "title", content: "b" },
                ],
                [{ field: "body.title", message: "est envoyé plusieurs fois" }]
            );
        });
    });

    describe("corps de la requête", () => {
        it("refuse un corps qui n'est pas en multipart/form-data", async () => {
            const controller = vi.fn(echo);
            // Pour un corps JSON, le kernel a lu le corps et n'a pas laissé de flux.
            const response = await files().upload({ avatar: {} }, controller)({
                method: "POST",
                url: "/upload",
                path: "/upload",
                params: {},
                query: {},
                headers: { "content-type": "application/json" },
                body: { title: "x" },
            });

            expect(response.status).toBe(415);
            expect(errorOf(response)).toEqual({
                code: "UNSUPPORTED_MEDIA_TYPE",
                message: "Le type du corps n'est pas accepté.",
                details: [{ field: "body", message: "doit être envoyé en multipart/form-data" }],
            });
            expect(controller).not.toHaveBeenCalled();
        });

        it("refuse un Content-Type multipart sans limite valide", async () => {
            const response = await files().upload({}, echo)(
                multipartContext(inChunks(Buffer.alloc(0), 1), "multipart/form-data")
            );

            expect(response.status).toBe(400);
            expect(errorOf(response)).toEqual({
                code: "MALFORMED_MULTIPART",
                message: "Le corps multipart/form-data est mal formé.",
                details: [
                    {
                        field: "body",
                        message: "l'en-tête Content-Type n'indique pas de limite (boundary) valide",
                    },
                ],
            });
        });

        it("refuse un corps tronqué et retire les fichiers déjà écrits", async () => {
            const data = multipart([{ name: "avatar", filename: "a.png", content: PNG }]);

            const response = await files().upload({ avatar: {} }, echo)(
                multipartContext(inChunks(data.subarray(0, data.length - 8), 16))
            );

            expect(response.status).toBe(400);
            expect(errorOf(response)).toMatchObject({
                details: [{ field: "body", message: "Le corps s'arrête avant le séparateur final." }],
            });
            expect(await storedFiles()).toEqual([]);
        });

        it("refuse une partie mal formée au milieu du corps", async () => {
            const data = Buffer.concat([
                multipart([{ name: "avatar", filename: "a.png", content: PNG }]).subarray(0, -`--${BOUNDARY}--\r\n`.length),
                Buffer.from(`--${BOUNDARY}\r\nContent-Type: text/plain\r\n\r\nx\r\n--${BOUNDARY}--\r\n`),
            ]);

            const response = await files().upload({ avatar: {} }, echo)(multipartContext(inChunks(data, 16)));

            expect(response.status).toBe(400);
            expect(await storedFiles()).toEqual([]);
        });

        it("retire les fichiers et relance l'erreur si la connexion est coupée", async () => {
            const data = multipart([
                { name: "avatar", filename: "a.png", content: Buffer.concat([PNG, Buffer.alloc(500)]) },
            ]);

            async function* interrupted(): AsyncGenerator<Buffer> {
                yield data.subarray(0, 300);
                // Le fichier est déjà ouvert sur le disque quand la connexion tombe.
                expect(await storedFiles()).toHaveLength(1);
                throw new Error("connexion coupée");
            }

            await expect(files().upload({ avatar: {} }, echo)(multipartContext(interrupted()))).rejects.toThrow(
                "connexion coupée"
            );
            expect(await storedFiles()).toEqual([]);
        });

        it("relance une erreur du disque après avoir lu tout le corps", async () => {
            // Le répertoire de la route est sous un fichier : mkdir échoue.
            const blocked = join(directory, "occupé");
            await writeFile(blocked, "x");
            const upload = files().upload({ avatar: { directory: join(blocked, "sous-dossier") } }, echo);

            await expect(
                upload(contextFor([{ name: "avatar", filename: "a.png", content: PNG }]))
            ).rejects.toThrow();
        });
    });

    describe("après le contrôleur", () => {
        it("retire les fichiers si le contrôleur répond par une erreur", async () => {
            const upload = files().upload({ avatar: {} }, () => ({ status: 409, body: { error: "conflit" } }));

            const response = await upload(contextFor([{ name: "avatar", filename: "a.png", content: PNG }]));

            expect(response.status).toBe(409);
            expect(await storedFiles()).toEqual([]);
        });

        it("retire les fichiers et relance l'erreur si le contrôleur lève une exception", async () => {
            const upload = files().upload({ avatar: {} }, () => {
                throw new Error("base indisponible");
            });

            await expect(
                upload(contextFor([{ name: "avatar", filename: "a.png", content: PNG }]))
            ).rejects.toThrow("base indisponible");
            expect(await storedFiles()).toEqual([]);
        });

        it("se combine avec validated : les champs texte sont vérifiés, le fichier retiré en cas d'erreur", async () => {
            const upload = files().upload(
                { avatar: {} },
                validated(
                    { body: v.object({ displayName: v.string({ minLength: 1 }), age: v.integer({ fromString: true }) }) },
                    (context, { body }) => ({
                        status: 200,
                        body: { ...body, avatar: context.files?.avatar?.name },
                    })
                )
            );
            const avatar = { name: "avatar", filename: "a.png", content: PNG };

            const valid = await upload(
                contextFor([{ name: "displayName", content: "Théo" }, { name: "age", content: "23" }, avatar])
            );
            const invalidResponse = await upload(contextFor([{ name: "displayName", content: "" }, avatar]));

            expect(valid.body).toEqual({ displayName: "Théo", age: 23, avatar: expect.stringMatching(/\.png$/) });
            expect(invalidResponse.status).toBe(422);
            expect(await storedFiles()).toHaveLength(1);
        });
    });

    describe("règles d'une route", () => {
        it("accepte une taille écrite avec une unité", async () => {
            const upload = files({ maxSizeBytes: 2 * 1024 * 1024 }).upload({ file: { maxSize: "1Ko" } }, echo);
            const big = Buffer.concat([PNG, Buffer.alloc(1024)]);

            const accepted = await upload(contextFor([{ name: "file", filename: "a.png", content: PNG }]));
            const refused = await upload(contextFor([{ name: "file", filename: "a.png", content: big }]));

            expect(accepted.status).toBe(201);
            expect(refused.status).toBe(413);
            expect(errorOf(refused)).toMatchObject({
                details: [{ field: "files.file", message: "dépasse la taille maximale de 1 Ko" }],
            });
        });

        it("accepte à la déclaration une taille jusqu'au plafond de la configuration", () => {
            for (const maxSize of [1, "1", "0.5K", "1K", "1 Ko", 1024] as const) {
                expect(() => files().upload({ avatar: { maxSize } }, echo)).not.toThrow();
            }
        });

        it("refuse à la déclaration une taille mal écrite", () => {
            const message =
                'files.upload : maxSize du champ « avatar » doit être un nombre entier d\'octets ou une taille comme "500K", "2M" ou "1G"';

            for (const maxSize of [1.5, "1e3", "-2K", "0x10"] as const) {
                expect(() => files().upload({ avatar: { maxSize } }, echo)).toThrow(message);
            }
        });

        it("refuse à la déclaration une taille hors des bornes de la configuration", () => {
            const message =
                "files.upload : maxSize du champ « avatar » doit être compris entre 1 octet et 1 Ko (UPLOAD_MAX_SIZE_BYTES)";

            for (const maxSize of [0, "0K", "0.0001K", 1025, "2K"] as const) {
                expect(() => files().upload({ avatar: { maxSize } }, echo)).toThrow(message);
            }
        });

        it("refuse à la déclaration un type absent de la configuration, ou une liste vide", () => {
            expect(() => files().upload({ avatar: { types: ["image/gif"] } }, echo)).toThrow(
                "files.upload : types du champ « avatar » contient image/gif, absent de UPLOAD_ALLOWED_TYPES"
            );
            expect(() => files().upload({ avatar: { types: [] } }, echo)).toThrow(
                "files.upload : types du champ « avatar » doit contenir au moins un type"
            );
        });

        it("refuse à la déclaration un répertoire vide", () => {
            expect(() => files().upload({ avatar: { directory: "  " } }, echo)).toThrow(
                "files.upload : directory du champ « avatar » ne peut pas être vide"
            );
        });
    });
});

describe("Téléversement à travers le kernel", () => {
    let directory: string;

    beforeEach(async () => {
        directory = await mkdtemp(join(tmpdir(), "framework-upload-kernel-"));
        routeRegistry.clear();
        // loadConfig lit process.env : on neutralise ce que le poste du développeur aurait défini.
        vi.stubEnv("HTTP_MAX_BODY_SIZE_BYTES", "64");
        vi.stubEnv("CORS_ENABLED", undefined);
        vi.stubEnv("SECURITY_HEADERS", undefined);
    });

    afterEach(async () => {
        routeRegistry.clear();
        vi.unstubAllEnvs();
        await rm(directory, { recursive: true, force: true });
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

    function declareRoute(): void {
        const files = createFileService({ directory, maxSizeBytes: 2048, allowedTypes: ["image/png"] });

        routeRegistry
            .post(
                "/avatar",
                files.upload({ avatar: {} }, (context) => {
                    const avatar: UploadedFile | undefined = context.files?.avatar;
                    return { status: 201, body: { title: (context.body as { title: string }).title, avatar } };
                })
            )
            .register();
    }

    it("reçoit un formulaire envoyé par fetch, sans la limite des corps JSON", async () => {
        declareRoute();
        const form = new FormData();
        form.append("title", "Mon carnet");
        // Plus gros que HTTP_MAX_BODY_SIZE_BYTES : un formulaire multipart n'est pas lu en mémoire par le kernel.
        form.append("avatar", new Blob([Buffer.concat([PNG, Buffer.alloc(1000)])]), "moi.png");

        await withServer(async (baseUrl) => {
            const response = await fetch(`${baseUrl}/avatar`, { method: "POST", body: form });
            const body = (await response.json()) as { title: string; avatar: UploadedFile };

            expect(response.status).toBe(201);
            expect(body.title).toBe("Mon carnet");
            expect(body.avatar.size).toBe(PNG.length + 1000);
            expect(await readdir(directory)).toEqual([body.avatar.name]);
        });
    });

    it("répond 413 à un fichier trop gros au lieu de couper la connexion", async () => {
        declareRoute();
        const form = new FormData();
        form.append("avatar", new Blob([Buffer.concat([PNG, Buffer.alloc(100_000)])]), "moi.png");

        await withServer(async (baseUrl) => {
            const response = await fetch(`${baseUrl}/avatar`, { method: "POST", body: form });

            expect(response.status).toBe(413);
            expect(await readdir(directory)).toEqual([]);
        });
    });

    it("répond 415 à un corps JSON sur une route de téléversement", async () => {
        declareRoute();

        await withServer(async (baseUrl) => {
            const response = await fetch(`${baseUrl}/avatar`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ title: "x" }),
            });

            expect(response.status).toBe(415);
        });
    });

    it("laisse un formulaire multipart en flux même pour une route qui ne le lit pas", async () => {
        routeRegistry
            .post("/ignore", (context) => ({
                body: { body: context.body ?? null, stream: context.bodyStream !== undefined },
            }))
            .register();
        const form = new FormData();
        form.append("title", "x");

        await withServer(async (baseUrl) => {
            const response = await fetch(`${baseUrl}/ignore`, { method: "POST", body: form });

            expect(await response.json()).toEqual({ body: null, stream: true });
        });
    });
});
