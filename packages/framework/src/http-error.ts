import type { HttpResponse } from "./router.ts";

export function createErrorResponse(
    status: number,
    code: string,
    message: string,
    details?: unknown
): HttpResponse {
    return {
        status,
        body: {
            error: {
                code,
                message,
                ...(details === undefined ? {} : { details }),
            },
        },
    };
}

/** Une erreur HTTP attendue qu'un contrôleur peut lever sans exposer de détails internes. */
export class HttpError extends Error {
    readonly status: number;
    readonly code: string;
    readonly details?: unknown;

    constructor(status: number, code: string, message: string, details?: unknown) {
        super(message);
        this.name = "HttpError";
        this.status = status;
        this.code = code;

        if (details !== undefined) {
            this.details = details;
        }
    }

    toResponse(): HttpResponse {
        return createErrorResponse(this.status, this.code, this.message, this.details);
    }
}
