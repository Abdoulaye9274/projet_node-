import { describe, expect, it } from "vitest";
import { HttpError } from "../src/http-error.ts";
import { serializeResponseBody } from "../src/http-response.ts";

describe("Réponses HTTP", () => {
    it("construit une HttpError sans détails, absents aussi de la réponse", () => {
        const error = new HttpError(409, "CONFLICT", "Already exists");

        expect(error.details).toBeUndefined();
        expect(error.toResponse()).toEqual({
            status: 409,
            body: { error: { code: "CONFLICT", message: "Already exists" } },
        });
    });

    it("refuse un corps que JSON.stringify ne sait pas représenter", () => {
        expect(() => serializeResponseBody(undefined, undefined)).toThrow(TypeError);
        expect(() => serializeResponseBody(() => 1, "application/json")).toThrow(TypeError);
    });

    it("envoie tel quel un corps texte ou binaire avec un Content-Type explicite", () => {
        const bytes = new Uint8Array([1, 2, 3]);

        expect(serializeResponseBody("bonjour", "text/plain")).toBe("bonjour");
        expect(serializeResponseBody(bytes, "application/octet-stream")).toBe(bytes);
    });

    it("refuse un objet avec un Content-Type qui n'est pas JSON", () => {
        expect(() => serializeResponseBody({ a: 1 }, "text/plain")).toThrow(
            "Un corps non JSON doit être une chaîne ou un tableau d'octets"
        );
    });
});
