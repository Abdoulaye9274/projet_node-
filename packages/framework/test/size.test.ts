import { describe, expect, expectTypeOf, it } from "vitest";
import { formatSize, parseSize, type Size } from "../src/files/size.ts";

describe("Tailles avec unité", () => {
    it("lit un nombre d'octets, en nombre ou en texte", () => {
        expect(parseSize(2048)).toBe(2048);
        expect(parseSize("2048")).toBe(2048);
        expect(parseSize("500o")).toBe(500);
        expect(parseSize("500 o")).toBe(500);
    });

    it("lit K, M et G, avec ou sans « o », sans tenir compte de la casse", () => {
        expect(parseSize("2K")).toBe(2 * 1024);
        expect(parseSize("2Ko")).toBe(2 * 1024);
        expect(parseSize("2M")).toBe(2 * 1024 * 1024);
        expect(parseSize("2Mo")).toBe(2 * 1024 * 1024);
        expect(parseSize("2 Mo")).toBe(2 * 1024 * 1024);
        expect(parseSize("2mo")).toBe(2 * 1024 * 1024);
        expect(parseSize("1G")).toBe(1024 ** 3);
        expect(parseSize("1go")).toBe(1024 ** 3);
    });

    it("accepte une décimale et arrondit à l'octet inférieur", () => {
        expect(parseSize("1.5K")).toBe(1536);
        expect(parseSize("0.5M")).toBe(512 * 1024);
        expect(parseSize("0.3K")).toBe(307);
    });

    it("refuse une taille mal écrite", () => {
        for (const size of [1.5, Number.NaN, "", "o", "M", "1e3", "0x10", "-2K", "1,5M", "2 K o"] as const) {
            expect(parseSize(size as Size)).toBeUndefined();
        }
    });

    it("refuse une taille trop grande pour être exacte", () => {
        expect(parseSize("99999999G")).toBeUndefined();
    });

    it("refuse dès la compilation une unité inconnue", () => {
        expectTypeOf<"2M">().toExtend<Size>();
        expectTypeOf<"2 Mo">().toExtend<Size>();
        expectTypeOf<"1.5go">().toExtend<Size>();
        expectTypeOf<512>().toExtend<Size>();
        expectTypeOf<"2Mb">().not.toExtend<Size>();
        expectTypeOf<"2T">().not.toExtend<Size>();
        expectTypeOf<"deux Mo">().not.toExtend<Size>();
    });

    it("écrit une taille dans l'unité la plus grande qui tombe juste", () => {
        expect(formatSize(1)).toBe("1 octet");
        expect(formatSize(100)).toBe("100 octets");
        expect(formatSize(1024)).toBe("1 Ko");
        expect(formatSize(1536 * 1024)).toBe("1536 Ko");
        expect(formatSize(2 * 1024 * 1024)).toBe("2 Mo");
        expect(formatSize(10 * 1024 ** 3)).toBe("10 Go");
    });
});
