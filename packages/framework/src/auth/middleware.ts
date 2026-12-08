import type { HttpResponse, Middleware } from "../router.ts";
import { createErrorResponse } from "../http-error.ts";
import type { TokenService } from "./tokens.ts";

/**
 * Exige un jeton valide dans l'en-tête `Authorization: Bearer <jeton>`.
 * Jeton absent, mal formé, mal signé ou expiré : réponse 401, sans appeler la suite de la chaîne.
 * Jeton valide : `context.auth` reçoit l'identifiant et le rôle qu'il contient.
 */
export function createAuthMiddleware(tokens: TokenService): Middleware {
    return (context, next) => {
        const token = readBearerToken(context.headers.authorization);
        const claims = token === undefined ? undefined : tokens.verify(token);

        if (claims === undefined) {
            return unauthorized();
        }

        context.auth = claims;
        return next();
    };
}

/**
 * Exige l'un des rôles donnés. Se place après `createAuthMiddleware`, qui remplit `context.auth`.
 * 401 si personne n'est authentifié, 403 si l'utilisateur est authentifié mais que son rôle ne suffit pas.
 */
export function createRoleMiddleware(...roles: string[]): Middleware {
    if (roles.length === 0) {
        throw new Error("createRoleMiddleware attend au moins un rôle");
    }

    return (context, next) => {
        if (context.auth === undefined) {
            return unauthorized();
        }
        if (!roles.includes(context.auth.role)) {
            return createErrorResponse(403, "FORBIDDEN", "Forbidden");
        }

        return next();
    };
}

// L'en-tête WWW-Authenticate indique au client le schéma attendu (RFC 6750).
function unauthorized(): HttpResponse {
    return {
        ...createErrorResponse(401, "UNAUTHORIZED", "Unauthorized"),
        headers: { "WWW-Authenticate": "Bearer" },
    };
}

// Le mot « Bearer » est insensible à la casse (RFC 7235) ; un jeton JWT ne contient pas d'espace.
function readBearerToken(header: string | undefined): string | undefined {
    if (header === undefined) {
        return undefined;
    }

    return /^Bearer +(\S+)$/i.exec(header.trim())?.[1];
}
