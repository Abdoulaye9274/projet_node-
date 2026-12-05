import jwt from "jsonwebtoken";

/**
 * Options des jetons. Même forme que le bloc `jwt` de la configuration,
 * que l'application passe tel quel : `createTokenService(config.jwt)`.
 * Le secret reste facultatif dans la configuration : une application qui n'utilise pas
 * l'authentification par jeton n'a pas à le fournir. Il n'est exigé qu'ici.
 */
export type TokenOptions = {
    readonly secret?: string;
    readonly expiresIn: string;
};

/** Ce que le jeton certifie : qui est l'utilisateur, et quel est son rôle. */
export type TokenClaims = {
    readonly userId: string;
    readonly role: string;
};

export type TokenService = {
    /** Signe un jeton qui contient l'utilisateur et son rôle, et qui expire après la durée configurée. */
    sign(claims: TokenClaims): string;
    /**
     * Vérifie la signature puis l'expiration, et relit le contenu.
     * Renvoie `undefined` si le jeton est mal formé, mal signé, expiré ou incomplet.
     */
    verify(token: string): TokenClaims | undefined;
};

// HS256 : signature HMAC-SHA256 avec le secret. C'est le seul algorithme accepté à la vérification,
// sinon un jeton pourrait imposer le sien, y compris « none » (aucune signature).
const ALGORITHM = "HS256";

// La RFC 7518 (§ 3.2) exige pour HS256 une clé d'au moins 256 bits, soit 32 octets.
const MIN_SECRET_BYTES = 32;

export function createTokenService(options: TokenOptions): TokenService {
    const { secret } = options;

    if (secret === undefined) {
        throw new Error(
            "secret (JWT_SECRET) est obligatoire pour utiliser l'authentification par jeton",
        );
    }
    if (Buffer.byteLength(secret, "utf8") < MIN_SECRET_BYTES) {
        throw new Error(
            `secret (JWT_SECRET) doit contenir au moins ${MIN_SECRET_BYTES} octets`,
        );
    }

    const expiresInSeconds = durationInSeconds(options.expiresIn);

    if (expiresInSeconds === undefined) {
        throw new Error("expiresIn (JWT_EXPIRES_IN) doit être une durée comme 15m ou 1h");
    }

    return {
        sign(claims) {
            // Un jeton à l'identifiant ou au rôle vide serait refusé par `verify` : on le signale tout de suite.
            if (claims.userId === "") {
                throw new Error("userId ne peut pas être vide");
            }
            if (claims.role === "") {
                throw new Error("role ne peut pas être vide");
            }

            // `sub` (subject) est le champ standard de l'identifiant. La bibliothèque ajoute
            // `iat` (date d'émission) et `exp` (date d'expiration), en secondes.
            return jwt.sign({ role: claims.role }, secret, {
                algorithm: ALGORITHM,
                subject: claims.userId,
                expiresIn: expiresInSeconds,
            });
        },

        verify(token) {
            let payload: unknown;

            try {
                // `verify` contrôle la signature, puis `exp`. Décoder sans vérifier (`jwt.decode`)
                // ne prouverait rien : n'importe qui peut écrire un jeton.
                payload = jwt.verify(token, secret, { algorithms: [ALGORITHM] });
            } catch (error) {
                // Jeton mal formé, mal signé ou expiré : ces erreurs héritent toutes de JsonWebTokenError.
                // Toute autre erreur est imprévue et remonte, au lieu d'être confondue avec un jeton invalide.
                if (error instanceof jwt.JsonWebTokenError) {
                    return undefined;
                }
                throw error;
            }

            return readClaims(payload);
        },
    };
}

// Même format que celui validé par loadConfig : un entier suivi d'une unité (30s, 15m, 1h, 7d).
function durationInSeconds(value: string): number | undefined {
    if (!/^[1-9]\d*[smhd]$/.test(value)) {
        return undefined;
    }

    const amount = Number(value.slice(0, -1));
    let seconds: number;

    switch (value.slice(-1)) {
        case "s":
            seconds = amount;
            break;
        case "m":
            seconds = amount * 60;
            break;
        case "h":
            seconds = amount * 3_600;
            break;
        default:
            // "d", seule unité restante après le test du format.
            seconds = amount * 86_400;
    }

    return Number.isSafeInteger(seconds) ? seconds : undefined;
}

// Le contenu du jeton vient de l'extérieur : il est traité comme inconnu et vérifié champ par champ.
function readClaims(payload: unknown): TokenClaims | undefined {
    if (typeof payload !== "object" || payload === null) {
        return undefined;
    }

    const userId = "sub" in payload ? payload.sub : undefined;
    const role = "role" in payload ? payload.role : undefined;
    const expiresAt = "exp" in payload ? payload.exp : undefined;

    // Sans `exp`, un jeton signé avec le même secret resterait valable pour toujours.
    if (
        typeof userId !== "string" ||
        userId === "" ||
        typeof role !== "string" ||
        role === "" ||
        typeof expiresAt !== "number"
    ) {
        return undefined;
    }

    return { userId, role };
}
