import { DatabaseConfigError } from "./errors.ts";

export type DatabaseConfig = {
    readonly connectionString: string;
    readonly poolMax: number;
    readonly connectionTimeoutMs: number;
};

/**
 * Les variables d'environnement, telles que `process.env` les fournit.
 * La fonction les reçoit en paramètre au lieu de lire `process.env` elle-même :
 * le module de configuration reste le seul endroit qui lit l'environnement.
 */
export type DatabaseEnv = Readonly<Record<string, string | undefined>>;

const DEFAULT_POOL_MAX = 10;
const DEFAULT_CONNECTION_TIMEOUT_MS = 5000;

/**
 * Lit et valide la configuration de la base. Lève une `DatabaseConfigError`
 * qui nomme la variable fautive si une valeur est absente ou incohérente.
 */
export function parseDatabaseConfig(env: DatabaseEnv): DatabaseConfig {
    return {
        connectionString: readConnectionString(env, "DATABASE_URL"),
        poolMax: readPositiveInteger(env, "DATABASE_POOL_MAX", DEFAULT_POOL_MAX),
        connectionTimeoutMs: readPositiveInteger(
            env,
            "DATABASE_CONNECTION_TIMEOUT_MS",
            DEFAULT_CONNECTION_TIMEOUT_MS,
        ),
    };
}

// Pas de valeur par défaut : la chaîne de connexion contient un secret (le mot de passe).
function readConnectionString(env: DatabaseEnv, name: string): string {
    const value = env[name];

    if (value === undefined || value.trim() === "") {
        throw new DatabaseConfigError(name, "est obligatoire");
    }

    const url = URL.parse(value);

    if (url === null) {
        throw new DatabaseConfigError(name, "n'est pas une URL valide");
    }
    if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") {
        throw new DatabaseConfigError(name, "doit commencer par postgres:// ou postgresql://");
    }
    if (url.hostname === "") {
        throw new DatabaseConfigError(name, "doit indiquer l'hôte de la base");
    }
    // Sans nom de base, pg se connecterait silencieusement à une base portant le nom de l'utilisateur.
    if (url.pathname.length <= 1) {
        throw new DatabaseConfigError(name, "doit indiquer le nom de la base");
    }

    return value;
}

// Une variable vide (`DATABASE_POOL_MAX=`) est traitée comme absente.
function readPositiveInteger(env: DatabaseEnv, name: string, defaultValue: number): number {
    const value = env[name];

    if (value === undefined || value.trim() === "") {
        return defaultValue;
    }

    const parsed = Number(value);

    if (!Number.isInteger(parsed) || parsed <= 0) {
        throw new DatabaseConfigError(name, "doit être un entier strictement positif");
    }

    return parsed;
}
