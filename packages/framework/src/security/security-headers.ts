import { findHeader } from "../http-response.ts";
import type { Middleware } from "../router.ts";

// Un nom d'en-tête HTTP est un « token » (RFC 9110) : pas d'espace, pas de deux-points.
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

/**
 * Ajoute les en-têtes de sécurité de la configuration (`config.securityHeaders`) à chaque réponse.
 * Le kernel le place en tête de la chaîne : les réponses 404, 405, 413, 429 le traversent aussi.
 * Un en-tête que la réponse définit déjà (quelle que soit sa casse) est conservé tel quel :
 * une route peut ainsi choisir une valeur différente pour ses propres besoins.
 */
export function createSecurityHeadersMiddleware(
    headers: Readonly<Record<string, string>>
): Middleware {
    // Même vérification que loadConfig : un retour à la ligne dans une valeur
    // permettrait d'injecter un en-tête supplémentaire dans la réponse.
    for (const [name, value] of Object.entries(headers)) {
        if (!HEADER_NAME.test(name) || /[\r\n]/.test(value)) {
            throw new Error(
                `En-tête de sécurité invalide : ${name} (voir SECURITY_HEADERS)`
            );
        }
    }

    // Copie : modifier l'objet reçu après coup ne change pas les réponses.
    const securityHeaders = { ...headers };

    return async (_context, next) => {
        const response = await next();
        const responseHeaders = { ...(response.headers ?? {}) };

        for (const [name, value] of Object.entries(securityHeaders)) {
            if (findHeader(responseHeaders, name) === undefined) {
                responseHeaders[name] = value;
            }
        }

        return { ...response, headers: responseHeaders };
    };
}
