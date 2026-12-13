import { describe, expect, it } from "vitest";
import { resolveClientIp } from "../src/client-ip.ts";

describe("resolveClientIp", () => {
    it("garde l'adresse de la connexion sans TRUST_PROXY, même avec X-Forwarded-For", () => {
        expect(resolveClientIp("192.0.2.10", "203.0.113.7", false)).toBe("192.0.2.10");
    });

    it("garde l'adresse de la connexion quand le proxy n'envoie pas X-Forwarded-For", () => {
        expect(resolveClientIp("192.0.2.10", undefined, true)).toBe("192.0.2.10");
    });

    it("prend la dernière adresse, celle ajoutée par le proxy", () => {
        // 10.0.0.1 a été envoyé par le client lui-même : il n'est pas pris en compte.
        expect(resolveClientIp("192.0.2.10", "10.0.0.1, 203.0.113.7", true)).toBe("203.0.113.7");
        expect(resolveClientIp("192.0.2.10", "2001:db8::1", true)).toBe("2001:db8::1");
    });

    it("lit plusieurs en-têtes X-Forwarded-For dans leur ordre de réception", () => {
        expect(resolveClientIp("192.0.2.10", ["10.0.0.1", "203.0.113.7"], true)).toBe("203.0.113.7");
    });

    it("revient à l'adresse de la connexion si la dernière valeur n'est pas une IP", () => {
        expect(resolveClientIp("192.0.2.10", "203.0.113.7, pas-une-ip", true)).toBe("192.0.2.10");
        expect(resolveClientIp("192.0.2.10", "", true)).toBe("192.0.2.10");
        expect(resolveClientIp(undefined, [], true)).toBeUndefined();
    });
});
