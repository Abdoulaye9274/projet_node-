import {
    parseDatabaseConfig,
    type DatabaseConfig,
} from "./orm/database-config.ts";

export type FrameworkConfig = {
    // Cette structure représente la configuration finale du framework.
    // Le reste du code reçoit des valeurs déjà typées et validées.
    server: {
        host: string;
        port: number;
    };
    database: DatabaseConfig | undefined;
    jwt: {
        secret?: string;
        expiresIn: string;
    };
    passwordHash: {
        saltRounds: number;
    };
    cors: {
        enabled: boolean;
        allowedOrigins: string[];
    };
    uploads: {
        directory: string;
        maxSizeBytes: number;
        allowedTypes: string[];
    };
    securityHeaders: Record<string, string>;
    rateLimit: {
        maxRequests: number;
        windowMs: number;
    };
    compression: {
        enabled: boolean;
        minimumSizeBytes: number;
    };
    http: {
        maxBodyBytes: number;
        // true seulement derrière un proxy (HTTPS) qui ajoute X-Forwarded-For : l'IP du client
        // est alors lue dans cet en-tête plutôt que sur la connexion, qui est celle du proxy.
        trustProxy: boolean;
    };
    // Délai laissé aux requêtes en cours à l'arrêt, avant de couper les connexions restantes.
    shutdown: {
        timeoutMs: number;
    };
    api: {
        defaultVersion: string;
    };
};

const DEFAULT_MAX_BODY_BYTES = 1024 * 1024;

const DEFAULT_SECURITY_HEADERS: Record<string, string> = {
    // Valeurs sûres utilisées uniquement quand SECURITY_HEADERS n'est pas fourni.
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    // L'API ne renvoie aucune page : rien ne doit s'exécuter ni se charger depuis ses
    // réponses, pas même un fichier téléversé (un SVG par exemple) ouvert directement.
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
};

// Avec une valeur par défaut, le résultat est toujours une chaîne : l'appelant n'a pas à
// traiter un undefined qui ne peut pas arriver.
function readString(env: NodeJS.ProcessEnv, name: string): string | undefined;
function readString(env: NodeJS.ProcessEnv, name: string, defaultValue: string): string;
function readString(
    env: NodeJS.ProcessEnv,
    name: string,
    defaultValue?: string
): string | undefined {
    // Chaque variable est transformée en une valeur simple:
    // une chaîne nettoyée, une valeur par défaut, ou une erreur explicite.
    const value = env[name];

    if (value === undefined) {
        return defaultValue;
    }

    const normalized = value.trim();

    if (normalized.length === 0) {
        throw new Error(`${name} ne peut pas être vide`);
    }

    return normalized;
}

function readInteger(
    env: NodeJS.ProcessEnv,
    name: string,
    defaultValue: number,
    minimum: number,
    maximum = Number.MAX_SAFE_INTEGER
): number {
    // Les entiers sont lus sous forme de texte dans process.env,
    // puis vérifiés avant d'être convertis en nombre JavaScript.
    const rawValue = env[name];

    if (rawValue === undefined) {
        return defaultValue;
    }

    const value = rawValue.trim();

    if (!/^\d+$/.test(value)) {
        throw new Error(`${name} doit être un entier dans la plage autorisée`);
    }

    const parsed = Number(value);

    if (
        !Number.isSafeInteger(parsed) ||
        parsed < minimum ||
        parsed > maximum
    ) {
        throw new Error(
            `${name} doit être compris entre ${minimum} et ${maximum}`
        );
    }

    return parsed;
}

function readBoolean(
    env: NodeJS.ProcessEnv,
    name: string,
    defaultValue: boolean
): boolean {
    // Le framework n'accepte volontairement que true ou false,
    // avec une erreur claire pour toute autre valeur.
    const value = env[name];

    if (value === undefined) {
        return defaultValue;
    }

    if (value.toLowerCase() === "true") {
        return true;
    }

    if (value.toLowerCase() === "false") {
        return false;
    }

    throw new Error(`${name} doit valoir "true" ou "false"`);
}

function readOrigins(env: NodeJS.ProcessEnv): string[] {
    // CORS_ORIGINS accepte une liste séparée par des virgules.
    // Chaque origine doit être une URL HTTP ou HTTPS complète.
    const rawValue = env.CORS_ORIGINS;

    if (rawValue === undefined || rawValue.trim().length === 0) {
        return [];
    }

    return rawValue
        .split(",")
        .map((origin) => origin.trim())
        .filter((origin) => origin.length > 0)
        .map((origin) => {
            if (origin === "*") {
                return origin;
            }

            try {
                const parsed = new URL(origin);

                if (
                    (parsed.protocol !== "http:" &&
                        parsed.protocol !== "https:") ||
                    parsed.origin !== origin
                ) {
                    throw new Error();
                }
            } catch {
                throw new Error(
                    `CORS_ORIGINS contient une origine invalide : ${origin}`
                );
            }

            return origin;
        });
}

function readSecurityHeaders(
    env: NodeJS.ProcessEnv
): Record<string, string> {
    // SECURITY_HEADERS permet de fournir un objet JSON contenant
    // les noms et valeurs des en-têtes HTTP personnalisés.
    const rawValue = env.SECURITY_HEADERS;

    if (rawValue === undefined) {
        return { ...DEFAULT_SECURITY_HEADERS };
    }

    let parsed: unknown;

    try {
        parsed = JSON.parse(rawValue);
    } catch {
        throw new Error("SECURITY_HEADERS doit contenir un objet JSON valide");
    }

    if (
        parsed === null ||
        typeof parsed !== "object" ||
        Array.isArray(parsed)
    ) {
        throw new Error("SECURITY_HEADERS doit être un objet de chaînes");
    }

    const headers: Record<string, string> = {};

    for (const [name, value] of Object.entries(parsed)) {
        // Un nom d'en-tête HTTP doit être un "token": seuls les caractères
        // autorisés par HTTP passent; espaces et retours à la ligne sont refusés.
        if (
            !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) ||
            typeof value !== "string" ||
            /[\r\n]/.test(value)
        ) {
            throw new Error(
                `SECURITY_HEADERS contient un en-tête invalide : ${name}`
            );
        }

        headers[name] = value;
    }

    return headers;
}

export function loadConfig(
    env: NodeJS.ProcessEnv = process.env
): FrameworkConfig {
    // Toutes les lectures de process.env passent par ce fichier.
    // Chaque champ est converti puis vérifié avant d'être exposé au reste du projet.
    const corsEnabled = readBoolean(env, "CORS_ENABLED", false);
    const allowedOrigins = readOrigins(env);

    if (corsEnabled && allowedOrigins.length === 0) {
        throw new Error(
            "CORS_ORIGINS doit contenir au moins une origine lorsque CORS_ENABLED=true"
        );
    }

    const jwtSecret = readString(env, "JWT_SECRET");
    const jwtExpiresIn = readString(env, "JWT_EXPIRES_IN", "1h");

    if (!/^[1-9]\d*(s|m|h|d)$/.test(jwtExpiresIn)) {
        throw new Error("JWT_EXPIRES_IN doit être une durée comme 15m ou 1h");
    }

    const uploadTypesValue = readString(
        env,
        "UPLOAD_ALLOWED_TYPES",
        "image/jpeg,image/png"
    );
    const allowedUploadTypes = uploadTypesValue
        .split(",")
        .map((type) => type.trim());

    if (
        allowedUploadTypes.some(
            (type) => !/^[A-Za-z0-9.+-]+\/[A-Za-z0-9.+-]+$/.test(type)
        )
    ) {
        throw new Error(
            "UPLOAD_ALLOWED_TYPES doit contenir des types MIME valides"
        );
    }

    const defaultVersion = readString(env, "API_DEFAULT_VERSION", "v1");
    // Le parseur de base reste l'unique endroit qui valide ses paramètres.
    const database =
        env.DATABASE_URL === undefined ? undefined : parseDatabaseConfig(env);
    // Sans limite, un client pourrait envoyer un corps JSON de plusieurs gigaoctets que le
    // serveur garderait en mémoire : 1 Mio par défaut, largement assez pour une API JSON.
    const maxHttpBodyBytes = readInteger(
        env,
        "HTTP_MAX_BODY_SIZE_BYTES",
        DEFAULT_MAX_BODY_BYTES,
        1
    );

    if (!/^v[1-9]\d*$/.test(defaultVersion)) {
        throw new Error("API_DEFAULT_VERSION doit être au format v1, v2, etc.");
    }

    return {
        server: {
            host: readString(env, "SERVER_HOST", "127.0.0.1"),
            port: readInteger(env, "SERVER_PORT", 3000, 0, 65535),
        },
        database,
        jwt: {
            ...(jwtSecret === undefined ? {} : { secret: jwtSecret }),
            expiresIn: jwtExpiresIn,
        },
        passwordHash: {
            saltRounds: readInteger(env, "BCRYPT_SALT_ROUNDS", 10, 4, 31),
        },
        cors: {
            enabled: corsEnabled,
            allowedOrigins,
        },
        uploads: {
            directory: readString(env, "UPLOAD_DIRECTORY", "uploads"),
            maxSizeBytes: readInteger(
                env,
                "UPLOAD_MAX_SIZE_BYTES",
                10 * 1024 * 1024,
                1
            ),
            allowedTypes: allowedUploadTypes,
        },
        securityHeaders: readSecurityHeaders(env),
        rateLimit: {
            maxRequests: readInteger(env, "RATE_LIMIT_MAX_REQUESTS", 100, 1),
            windowMs: readInteger(
                env,
                "RATE_LIMIT_WINDOW_MS",
                60_000,
                1,
                2_147_483_647
            ),
        },
        compression: {
            enabled: readBoolean(env, "COMPRESSION_ENABLED", true),
            minimumSizeBytes: readInteger(
                env,
                "COMPRESSION_MIN_SIZE_BYTES",
                1024,
                0
            ),
        },
        http: {
            maxBodyBytes: maxHttpBodyBytes,
            trustProxy: readBoolean(env, "TRUST_PROXY", false),
        },
        shutdown: {
            timeoutMs: readInteger(
                env,
                "SHUTDOWN_TIMEOUT_MS",
                // Sous les 10 secondes que Docker laisse avant SIGKILL : la base a le temps de se fermer.
                5_000,
                0,
                2_147_483_647
            ),
        },
        api: {
            defaultVersion,
        },
    };
}
