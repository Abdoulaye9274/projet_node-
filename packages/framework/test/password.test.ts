import bcrypt from "bcryptjs";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
    createPasswordHasher,
    loadConfig,
    PasswordTooLongError,
} from "../src/index.ts";

// Coût minimal : les tests restent rapides, et le code suivi est le même qu'avec un coût élevé.
const SALT_ROUNDS = 4;

afterEach(() => {
    vi.restoreAllMocks();
});

describe("Création du hacheur de mots de passe", () => {
    it("se crée à partir du bloc passwordHash de loadConfig", async () => {
        const config = loadConfig({ BCRYPT_SALT_ROUNDS: String(SALT_ROUNDS) });
        const hasher = createPasswordHasher(config.passwordHash);

        const hash = await hasher.hash("mot de passe");

        expect(bcrypt.getRounds(hash)).toBe(SALT_ROUNDS);
    });

    it.each([3, 32, 10.5, Number.NaN])(
        "refuse un coût invalide (%s) en nommant le paramètre",
        (saltRounds) => {
            expect(() => createPasswordHasher({ saltRounds })).toThrow(
                "saltRounds (BCRYPT_SALT_ROUNDS)",
            );
        },
    );
});

describe("Hachage", () => {
    it("ne conserve jamais le mot de passe en clair", async () => {
        const hasher = createPasswordHasher({ saltRounds: SALT_ROUNDS });

        const hash = await hasher.hash("mot-de-passe-secret");

        expect(hash).not.toContain("mot-de-passe-secret");
        expect(bcrypt.getRounds(hash)).toBe(SALT_ROUNDS);
    });

    it("tire un sel différent pour chaque hachage du même mot de passe", async () => {
        const hasher = createPasswordHasher({ saltRounds: SALT_ROUNDS });

        const first = await hasher.hash("même mot de passe");
        const second = await hasher.hash("même mot de passe");

        expect(bcrypt.getSalt(first)).not.toBe(bcrypt.getSalt(second));
        expect(first).not.toBe(second);
    });

    it("accepte 72 octets mais refuse au-delà, au lieu de tronquer en silence", async () => {
        const hasher = createPasswordHasher({ saltRounds: SALT_ROUNDS });

        await expect(hasher.hash("a".repeat(72))).resolves.toEqual(expect.any(String));
        // 37 « é » font 74 octets en UTF-8, pour seulement 37 caractères.
        await expect(hasher.hash("é".repeat(37))).rejects.toBeInstanceOf(PasswordTooLongError);
    });
});

describe("Vérification", () => {
    it("reconnaît le bon mot de passe et refuse un mauvais", async () => {
        const hasher = createPasswordHasher({ saltRounds: SALT_ROUNDS });
        const hash = await hasher.hash("correct");

        await expect(hasher.verify("correct", hash)).resolves.toBe(true);
        await expect(hasher.verify("incorrect", hash)).resolves.toBe(false);
    });

    it("vérifie une empreinte faite avec un autre coût, qui est lu dans l'empreinte", async () => {
        const oldHash = await createPasswordHasher({ saltRounds: 5 }).hash("correct");
        const hasher = createPasswordHasher({ saltRounds: SALT_ROUNDS });

        await expect(hasher.verify("correct", oldHash)).resolves.toBe(true);
    });

    it("compare quand même, au coût configuré, quand le compte n'existe pas", async () => {
        const hasher = createPasswordHasher({ saltRounds: SALT_ROUNDS });
        const compare = vi.spyOn(bcrypt, "compare");

        await expect(hasher.verify("correct", undefined)).resolves.toBe(false);

        expect(compare).toHaveBeenCalledOnce();
        const dummyHash = compare.mock.calls[0]?.[1];
        expect(dummyHash).toEqual(expect.any(String));
        expect(bcrypt.getRounds(String(dummyHash))).toBe(SALT_ROUNDS);
    });

    it("calcule l'empreinte factice dès la création, une seule fois", async () => {
        const hash = vi.spyOn(bcrypt, "hash");
        const hasher = createPasswordHasher({ saltRounds: SALT_ROUNDS });

        // Lancée avant toute connexion : le premier compte inexistant ne paie pas ce hachage
        // en plus de la comparaison, et ne se distingue donc pas d'un mauvais mot de passe.
        expect(hash).toHaveBeenCalledOnce();

        await hasher.verify("premier essai", undefined);
        await hasher.verify("second essai", undefined);

        expect(hash).toHaveBeenCalledOnce();
    });

    it("refuse un mot de passe de plus de 72 octets sans comparer, que le compte existe ou non", async () => {
        const hasher = createPasswordHasher({ saltRounds: SALT_ROUNDS });
        const stored = await hasher.hash("a".repeat(72));
        const compare = vi.spyOn(bcrypt, "compare");

        // bcrypt seul tronquerait à 72 octets et accepterait ce mot de passe.
        await expect(hasher.verify(`${"a".repeat(72)}suite`, stored)).resolves.toBe(false);
        await expect(hasher.verify("a".repeat(73), undefined)).resolves.toBe(false);
        expect(compare).not.toHaveBeenCalled();
    });
});
