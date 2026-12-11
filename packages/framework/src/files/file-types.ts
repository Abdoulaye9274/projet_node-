/**
 * Types de fichiers que le framework sait reconnaître à leur contenu (§2.8 du sujet).
 *
 * Le type MIME et le nom envoyés par le client sont déclaratifs : n'importe qui peut appeler
 * « photo.png » un exécutable. Le type d'un fichier téléversé est donc déduit de ses premiers octets,
 * sa signature, et l'extension du nom d'origine doit ensuite correspondre à ce type.
 */

export type FileType = {
    /** Type MIME, tel qu'il s'écrit dans `UPLOAD_ALLOWED_TYPES` et dans l'en-tête Content-Type. */
    readonly mime: string;
    /** Extensions acceptées dans le nom d'origine, en minuscules. La première sert au nom généré. */
    readonly extensions: readonly [string, ...string[]];
    /** Vrai si les premiers octets du fichier sont la signature de ce type. */
    readonly matches: (head: Buffer) => boolean;
};

function hasBytes(head: Buffer, expected: Buffer, offset = 0): boolean {
    return head.subarray(offset, offset + expected.length).equals(expected);
}

const JPEG = Buffer.from("ffd8ff", "hex");
const PNG = Buffer.from("89504e470d0a1a0a", "hex");
const GIF87 = Buffer.from("GIF87a", "latin1");
const GIF89 = Buffer.from("GIF89a", "latin1");
const RIFF = Buffer.from("RIFF", "latin1");
const WEBP = Buffer.from("WEBP", "latin1");
const PDF = Buffer.from("%PDF-", "latin1");

export const FILE_TYPES: readonly FileType[] = [
    { mime: "image/jpeg", extensions: ["jpg", "jpeg"], matches: (head) => hasBytes(head, JPEG) },
    { mime: "image/png", extensions: ["png"], matches: (head) => hasBytes(head, PNG) },
    {
        mime: "image/gif",
        extensions: ["gif"],
        matches: (head) => hasBytes(head, GIF87) || hasBytes(head, GIF89),
    },
    {
        // « RIFF », puis la taille du fichier sur 4 octets, puis « WEBP ».
        mime: "image/webp",
        extensions: ["webp"],
        matches: (head) => hasBytes(head, RIFF) && hasBytes(head, WEBP, 8),
    },
    { mime: "application/pdf", extensions: ["pdf"], matches: (head) => hasBytes(head, PDF) },
];

/** Nombre d'octets à lire pour reconnaître n'importe quel type de la liste (WebP : 12). */
export const SIGNATURE_LENGTH = 12;

/** Le type reconnu d'après les premiers octets, ou `undefined` si aucun ne correspond. */
export function detectFileType(head: Buffer): FileType | undefined {
    return FILE_TYPES.find((type) => type.matches(head));
}

export function findFileType(mime: string): FileType | undefined {
    return FILE_TYPES.find((type) => type.mime === mime);
}

/** Le type MIME à annoncer pour un fichier servi, d'après l'extension de son nom sur le disque. */
export function contentTypeForExtension(extension: string): string {
    const type = FILE_TYPES.find((candidate) => candidate.extensions.includes(extension.toLowerCase()));
    return type?.mime ?? "application/octet-stream";
}
