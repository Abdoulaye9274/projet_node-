/**
 * Lecture en flux d'un corps multipart/form-data (RFC 7578), écrite à la main.
 *
 * Forme du corps, avec la limite (boundary) annoncée par l'en-tête Content-Type :
 *
 *     --limite\r\n
 *     Content-Disposition: form-data; name="title"\r\n
 *     \r\n
 *     Mon carnet\r\n
 *     --limite\r\n
 *     Content-Disposition: form-data; name="cover"; filename="plage.jpg"\r\n
 *     Content-Type: image/jpeg\r\n
 *     \r\n
 *     <octets du fichier>\r\n
 *     --limite--\r\n
 *
 * Le corps arrive par morceaux de taille quelconque, et un séparateur peut être coupé entre deux
 * morceaux. Le parseur rend donc tout de suite les octets qui ne peuvent pas appartenir à un séparateur
 * et ne garde en attente que les derniers. Il ne garde jamais en mémoire plus qu'un bloc d'en-têtes
 * ou qu'un séparateur, quelle que soit la taille des fichiers.
 *
 * Ce module ne touche ni au disque ni à HTTP : `upload.ts` décide quoi faire de chaque partie.
 */

/** Ce que les en-têtes d'une partie annoncent. Avec `filename`, la partie est un fichier. */
export type PartHeaders = {
    readonly name: string;
    readonly filename?: string;
};

export type MultipartEvent =
    /** Début d'une partie. */
    | { readonly kind: "part"; readonly headers: PartHeaders }
    /** Un morceau du contenu de la partie en cours. */
    | { readonly kind: "data"; readonly bytes: Buffer }
    /** Fin de la partie en cours. */
    | { readonly kind: "end" };

export type MultipartParser = {
    /** Analyse un morceau du corps et renvoie, dans l'ordre, les événements qu'il permet de produire. */
    push(chunk: Uint8Array): MultipartEvent[];
    /** À appeler une fois le corps entièrement lu : lève une erreur s'il manque le séparateur final. */
    end(): void;
};

/** Le corps ne respecte pas le format multipart/form-data. Le message ne recopie jamais le corps. */
export class MalformedMultipartError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "MalformedMultipartError";
    }
}

/** Taille maximale du bloc d'en-têtes d'une partie, ligne vide de fin comprise. */
export const MAX_PART_HEADERS_BYTES = 8 * 1024;

const CRLF = Buffer.from("\r\n", "latin1");
const HEADERS_END = Buffer.from("\r\n\r\n", "latin1");
const DASHES = Buffer.from("--", "latin1");

// RFC 2046 : de 1 à 70 caractères parmi ceux-ci, sans espace à la fin.
const BOUNDARY = /^[0-9A-Za-z'()+_,\-./:=? ]{0,69}[0-9A-Za-z'()+_,\-./:=?]$/;

// Un paramètre d'en-tête : « ; nom=valeur », où la valeur est un mot ou une chaîne entre guillemets.
// Un point-virgule entre guillemets fait partie de la valeur. La barre oblique inverse n'échappe rien :
// les navigateurs l'envoient telle quelle (« C:\Users\… ») et encodent un guillemet en %22 (norme WHATWG).
const PARAMETER = /;\s*[^\s=;]+\s*=\s*(?:"[^"]*"|[^\s;"]*)/g;

/** Le type d'un en-tête sans ses paramètres, en minuscules : « multipart/form-data », « form-data »… */
function mediaType(value: string): string {
    const separator = value.indexOf(";");
    return (separator === -1 ? value : value.slice(0, separator)).trim().toLowerCase();
}

export function isMultipartFormData(contentType: string | undefined): boolean {
    return contentType !== undefined && mediaType(contentType) === "multipart/form-data";
}

/** La limite annoncée par `Content-Type: multipart/form-data; boundary=…`, ou `undefined` si elle manque ou est invalide. */
export function readBoundary(contentType: string | undefined): string | undefined {
    if (contentType === undefined || mediaType(contentType) !== "multipart/form-data") {
        return undefined;
    }

    const boundary = parseHeaderParameters(contentType).get("boundary");
    return boundary !== undefined && BOUNDARY.test(boundary) ? boundary : undefined;
}

/** Les paramètres d'un en-tête comme `form-data; name="cover"; filename="plage.jpg"`, noms en minuscules. */
export function parseHeaderParameters(value: string): Map<string, string> {
    const parameters = new Map<string, string>();

    for (const [parameter] of value.matchAll(PARAMETER)) {
        const equals = parameter.indexOf("=");
        const name = parameter.slice(1, equals).trim().toLowerCase();
        const rawValue = parameter.slice(equals + 1).trim();

        parameters.set(name, rawValue.startsWith('"') ? rawValue.slice(1, -1) : rawValue);
    }

    return parameters;
}

/** Lit le bloc d'en-têtes d'une partie (sans la ligne vide finale). */
function parsePartHeaders(block: string): PartHeaders {
    let disposition: string | undefined;

    for (const line of block.split("\r\n")) {
        const colon = line.indexOf(":");

        if (colon === -1) {
            throw new MalformedMultipartError("Un en-tête de partie est mal formé.");
        }
        // Les autres en-têtes (Content-Type surtout) sont ignorés : le type d'un fichier se lit dans son contenu.
        if (line.slice(0, colon).trim().toLowerCase() === "content-disposition") {
            disposition = line.slice(colon + 1);
        }
    }

    if (disposition === undefined || mediaType(disposition) !== "form-data") {
        throw new MalformedMultipartError("Une partie n'a pas d'en-tête Content-Disposition: form-data.");
    }

    const parameters = parseHeaderParameters(disposition);
    const name = parameters.get("name");

    if (name === undefined || name === "") {
        throw new MalformedMultipartError("Une partie n'a pas de nom.");
    }

    const filename = parameters.get("filename");
    return filename === undefined ? { name } : { name, filename };
}

/**
 * Crée un parseur pour un corps dont la limite est `boundary` (voir `readBoundary`).
 *
 * Le parseur passe par quatre états : le préambule ignoré avant le premier séparateur, ce qui suit
 * un séparateur (« -- » final ou CRLF), les en-têtes d'une partie, puis son contenu jusqu'au séparateur
 * suivant. Il s'arrête après le séparateur final ; ce qui le suit (l'épilogue) est ignoré.
 */
export function createMultipartParser(boundary: string): MultipartParser {
    // Chaque partie est précédée de CRLF, « -- » et la limite. Le tout premier séparateur n'a pas de CRLF
    // devant lui : on en place un au début, et toutes les parties se lisent ensuite de la même façon.
    const delimiter = Buffer.from(`\r\n--${boundary}`, "latin1");
    let pending = Buffer.from(CRLF);
    let state: "preamble" | "delimiter" | "headers" | "body" | "done" = "preamble";

    /** Consomme le début de `pending` si possible. Renvoie `false` quand il faut attendre la suite du corps. */
    function step(events: MultipartEvent[]): boolean {
        if (state === "preamble") {
            const index = pending.indexOf(delimiter);

            if (index === -1) {
                // Le préambule est jeté, sauf ses derniers octets, qui peuvent être le début du séparateur.
                pending = pending.subarray(Math.max(0, pending.length - (delimiter.length - 1)));
                return false;
            }

            pending = pending.subarray(index + delimiter.length);
            state = "delimiter";
            return true;
        }

        if (state === "delimiter") {
            if (pending.length < 2) {
                return false;
            }

            if (pending.subarray(0, 2).equals(DASHES)) {
                state = "done";
                pending = Buffer.alloc(0);
                return false;
            }

            if (!pending.subarray(0, 2).equals(CRLF)) {
                throw new MalformedMultipartError("Un séparateur n'est suivi ni d'un retour à la ligne ni de « -- ».");
            }

            state = "headers";
            return true;
        }

        if (state === "headers") {
            // `pending` commence par le CRLF qui suit le séparateur ; les en-têtes s'arrêtent à la première
            // ligne vide. On ne la cherche que dans les premiers octets : au-delà, le bloc est trop long.
            const end = pending.subarray(0, MAX_PART_HEADERS_BYTES).indexOf(HEADERS_END);

            if (end === -1) {
                if (pending.length >= MAX_PART_HEADERS_BYTES) {
                    throw new MalformedMultipartError("Les en-têtes d'une partie sont trop longs.");
                }
                return false;
            }

            events.push({ kind: "part", headers: parsePartHeaders(pending.subarray(2, end).toString("utf8")) });
            pending = pending.subarray(end + HEADERS_END.length);
            state = "body";
            return true;
        }

        // Contenu d'une partie, jusqu'au prochain séparateur.
        const index = pending.indexOf(delimiter);

        if (index === -1) {
            // Les derniers octets peuvent être le début d'un séparateur coupé entre deux morceaux :
            // on les garde, et on rend tout ce qui les précède.
            const safeLength = pending.length - (delimiter.length - 1);

            if (safeLength > 0) {
                events.push({ kind: "data", bytes: pending.subarray(0, safeLength) });
                pending = pending.subarray(safeLength);
            }
            return false;
        }

        if (index > 0) {
            events.push({ kind: "data", bytes: pending.subarray(0, index) });
        }
        events.push({ kind: "end" });
        pending = pending.subarray(index + delimiter.length);
        state = "delimiter";
        return true;
    }

    return {
        push(chunk) {
            if (state === "done") {
                return [];
            }

            pending = Buffer.concat([pending, chunk]);
            const events: MultipartEvent[] = [];

            // Chaque étape consomme le début de `pending`, jusqu'à ce qu'il faille attendre la suite.
            while (step(events)) {
                // Rien d'autre à faire : `step` a déjà rangé ses événements.
            }

            return events;
        },

        end() {
            if (state !== "done") {
                throw new MalformedMultipartError("Le corps s'arrête avant le séparateur final.");
            }
        },
    };
}
