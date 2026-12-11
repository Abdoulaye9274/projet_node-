import { describe, expect, it } from "vitest";
import {
    contentTypeForExtension,
    detectFileType,
    FILE_TYPES,
    findFileType,
    SIGNATURE_LENGTH,
} from "../src/files/file-types.ts";

const SAMPLES: Record<string, Buffer> = {
    "image/jpeg": Buffer.from("ffd8ffe000104a464946", "hex"),
    "image/png": Buffer.from("89504e470d0a1a0a0000000d", "hex"),
    "image/gif": Buffer.from("GIF89a\x01\x00\x01\x00", "latin1"),
    "image/webp": Buffer.from("RIFF\x24\x00\x00\x00WEBPVP8 ", "latin1"),
    "application/pdf": Buffer.from("%PDF-1.7\n%", "latin1"),
};

describe("Types de fichiers reconnus à leur signature", () => {
    it("reconnaît chaque type à ses premiers octets", () => {
        for (const [mime, head] of Object.entries(SAMPLES)) {
            expect(detectFileType(head)?.mime).toBe(mime);
        }
    });

    it("reconnaît les deux versions de GIF", () => {
        expect(detectFileType(Buffer.from("GIF87a....", "latin1"))?.mime).toBe("image/gif");
    });

    it("exige « WEBP » après l'en-tête RIFF : un WAV n'est pas une image", () => {
        expect(detectFileType(Buffer.from("RIFF\x24\x00\x00\x00WAVEfmt ", "latin1"))).toBeUndefined();
    });

    it("ne reconnaît ni un contenu inconnu ni un début trop court", () => {
        expect(detectFileType(Buffer.from("MZ\x90\x00 exécutable", "latin1"))).toBeUndefined();
        expect(detectFileType(Buffer.from("89504e", "hex"))).toBeUndefined();
        expect(detectFileType(Buffer.alloc(0))).toBeUndefined();
    });

    it("lit assez d'octets pour la signature la plus longue", () => {
        expect(SIGNATURE_LENGTH).toBe(12);
        expect(FILE_TYPES.every((type) => type.extensions.length > 0)).toBe(true);
    });

    it("retrouve un type par son nom MIME", () => {
        expect(findFileType("image/png")?.extensions).toEqual(["png"]);
        expect(findFileType("text/plain")).toBeUndefined();
    });

    it("donne le Content-Type d'après l'extension, sans tenir compte de la casse", () => {
        expect(contentTypeForExtension("jpg")).toBe("image/jpeg");
        expect(contentTypeForExtension("JPEG")).toBe("image/jpeg");
        expect(contentTypeForExtension("pdf")).toBe("application/pdf");
        expect(contentTypeForExtension("html")).toBe("application/octet-stream");
        expect(contentTypeForExtension("")).toBe("application/octet-stream");
    });
});
