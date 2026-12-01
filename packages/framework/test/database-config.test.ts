import { describe, it, expect } from "vitest";
import { parseDatabaseConfig } from "../src/orm/database-config.ts";
import { DatabaseConfigError } from "../src/orm/errors.ts";

const VALID_URL = "postgres://carnet:secret-password@localhost:5432/carnet_voyage";

// Renvoie l'erreur levée par `parseDatabaseConfig`, pour pouvoir inspecter ses champs.
function configErrorFor(env: Record<string, string | undefined>): DatabaseConfigError {
    try {
        parseDatabaseConfig(env);
    } catch (error) {
        if (error instanceof DatabaseConfigError) {
            return error;
        }
        throw error;
    }
    throw new Error("parseDatabaseConfig aurait dû lever une DatabaseConfigError");
}

describe("Configuration de la base", () => {
    it("lit toutes les variables lorsqu'elles sont fournies", () => {
        const config = parseDatabaseConfig({
            DATABASE_URL: VALID_URL,
            DATABASE_POOL_MAX: "20",
            DATABASE_CONNECTION_TIMEOUT_MS: "1500",
        });

        expect(config).toEqual({
            connectionString: VALID_URL,
            poolMax: 20,
            connectionTimeoutMs: 1500,
        });
    });

    it("applique les valeurs par défaut des variables facultatives absentes", () => {
        const config = parseDatabaseConfig({ DATABASE_URL: VALID_URL });

        expect(config.poolMax).toBe(10);
        expect(config.connectionTimeoutMs).toBe(5000);
    });

    it("traite une variable facultative vide comme absente", () => {
        const config = parseDatabaseConfig({
            DATABASE_URL: VALID_URL,
            DATABASE_POOL_MAX: "",
            DATABASE_CONNECTION_TIMEOUT_MS: "  ",
        });

        expect(config.poolMax).toBe(10);
        expect(config.connectionTimeoutMs).toBe(5000);
    });

    it("accepte le préfixe postgresql://", () => {
        const url = "postgresql://carnet:secret@db:5432/carnet_voyage";

        expect(parseDatabaseConfig({ DATABASE_URL: url }).connectionString).toBe(url);
    });

    it.each([
        ["absente", undefined],
        ["vide", ""],
        ["composée d'espaces", "   "],
    ])("refuse une DATABASE_URL %s", (_label, value) => {
        const error = configErrorFor({ DATABASE_URL: value });

        expect(error.variable).toBe("DATABASE_URL");
        expect(error.message).toBe("Configuration de la base invalide : DATABASE_URL est obligatoire.");
    });

    it.each([
        ["qui n'est pas une URL", "pas-une-url", "n'est pas une URL valide"],
        ["d'un autre protocole", "mysql://carnet:secret@localhost:3306/carnet", "doit commencer par postgres:// ou postgresql://"],
        ["sans hôte", "postgres:///carnet_voyage", "doit indiquer l'hôte de la base"],
        ["sans nom de base", "postgres://carnet:secret@localhost:5432", "doit indiquer le nom de la base"],
        ["avec un nom de base vide", "postgres://carnet:secret@localhost:5432/", "doit indiquer le nom de la base"],
    ])("refuse une DATABASE_URL %s", (_label, value, reason) => {
        const error = configErrorFor({ DATABASE_URL: value });

        expect(error.variable).toBe("DATABASE_URL");
        expect(error.message).toContain(reason);
    });

    it("ne révèle jamais le mot de passe dans le message d'erreur", () => {
        const error = configErrorFor({ DATABASE_URL: "mysql://carnet:secret-password@localhost/carnet" });

        expect(error.message).not.toContain("secret-password");
    });

    it.each(["DATABASE_POOL_MAX", "DATABASE_CONNECTION_TIMEOUT_MS"])(
        "refuse une valeur non entière ou non positive pour %s",
        (variable) => {
            for (const value of ["abc", "0", "-3", "2.5"]) {
                const error = configErrorFor({ DATABASE_URL: VALID_URL, [variable]: value });

                expect(error.variable).toBe(variable);
                expect(error.message).toBe(
                    `Configuration de la base invalide : ${variable} doit être un entier strictement positif.`,
                );
            }
        },
    );

    it("nomme la classe d'erreur pour la reconnaître dans les journaux", () => {
        expect(configErrorFor({}).name).toBe("DatabaseConfigError");
    });
});
