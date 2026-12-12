import type { HttpResponse } from "./router.ts";

/**
 * Une réponse 204 ou 304 n'a jamais de corps (RFC 9110), et un corps absent n'est pas envoyé :
 * `{ status: 204 }` suffit pour une suppression réussie. Un `null` explicite reste du JSON valide
 * pour les autres statuts.
 */
export function hasNoBody(response: HttpResponse): boolean {
    return (
        response.status === 204 ||
        response.status === 304 ||
        response.body === undefined
    );
}

export function isJsonContentType(contentType: string | undefined): boolean {
    // JSON standard et JSON avec suffixe, par exemple application/vnd.api+json.
    if (contentType === undefined) {
        return false;
    }

    const mediaType = contentType.split(";")[0]?.trim().toLowerCase();

    return (
        mediaType === "application/json" ||
        (mediaType !== undefined && mediaType.endsWith("+json"))
    );
}

export function findHeader(
    headers: Record<string, string>,
    name: string
): string | undefined {
    const entry = Object.entries(headers).find(
        ([headerName]) => headerName.toLowerCase() === name.toLowerCase()
    );

    return entry?.[1];
}

export function updateHeader(
    headers: Record<string, string>,
    name: string,
    value: string
): void {
    // Les noms d'en-têtes HTTP ignorent la casse : on remplace l'entrée
    // existante au lieu d'en créer une seconde avec une autre casse.
    const existingName = Object.keys(headers).find(
        (headerName) => headerName.toLowerCase() === name.toLowerCase()
    );

    headers[existingName ?? name] = value;
}

export function mergeVary(
    headers: Record<string, string>,
    headerName: string
): void {
    // Vary liste les en-têtes de requête dont dépend la réponse, pour les caches.
    // On ajoute le nom sans écraser ceux déjà présents (Accept-Encoding, Origin…).
    const existing = findHeader(headers, "Vary");

    if (existing === "*") {
        return;
    }

    const values = (existing ?? "")
        .split(",")
        .map((value) => value.trim())
        .filter((value) => value.length > 0);

    if (!values.some((value) => value.toLowerCase() === headerName.toLowerCase())) {
        values.push(headerName);
    }

    updateHeader(headers, "Vary", values.join(", "));
}

export function serializeResponseBody(
    body: unknown,
    contentType: string | undefined
): string | Uint8Array {
    // Sans en-tête explicite, le framework choisit JSON par défaut.
    if (contentType === undefined || isJsonContentType(contentType)) {
        const serializedBody = JSON.stringify(body);

        if (serializedBody === undefined) {
            throw new TypeError("La réponse ne peut pas être sérialisée en JSON");
        }

        return serializedBody;
    }

    if (typeof body === "string" || body instanceof Uint8Array) {
        return body;
    }

    throw new TypeError(
        "Un corps non JSON doit être une chaîne ou un tableau d'octets"
    );
}
