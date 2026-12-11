import { randomUUID } from "node:crypto";
import { mkdir, open, rm, type FileHandle } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { Controller, HttpResponse } from "../router.ts";
import { validationErrorResponse } from "../validation/request.ts";
import type { ValidationIssue } from "../validation/validators.ts";
import { detectFileType, SIGNATURE_LENGTH, type FileType } from "./file-types.ts";
import {
    createMultipartParser,
    MalformedMultipartError,
    readBoundary,
    type MultipartEvent,
    type PartHeaders,
} from "./multipart.ts";
import { formatSize, parseSize, type Size } from "./size.ts";

/** Ce qu'une route accepte pour un champ de fichier. Sans option, les valeurs de la configuration s'appliquent. */
export type FileRule = {
    /** Répertoire où écrire le fichier, absolu ou relatif au dossier de lancement. Défaut : `UPLOAD_DIRECTORY`. */
    readonly directory?: string;
    /**
     * Taille maximale : un nombre d'octets, ou un texte avec unité (`"500K"`, `"2M"`, `"2Mo"`, `"1G"`).
     * Défaut et plafond : `UPLOAD_MAX_SIZE_BYTES`.
     */
    readonly maxSize?: Size;
    /** Types MIME acceptés. Défaut et plafond : `UPLOAD_ALLOWED_TYPES`. */
    readonly types?: readonly string[];
    /** Le fichier peut manquer. Par défaut, il est obligatoire. */
    readonly optional?: boolean;
};

/** Les champs de fichier d'une route, par nom de champ du formulaire. */
export type FileRules = Readonly<Record<string, FileRule>>;

/** Un fichier reçu et écrit sur le disque, tel que le contrôleur le trouve dans `context.files`. */
export type UploadedFile = {
    /** Nom du champ du formulaire. */
    readonly field: string;
    /** Nom généré sur le disque (« 3f2a….png ») : c'est lui qu'on enregistre en base. */
    readonly name: string;
    /** Chemin absolu du fichier. */
    readonly path: string;
    /** Type reconnu d'après le contenu, et non celui annoncé par le client. */
    readonly type: string;
    /** Taille, en octets. */
    readonly size: number;
    /** Nom donné par le client, sans son chemin. Indicatif : il ne doit jamais servir à construire un chemin. */
    readonly originalName: string;
};

/** Valeurs de la configuration, déjà vérifiées par `createFileService` : défauts et plafonds de chaque règle. */
export type UploadDefaults = {
    readonly directory: string;
    readonly maxSizeBytes: number;
    readonly allowedTypes: readonly FileType[];
};

type ResolvedRule = {
    readonly directory: string;
    readonly maxSizeBytes: number;
    readonly types: readonly FileType[];
    readonly optional: boolean;
};

/** Nombre maximal de parties (champs texte et fichiers) dans un corps. */
export const MAX_PARTS = 100;

/** Taille cumulée maximale des champs texte, en octets : ils sont gardés en mémoire, contrairement aux fichiers. */
export const MAX_TEXT_BYTES = 1024 * 1024;

/** Corps d'erreur au format `{ error: { code, message, details } }`, comme la réponse 422 de la validation. */
export function fileErrorResponse(
    status: number,
    code: string,
    message: string,
    details: readonly ValidationIssue[],
): HttpResponse {
    return { status, body: { error: { code, message, details } } };
}

export function malformedResponse(reason: string): HttpResponse {
    return fileErrorResponse(400, "MALFORMED_MULTIPART", "Le corps multipart/form-data est mal formé.", [
        { field: "body", message: reason },
    ]);
}

function notMultipartResponse(): HttpResponse {
    return fileErrorResponse(415, "UNSUPPORTED_MEDIA_TYPE", "Le type du corps n'est pas accepté.", [
        { field: "body", message: "doit être envoyé en multipart/form-data" },
    ]);
}

/** Levée pendant la lecture du corps : la requête est refusée avec `response`. */
class UploadRejected extends Error {
    readonly response: HttpResponse;

    constructor(response: HttpResponse) {
        super("Téléversement refusé.");
        this.name = "UploadRejected";
        this.response = response;
    }
}

function tooLarge(field: string, message: string): UploadRejected {
    return new UploadRejected(
        fileErrorResponse(413, "PAYLOAD_TOO_LARGE", "Le corps de la requête dépasse une limite de taille.", [
            { field, message },
        ]),
    );
}

function unsupportedType(field: string, message: string): UploadRejected {
    return new UploadRejected(
        fileErrorResponse(415, "UNSUPPORTED_MEDIA_TYPE", "Le type d'un fichier n'est pas accepté.", [
            { field, message },
        ]),
    );
}

function invalid(field: string, message: string): UploadRejected {
    return new UploadRejected(validationErrorResponse([{ field, message }]));
}

/**
 * Résout un répertoire en chemin absolu. Une chaîne vide est refusée : `resolve("")` donnerait le
 * dossier de lancement, qui contient le code et le `.env`.
 */
export function resolveDirectory(directory: string, option: string): string {
    if (directory.trim() === "") {
        throw new Error(`${option} ne peut pas être vide`);
    }

    return resolve(directory);
}

/** Vérifie les règles d'une route dès sa déclaration, donc au démarrage, et les complète avec la configuration. */
function resolveRules(defaults: UploadDefaults, rules: FileRules): ReadonlyMap<string, ResolvedRule> {
    const resolved = new Map<string, ResolvedRule>();

    for (const [field, rule] of Object.entries(rules)) {
        const option = (name: string) => `files.upload : ${name} du champ « ${field} »`;
        const maxSizeBytes = rule.maxSize === undefined ? defaults.maxSizeBytes : parseSize(rule.maxSize);

        if (maxSizeBytes === undefined) {
            throw new Error(
                `${option("maxSize")} doit être un nombre entier d'octets ou une taille comme "500K", "2M" ou "1G"`,
            );
        }

        // Une route peut resserrer les limites de la configuration, jamais les élargir.
        if (maxSizeBytes < 1 || maxSizeBytes > defaults.maxSizeBytes) {
            throw new Error(
                `${option("maxSize")} doit être compris entre 1 octet et ${formatSize(defaults.maxSizeBytes)} (UPLOAD_MAX_SIZE_BYTES)`,
            );
        }

        const types =
            rule.types === undefined
                ? defaults.allowedTypes
                : rule.types.map((mime) => {
                      const type = defaults.allowedTypes.find((allowed) => allowed.mime === mime);

                      if (type === undefined) {
                          throw new Error(`${option("types")} contient ${mime}, absent de UPLOAD_ALLOWED_TYPES`);
                      }
                      return type;
                  });

        if (types.length === 0) {
            throw new Error(`${option("types")} doit contenir au moins un type`);
        }

        resolved.set(field, {
            directory: resolveDirectory(rule.directory ?? defaults.directory, option("directory")),
            maxSizeBytes,
            types,
            optional: rule.optional === true,
        });
    }

    return resolved;
}

/** Supprime des fichiers déjà écrits. Une suppression qui échoue n'empêche pas les autres, ni la réponse. */
export async function removeFiles(files: Iterable<UploadedFile>): Promise<void> {
    await Promise.allSettled([...files].map((file) => rm(file.path, { force: true })));
}

/** `write` peut n'écrire qu'une partie des octets : on recommence avec la suite. */
async function writeAll(handle: FileHandle, bytes: Buffer): Promise<void> {
    let offset = 0;

    while (offset < bytes.length) {
        const { bytesWritten } = await handle.write(bytes, offset);
        offset += bytesWritten;
    }
}

/** Le nom de fichier sans son chemin : certains navigateurs envoient « C:\Users\…\plage.jpg ». */
function baseName(filename: string): string {
    return filename.slice(Math.max(filename.lastIndexOf("/"), filename.lastIndexOf("\\")) + 1);
}

function extensionOf(name: string): string {
    const dot = name.lastIndexOf(".");
    return dot === -1 ? "" : name.slice(dot + 1).toLowerCase();
}

/** Reçoit le contenu d'une partie, morceau par morceau. */
type PartReceiver = {
    write(bytes: Buffer): Promise<void>;
    finish(): Promise<void>;
    /** Abandonne la partie après un refus : rien de ce qu'elle a écrit ne reste sur le disque. */
    discard(): Promise<void>;
};

type ReceivedBody = {
    readonly fields: Record<string, string>;
    readonly files: Record<string, UploadedFile>;
};

/**
 * Reçoit les parties d'une requête : les champs texte en mémoire, les fichiers sur le disque.
 * Toute règle non respectée lève `UploadRejected` ; `discardAll` retire alors ce qui a été écrit.
 */
function createReceiver(rules: ReadonlyMap<string, ResolvedRule>) {
    // Des Map plutôt que des objets : un champ nommé « __proto__ » reste un champ comme un autre.
    const fields = new Map<string, string>();
    const files = new Map<string, UploadedFile>();
    let current: PartReceiver | undefined;
    let parts = 0;
    let textBytes = 0;

    function receiveText(name: string): PartReceiver {
        const chunks: Buffer[] = [];

        return {
            async write(bytes) {
                textBytes += bytes.length;

                if (textBytes > MAX_TEXT_BYTES) {
                    throw tooLarge(`body.${name}`, `les champs texte dépassent ${formatSize(MAX_TEXT_BYTES)} au total`);
                }
                chunks.push(bytes);
            },
            async finish() {
                fields.set(name, Buffer.concat(chunks).toString("utf8"));
            },
            async discard() {
                // Rien n'a été écrit sur le disque.
            },
        };
    }

    function receiveFile(field: string, filename: string, rule: ResolvedRule): PartReceiver {
        const path = `files.${field}`;
        // Premiers octets, gardés tant qu'ils ne suffisent pas à reconnaître le type.
        let head = Buffer.alloc(0);
        let size = 0;
        let file: { readonly handle: FileHandle; readonly name: string; readonly path: string; readonly type: FileType } | undefined;

        async function start() {
            // Le type se décide sur le contenu, jamais sur le Content-Type ou le nom annoncés par le client.
            const type = detectFileType(head);

            if (type === undefined || !rule.types.includes(type)) {
                throw unsupportedType(path, `doit être de type ${rule.types.map((allowed) => allowed.mime).join(", ")}`);
            }
            if (!type.extensions.includes(extensionOf(baseName(filename)))) {
                throw unsupportedType(path, "a une extension qui ne correspond pas à son contenu");
            }

            await mkdir(rule.directory, { recursive: true });
            // Nom généré : rien de ce que le client envoie n'entre dans le chemin. « wx » refuse d'écraser un fichier.
            const name = `${randomUUID()}.${type.extensions[0]}`;
            const filePath = join(rule.directory, name);
            const opened = { handle: await open(filePath, "wx"), name, path: filePath, type };

            // Connu de `discard` avant la première écriture, au cas où elle échouerait.
            file = opened;
            await writeAll(opened.handle, head);
            return opened;
        }

        return {
            async write(bytes) {
                size += bytes.length;

                // Vérifié avant d'écrire : le disque ne reçoit jamais plus que la taille autorisée.
                if (size > rule.maxSizeBytes) {
                    throw tooLarge(path, `dépasse la taille maximale de ${formatSize(rule.maxSizeBytes)}`);
                }

                if (file !== undefined) {
                    await writeAll(file.handle, bytes);
                    return;
                }

                head = Buffer.concat([head, bytes]);

                if (head.length >= SIGNATURE_LENGTH) {
                    await start();
                }
            },

            async finish() {
                // Un champ de fichier laissé vide dans un formulaire arrive comme une partie sans contenu.
                if (size === 0) {
                    return;
                }

                // Un fichier plus court que la signature la plus longue n'est ouvert qu'ici.
                const opened = file ?? (await start());
                await opened.handle.close();
                files.set(field, {
                    field,
                    name: opened.name,
                    path: opened.path,
                    type: opened.type.mime,
                    size,
                    originalName: baseName(filename),
                });
            },

            async discard() {
                if (file === undefined) {
                    return;
                }

                await file.handle.close();
                await rm(file.path, { force: true });
            },
        };
    }

    function openPart({ name, filename }: PartHeaders): PartReceiver {
        const rule = rules.get(name);

        if (filename === undefined) {
            if (rule !== undefined) {
                throw invalid(`files.${name}`, "doit être un fichier");
            }
            if (fields.has(name)) {
                throw invalid(`body.${name}`, "est envoyé plusieurs fois");
            }
            return receiveText(name);
        }

        if (rule === undefined) {
            throw invalid(`files.${name}`, "n'est pas un champ de fichier attendu");
        }
        if (files.has(name)) {
            throw invalid(`files.${name}`, "ne doit contenir qu'un seul fichier");
        }
        return receiveFile(name, filename, rule);
    }

    return {
        async handle(event: MultipartEvent): Promise<void> {
            if (event.kind === "part") {
                parts += 1;

                if (parts > MAX_PARTS) {
                    throw tooLarge("body", `contient plus de ${MAX_PARTS} champs`);
                }
                current = openPart(event.headers);
            } else if (event.kind === "data") {
                // Le parseur émet toujours « part » avant le contenu et la fin d'une partie.
                await current?.write(event.bytes);
            } else {
                await current?.finish();
                current = undefined;
            }
        },

        /** Les fichiers obligatoires absents, une fois tout le corps lu. */
        missingFiles(): ValidationIssue[] {
            return [...rules]
                .filter(([field, rule]) => !rule.optional && !files.has(field))
                .map(([field]) => ({ field: `files.${field}`, message: "est obligatoire" }));
        },

        result(): ReceivedBody {
            return { fields: Object.fromEntries(fields), files: Object.fromEntries(files) };
        },

        async discardAll(): Promise<void> {
            await current?.discard();
            current = undefined;
            await removeFiles(files.values());
            files.clear();
        },
    };
}

/**
 * Lit tout le corps et passe chaque événement à `handle`.
 * Après une erreur, la suite du corps est lue sans être gardée, puis l'erreur est relancée : le client
 * reçoit ainsi la réponse d'erreur, au lieu d'une connexion coupée en plein envoi.
 */
async function readBody(
    body: AsyncIterable<Uint8Array>,
    boundary: string,
    handle: (event: MultipartEvent) => Promise<void>,
): Promise<void> {
    const parser = createMultipartParser(boundary);
    let failure: unknown;

    for await (const chunk of body) {
        if (failure !== undefined) {
            continue;
        }

        try {
            for (const event of parser.push(chunk)) {
                await handle(event);
            }
        } catch (error) {
            failure = error;
        }
    }

    if (failure !== undefined) {
        throw failure;
    }
    parser.end();
}

/**
 * Construit le contrôleur d'une route qui reçoit des fichiers (voir `FileService.upload`).
 * Les règles sont vérifiées ici, à la déclaration de la route.
 */
export function createUploadController(defaults: UploadDefaults, rules: FileRules, controller: Controller): Controller {
    const resolvedRules = resolveRules(defaults, rules);

    return async (context) => {
        // Le kernel ne laisse le corps en flux que pour multipart/form-data.
        if (context.bodyStream === undefined) {
            return notMultipartResponse();
        }

        const boundary = readBoundary(context.headers["content-type"]);

        if (boundary === undefined) {
            return malformedResponse("l'en-tête Content-Type n'indique pas de limite (boundary) valide");
        }

        const receiver = createReceiver(resolvedRules);

        try {
            await readBody(context.bodyStream, boundary, (event) => receiver.handle(event));
        } catch (error) {
            await receiver.discardAll();

            if (error instanceof UploadRejected) {
                return error.response;
            }
            if (error instanceof MalformedMultipartError) {
                return malformedResponse(error.message);
            }
            // Connexion coupée, disque plein… : rien ne reste sur le disque, et le kernel répond 500.
            throw error;
        }

        const missing = receiver.missingFiles();

        if (missing.length > 0) {
            await receiver.discardAll();
            return validationErrorResponse(missing);
        }

        const { fields, files } = receiver.result();
        // Les champs texte deviennent le corps : `validated` peut les vérifier comme un corps JSON.
        context.body = fields;
        context.files = files;

        let response: HttpResponse;

        try {
            response = await controller(context);
        } catch (error) {
            await removeFiles(Object.values(files));
            throw error;
        }

        // Requête refusée après coup (422 de validated, conflit…) : aucune entité ne référence ces fichiers.
        if ((response.status ?? 200) >= 400) {
            await removeFiles(Object.values(files));
        }

        return response;
    };
}
