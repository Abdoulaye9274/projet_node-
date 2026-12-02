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
