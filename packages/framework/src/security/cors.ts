import { createErrorResponse } from "../http-error.ts";
import { mergeVary, updateHeader } from "../http-response.ts";
import type { HttpResponse, Middleware } from "../router.ts";

// Même forme que config.cors : la fabrique reçoit directement ce bloc de configuration.
export type CorsOptions = {
    enabled: boolean;
    allowedOrigins: readonly string[];
};

// Ce qu'une autre origine a le droit d'envoyer, annoncé au navigateur dans la réponse au préflight.
const ALLOWED_METHODS = "GET, POST, PUT, PATCH, DELETE";
// Content-Type pour les corps JSON, Authorization pour le jeton Bearer.
const ALLOWED_HEADERS = "Authorization, Content-Type";
// Le navigateur réutilise la réponse au préflight pendant 10 minutes au lieu de la redemander.
const PREFLIGHT_MAX_AGE_SECONDS = "600";
// Sans cette liste, le code du navigateur ne peut pas lire Retry-After sur une réponse 429.
const EXPOSED_HEADERS = "Retry-After";

/**
 * Indique au navigateur quelles autres origines peuvent appeler l'API (`config.cors`).
 * - CORS inactif : rien n'est ajouté, et le navigateur bloque les appels venant d'une autre origine.
 * - Requête sans en-tête Origin (curl, autre serveur, GET de même origine) : rien à vérifier.
 * - Origin hors de la liste : 403, sans appeler la suite de la chaîne (refus explicite).
 * - Préflight d'une origine autorisée (OPTIONS + Access-Control-Request-Method) : 204 avec les
 *   méthodes et en-têtes acceptés, sans appeler la suite de la chaîne.
 * - Autre requête d'une origine autorisée : la réponse reçoit Access-Control-Allow-Origin.
 */
export function createCorsMiddleware(options: CorsOptions): Middleware {
    if (!options.enabled) {
        return (_context, next) => next();
    }

    checkOrigins(options.allowedOrigins);

    const allowsAnyOrigin = options.allowedOrigins.includes("*");
    const allowedOrigins = new Set(options.allowedOrigins);

    function withCorsHeaders(
        response: HttpResponse,
        corsHeaders: Record<string, string>
    ): HttpResponse {
        const headers = { ...(response.headers ?? {}) };

        // Avec « * », la réponse est la même pour toutes les origines. Sinon elle en dépend :
        // Vary: Origin empêche un cache de resservir à une origine la réponse faite pour une autre.
        if (!allowsAnyOrigin) {
            mergeVary(headers, "Origin");
        }

        for (const [name, value] of Object.entries(corsHeaders)) {
            updateHeader(headers, name, value);
        }

        return { ...response, headers };
    }

    return async (context, next) => {
        const origin = context.headers.origin;

        if (origin === undefined) {
            return withCorsHeaders(await next(), {});
        }

        if (!allowsAnyOrigin && !allowedOrigins.has(origin)) {
            return withCorsHeaders(
                createErrorResponse(
                    403,
                    "CORS_ORIGIN_NOT_ALLOWED",
                    "This origin is not allowed to call the API."
                ),
                {}
            );
        }

        const allowOrigin = allowsAnyOrigin ? "*" : origin;

        if (
            context.method === "OPTIONS" &&
            context.headers["access-control-request-method"] !== undefined
        ) {
            // Une réponse 204 n'a pas de corps : Node.js n'envoie pas ce null.
            return withCorsHeaders(
                { status: 204, body: null },
                {
                    "Access-Control-Allow-Origin": allowOrigin,
                    "Access-Control-Allow-Methods": ALLOWED_METHODS,
                    "Access-Control-Allow-Headers": ALLOWED_HEADERS,
                    "Access-Control-Max-Age": PREFLIGHT_MAX_AGE_SECONDS,
                }
            );
        }

        return withCorsHeaders(await next(), {
            "Access-Control-Allow-Origin": allowOrigin,
            "Access-Control-Expose-Headers": EXPOSED_HEADERS,
        });
    };
}

function checkOrigins(origins: readonly string[]): void {
    // Même règles que loadConfig, revérifiées ici car la fabrique peut être appelée sans lui.
    if (origins.length === 0) {
        throw new Error(
            "Le CORS actif demande au moins une origine autorisée (voir CORS_ORIGINS)"
        );
    }

    for (const origin of origins) {
        if (origin !== "*" && !isOrigin(origin)) {
            throw new Error(
                `Origine CORS invalide : ${origin} (voir CORS_ORIGINS)`
            );
        }
    }
}

// Une origine, c'est un schéma, un hôte et un port, sans chemin ni barre finale. C'est la forme
// exacte que le navigateur envoie dans l'en-tête Origin : une comparaison de chaînes suffit ensuite.
function isOrigin(value: string): boolean {
    const url = URL.parse(value);

    return (
        url !== null &&
        (url.protocol === "http:" || url.protocol === "https:") &&
        url.origin === value
    );
}
