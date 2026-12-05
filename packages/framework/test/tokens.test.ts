import { randomBytes } from "node:crypto";
import jwt from "jsonwebtoken";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTokenService, loadConfig } from "../src/index.ts";

// Secret tiré au hasard à chaque exécution : aucun secret n'est écrit en dur, même dans les tests.
const SECRET = randomBytes(32).toString("hex");
const NOW = new Date("2026-01-01T00:00:00Z");
const NOW_SECONDS = NOW.getTime() / 1000;

function encodePart(value: unknown): string {
    return Buffer.from(JSON.stringify(value)).toString("base64url");
}

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

describe("Création du service de jetons", () => {
    it("se crée à partir du bloc jwt de loadConfig", () => {
        vi.useFakeTimers({ now: NOW });
        const config = loadConfig({ JWT_SECRET: SECRET, JWT_EXPIRES_IN: "2h" });
        const tokens = createTokenService(config.jwt);

        const token = tokens.sign({ userId: "42", role: "admin" });

        expect(jwt.verify(token, SECRET)).toEqual({
            sub: "42",
            role: "admin",
            iat: NOW_SECONDS,
            exp: NOW_SECONDS + 7_200,
        });
    });

    it("refuse de se créer sans secret, en nommant JWT_SECRET", () => {
        // loadConfig accepte l'absence de secret : seule l'application qui utilise les jetons l'exige.
        const config = loadConfig({});

        expect(() => createTokenService(config.jwt)).toThrow("secret (JWT_SECRET) est obligatoire");
    });

    it("refuse un secret de moins de 32 octets", () => {
        expect(() =>
            createTokenService({ secret: "a".repeat(31), expiresIn: "1h" }),
        ).toThrow("secret (JWT_SECRET) doit contenir au moins 32 octets");
        expect(() =>
            createTokenService({ secret: "a".repeat(32), expiresIn: "1h" }),
        ).not.toThrow();
    });

    it.each(["", "15", "0m", "1w", "1.5h", "9999999999999999999d"])(
        "refuse la durée « %s » en nommant JWT_EXPIRES_IN",
        (expiresIn) => {
            expect(() => createTokenService({ secret: SECRET, expiresIn })).toThrow(
                "expiresIn (JWT_EXPIRES_IN)",
            );
        },
    );

    it.each([
        ["30s", 30],
        ["15m", 900],
        ["1h", 3_600],
        ["7d", 604_800],
    ])("convertit la durée %s en %i secondes", (expiresIn, seconds) => {
        vi.useFakeTimers({ now: NOW });
        const tokens = createTokenService({ secret: SECRET, expiresIn });

        const token = tokens.sign({ userId: "1", role: "user" });

        expect(jwt.verify(token, SECRET)).toMatchObject({ exp: NOW_SECONDS + seconds });
    });
});

describe("Signature", () => {
    const tokens = createTokenService({ secret: SECRET, expiresIn: "15m" });

    it("met l'identifiant dans sub et signe en HS256", () => {
        const token = tokens.sign({ userId: "7", role: "user" });

        expect(jwt.decode(token, { complete: true })).toMatchObject({
            header: { alg: "HS256", typ: "JWT" },
            payload: { sub: "7", role: "user" },
        });
    });

    it("refuse un identifiant ou un rôle vide", () => {
        expect(() => tokens.sign({ userId: "", role: "user" })).toThrow("userId");
        expect(() => tokens.sign({ userId: "1", role: "" })).toThrow("role");
    });
});

describe("Vérification", () => {
    const tokens = createTokenService({ secret: SECRET, expiresIn: "15m" });

    it("renvoie l'identifiant et le rôle d'un jeton valide", () => {
        const token = tokens.sign({ userId: "7", role: "user" });

        expect(tokens.verify(token)).toEqual({ userId: "7", role: "user" });
    });

    it("accepte le jeton jusqu'à son expiration, puis le refuse", () => {
        vi.useFakeTimers({ now: NOW });
        const token = tokens.sign({ userId: "7", role: "user" });

        vi.setSystemTime(NOW.getTime() + 15 * 60_000 - 1_000);
        expect(tokens.verify(token)).toEqual({ userId: "7", role: "user" });

        vi.setSystemTime(NOW.getTime() + 15 * 60_000);
        expect(tokens.verify(token)).toBeUndefined();
    });

    it("refuse un jeton signé avec un autre secret", () => {
        const other = createTokenService({ secret: randomBytes(32).toString("hex"), expiresIn: "15m" });

        expect(tokens.verify(other.sign({ userId: "7", role: "user" }))).toBeUndefined();
    });

    it("refuse un jeton dont le contenu a été modifié après signature", () => {
        // On garde l'en-tête et la signature d'un vrai jeton, mais on se donne le rôle admin.
        const [header, , signature] = tokens.sign({ userId: "7", role: "user" }).split(".");
        const forged = encodePart({
            sub: "7",
            role: "admin",
            exp: Math.floor(Date.now() / 1000) + 60,
        });

        expect(tokens.verify(`${header}.${forged}.${signature}`)).toBeUndefined();
    });

    it("refuse un jeton sans signature (algorithme « none »)", () => {
        const unsigned = `${encodePart({ alg: "none", typ: "JWT" })}.${encodePart({
            sub: "7",
            role: "admin",
            exp: Math.floor(Date.now() / 1000) + 60,
        })}.`;

        expect(tokens.verify(unsigned)).toBeUndefined();
    });

    it("refuse un autre algorithme que HS256, même signé avec le bon secret", () => {
        const token = jwt.sign({ role: "user" }, SECRET, {
            algorithm: "HS512",
            subject: "7",
            expiresIn: 60,
        });

        expect(tokens.verify(token)).toBeUndefined();
    });

    it.each(["", "pas-un-jeton", "a.b.c"])("refuse un jeton mal formé (« %s »)", (token) => {
        expect(tokens.verify(token)).toBeUndefined();
    });

    it.each([
        ["sans sub", () => jwt.sign({ role: "user" }, SECRET, { expiresIn: 60 })],
        ["avec un sub vide", () => jwt.sign({ role: "user", sub: "" }, SECRET, { expiresIn: 60 })],
        ["sans rôle", () => jwt.sign({}, SECRET, { subject: "7", expiresIn: 60 })],
        ["avec un rôle vide", () => jwt.sign({ role: "" }, SECRET, { subject: "7", expiresIn: 60 })],
        ["avec un rôle qui n'est pas une chaîne", () => jwt.sign({ role: 1 }, SECRET, { subject: "7", expiresIn: 60 })],
        ["sans expiration", () => jwt.sign({ role: "user" }, SECRET, { subject: "7" })],
        ["dont le contenu est une chaîne", () => jwt.sign("texte", SECRET)],
    ])("refuse un jeton bien signé mais %s", (_description, createToken) => {
        expect(tokens.verify(createToken())).toBeUndefined();
    });

    it("laisse remonter une erreur qui ne vient pas du jeton", () => {
        vi.spyOn(jwt, "verify").mockImplementation(() => {
            throw new TypeError("panne imprévue");
        });

        expect(() => tokens.verify("jeton")).toThrow("panne imprévue");
    });
});
