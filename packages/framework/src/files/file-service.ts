import type { Controller } from "../router.ts";
import { FILE_TYPES, findFileType } from "./file-types.ts";
import { createServeController, removeStoredFile, type ServeOptions } from "./serve.ts";
import { createUploadController, resolveDirectory, type FileRules } from "./upload.ts";

/**
 * Options du service de fichiers. Même forme que le bloc `uploads` de la configuration,
 * que l'application passe tel quel : `createFileService(config.uploads)`.
 */
export type FileServiceOptions = {
    /** Répertoire par défaut des fichiers (`UPLOAD_DIRECTORY`). */
    readonly directory: string;
    /** Taille maximale par défaut, et plafond de toutes les routes (`UPLOAD_MAX_SIZE_BYTES`). */
    readonly maxSizeBytes: number;
    /** Types acceptés par défaut, et seuls types possibles pour une route (`UPLOAD_ALLOWED_TYPES`). */
    readonly allowedTypes: readonly string[];
};

export type FileService = {
    /**
     * Enveloppe le contrôleur d'une route qui reçoit des fichiers en multipart/form-data.
     * Chaque fichier est écrit sur le disque au fil de sa réception, sous un nom généré.
     * Le contrôleur trouve ensuite les fichiers dans `context.files` et les champs texte dans
     * `context.body`, ce qui permet de l'écrire avec `validated`.
     */
    upload(rules: FileRules, controller: Controller): Controller;
    /** Contrôleur d'une route `{path...}` qui envoie un fichier du répertoire en flux. */
    serve(options?: ServeOptions): Controller;
    /** Supprime un fichier du répertoire (`directory`, ou celui de la configuration), par exemple l'ancien avatar. */
    remove(name: string, directory?: string): Promise<void>;
};

export function createFileService(options: FileServiceOptions): FileService {
    // Comme les autres fabriques du framework, les options sont revérifiées à la création.
    const directory = resolveDirectory(options.directory, "directory (UPLOAD_DIRECTORY)");
    const { maxSizeBytes } = options;

    if (!Number.isSafeInteger(maxSizeBytes) || maxSizeBytes < 1) {
        throw new Error("maxSizeBytes (UPLOAD_MAX_SIZE_BYTES) doit être un entier supérieur ou égal à 1");
    }

    if (options.allowedTypes.length === 0) {
        throw new Error("allowedTypes (UPLOAD_ALLOWED_TYPES) doit contenir au moins un type");
    }

    // Le type d'un fichier se reconnaît à sa signature : un type sans signature connue ne pourrait
    // jamais être accepté, mieux vaut le signaler au démarrage.
    const allowedTypes = options.allowedTypes.map((mime) => {
        const type = findFileType(mime);

        if (type === undefined) {
            throw new Error(
                `allowedTypes (UPLOAD_ALLOWED_TYPES) contient un type que le framework ne sait pas reconnaître : ${mime} (types reconnus : ${FILE_TYPES.map((known) => known.mime).join(", ")})`,
            );
        }
        return type;
    });

    const defaults = { directory, maxSizeBytes, allowedTypes };

    return {
        upload: (rules, controller) => createUploadController(defaults, rules, controller),
        serve: (serveOptions = {}) => createServeController(directory, serveOptions),
        remove: (name, fileDirectory) => removeStoredFile(directory, name, fileDirectory),
    };
}
