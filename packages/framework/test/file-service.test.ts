import { describe, expect, it } from "vitest";
import { createFileService, loadConfig } from "../src/index.ts";

describe("createFileService", () => {
    const options = {
        directory: "uploads",
        maxSizeBytes: 1024,
        allowedTypes: ["image/png", "image/jpeg"],
    };

    it("accepte le bloc uploads de la configuration tel quel", () => {
        const service = createFileService(loadConfig({}).uploads);

        expect(Object.keys(service).sort()).toEqual(["remove", "serve", "upload"]);
    });

    it("refuse un répertoire vide, en nommant l'option et la variable", () => {
        expect(() => createFileService({ ...options, directory: " " })).toThrow(
            "directory (UPLOAD_DIRECTORY) ne peut pas être vide"
        );
    });

    it("refuse une taille maximale qui n'est pas un entier positif", () => {
        for (const maxSizeBytes of [0, -1, 1.5, Number.NaN]) {
            expect(() => createFileService({ ...options, maxSizeBytes })).toThrow(
                "maxSizeBytes (UPLOAD_MAX_SIZE_BYTES) doit être un entier supérieur ou égal à 1"
            );
        }
    });

    it("refuse une liste de types vide", () => {
        expect(() => createFileService({ ...options, allowedTypes: [] })).toThrow(
            "allowedTypes (UPLOAD_ALLOWED_TYPES) doit contenir au moins un type"
        );
    });

    it("refuse un type que le framework ne sait pas reconnaître à son contenu", () => {
        expect(() => createFileService({ ...options, allowedTypes: ["image/png", "image/svg+xml"] })).toThrow(
            "allowedTypes (UPLOAD_ALLOWED_TYPES) contient un type que le framework ne sait pas reconnaître : image/svg+xml (types reconnus : image/jpeg, image/png, image/gif, image/webp, application/pdf)"
        );
    });
});
