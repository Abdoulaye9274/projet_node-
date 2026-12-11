import { open, realpath, rm, type FileHandle } from "node:fs/promises";
import { extname, join, sep } from "node:path";
import type { Controller, HttpResponse } from "../router.ts";
import { contentTypeForExtension } from "./file-types.ts";
import { fileErrorResponse, resolveDirectory } from "./upload.ts";

export type ServeOptions = {
    /** Répertoire dont les fichiers sont servis, absolu ou relatif au dossier de lancement. Défaut : `UPLOAD_DIRECTORY`. */
    readonly directory?: string;
    /** Paramètre de la route qui reçoit le chemin du fichier, déclaré `{path...}`. Défaut : `"path"`. */
    readonly parameter?: string;
};

/**
 * Découpe un chemin relatif (« avatars/3f2a.png ») en segments, ou renvoie `undefined` s'il pourrait
 * sortir du répertoire ou viser un fichier caché. Sont refusés : un segment vide, un segment qui
 * commence par un point (« . », « .. », « .env »), une barre oblique inverse et l'octet nul.
 */
export function safeSegments(path: string): string[] | undefined {
    const segments = path.split("/");
    const forged = segments.some(
        (segment) =>
            segment === "" || segment.startsWith(".") || segment.includes("\\") || segment.includes("\0"),
    );

    return forged ? undefined : segments;
}

function invalidPathResponse(): HttpResponse {
    return fileErrorResponse(400, "INVALID_PATH", "Le chemin du fichier est invalide.", [
        { field: "params.path", message: "ne doit pas sortir du répertoire des fichiers" },
    ]);
}

function notFoundResponse(): HttpResponse {
    return fileErrorResponse(404, "NOT_FOUND", "Fichier introuvable.", []);
}

async function realPathOf(path: string): Promise<string | undefined> {
    try {
        return await realpath(path);
    } catch {
        // Absent ou illisible : dans les deux cas, il n'y a rien à servir.
        return undefined;
    }
}

/**
 * Ouvre le fichier visé s'il se trouve vraiment dans `root`. `realpath` suit les liens symboliques :
 * un lien posé dans le répertoire et qui mène ailleurs est donc refusé, lui aussi.
 */
async function openInside(
    root: string,
    segments: readonly string[],
): Promise<{ readonly handle: FileHandle; readonly path: string; readonly size: number } | undefined> {
    const realRoot = await realPathOf(root);
    const realTarget = await realPathOf(join(root, ...segments));

    if (realRoot === undefined || realTarget === undefined || !realTarget.startsWith(realRoot + sep)) {
        return undefined;
    }

    // Ouvert avant d'être examiné : le fichier envoyé est bien celui dont on lit la taille.
    const handle = await open(realTarget, "r");
    const stats = await handle.stat();

    if (!stats.isFile()) {
        await handle.close();
        return undefined;
    }

    return { handle, path: realTarget, size: stats.size };
}

/** Construit le contrôleur qui sert les fichiers d'un répertoire (voir `FileService.serve`). */
export function createServeController(defaultDirectory: string, options: ServeOptions): Controller {
    const root = resolveDirectory(options.directory ?? defaultDirectory, "files.serve : directory");
    const parameter = options.parameter ?? "path";

    return async (context) => {
        const rawPath = context.params[parameter];

        if (rawPath === undefined) {
            throw new Error(`files.serve : la route doit déclarer le paramètre {${parameter}...}`);
        }

        // Le routeur rend le chemin tel qu'il est écrit dans l'URL : « %2e%2e%2f » y est encore encodé.
        let decodedPath: string;

        try {
            decodedPath = decodeURIComponent(rawPath);
        } catch {
            return invalidPathResponse();
        }

        const segments = safeSegments(decodedPath);

        if (segments === undefined) {
            return invalidPathResponse();
        }

        const file = await openInside(root, segments);

        if (file === undefined) {
            return notFoundResponse();
        }

        return {
            status: 200,
            headers: {
                "Content-Type": contentTypeForExtension(extname(file.path).slice(1)),
                "Content-Length": String(file.size),
            },
            // Lu et envoyé morceau par morceau par le kernel ; le fichier se ferme à la fin de l'envoi.
            body: file.handle.createReadStream(),
        };
    };
}

/** Supprime un fichier du répertoire (voir `FileService.remove`). Un fichier déjà absent n'est pas une erreur. */
export async function removeStoredFile(defaultDirectory: string, name: string, directory?: string): Promise<void> {
    const segments = safeSegments(name);

    if (segments === undefined) {
        throw new Error("files.remove : le nom de fichier ne doit pas sortir du répertoire");
    }

    const root = resolveDirectory(directory ?? defaultDirectory, "files.remove : directory");
    await rm(join(root, ...segments), { force: true });
}
