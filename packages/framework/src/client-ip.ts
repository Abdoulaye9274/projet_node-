import { isIP } from "node:net";

/**
 * Adresse IP du client, utilisée par le rate limiter et le logger.
 *
 * Sans proxy, c'est l'adresse de la connexion TCP. Derrière un proxy (TRUST_PROXY=true),
 * toutes les connexions viennent du proxy : l'adresse du client est alors celle que le proxy
 * ajoute en dernier dans X-Forwarded-For. Les valeurs placées avant viennent du client et
 * peuvent être inventées : elles ne sont jamais lues.
 */
export function resolveClientIp(
    remoteAddress: string | undefined,
    forwardedFor: string | string[] | undefined,
    trustProxy: boolean
): string | undefined {
    if (!trustProxy || forwardedFor === undefined) {
        return remoteAddress;
    }

    // Node.js regroupe déjà plusieurs en-têtes X-Forwarded-For en une seule chaîne ;
    // un tableau est tout de même accepté, dans l'ordre de réception.
    const header = Array.isArray(forwardedFor) ? forwardedFor.join(",") : forwardedFor;
    const lastEntry = header.slice(header.lastIndexOf(",") + 1).trim();

    // Une valeur qui n'est pas une adresse IP n'est pas reprise : la connexion reste la référence.
    return isIP(lastEntry) === 0 ? remoteAddress : lastEntry;
}
