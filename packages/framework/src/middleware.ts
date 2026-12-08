import {
    brotliCompress,
    deflate,
    gzip,
} from "node:zlib";
import {
    findHeader,
    serializeResponseBody,
} from "./http-response.ts";
import { createErrorResponse } from "./http-error.ts";
import type { Middleware } from "./router.ts";

export type RateLimitOptions = {
    maxRequests: number;
    windowMs: number;
};

type RateLimitEntry = {
    timestamps: number[];
    timer?: ReturnType<typeof setTimeout>;
};

export type RateLimitMiddleware = Middleware & {
    clear: () => void;
    trackedClientCount: () => number;
};

export function createRateLimiter(
    options: RateLimitOptions
): RateLimitMiddleware {
    // Validation de la configuration avant création de timers ou d'entrées.
    if (!Number.isInteger(options.maxRequests) || options.maxRequests < 1) {
        throw new Error("maxRequests doit être un entier supérieur à zéro");
    }

    if (
        !Number.isInteger(options.windowMs) ||
        options.windowMs < 1 ||
        options.windowMs > 2_147_483_647
    ) {
        throw new Error(
            "windowMs doit être compris entre 1 et 2147483647 ms"
        );
    }

    const entries = new Map<string, RateLimitEntry>();

    function scheduleExpiration(
        key: string,
        entry: RateLimitEntry
    ): void {
        if (entry.timer !== undefined) {
            clearTimeout(entry.timer);
        }

        const oldestTimestamp = entry.timestamps[0];

        if (oldestTimestamp === undefined) {
            entries.delete(key);
            return;
        }

        const delay = Math.max(
            0,
            oldestTimestamp + options.windowMs - Date.now()
        );

        entry.timer = setTimeout(() => {
            if (entries.get(key) !== entry) {
                return;
            }

            const cutoff = Date.now() - options.windowMs;
            entry.timestamps = entry.timestamps.filter(
                (timestamp) => timestamp > cutoff
            );

            if (entry.timestamps.length === 0) {
                entries.delete(key);
                return;
            }

            scheduleExpiration(key, entry);
        }, delay + 1);
        entry.timer.unref?.();
    }

    const middleware: RateLimitMiddleware = async (context, next) => {
        const key = context.ip ?? "unknown";
        const now = Date.now();
        let entry = entries.get(key);

        if (entry !== undefined) {
            // La fenêtre glissante retire les demandes anciennes à chaque appel.
            entry.timestamps = entry.timestamps.filter(
                (timestamp) => timestamp > now - options.windowMs
            );

            if (entry.timestamps.length === 0) {
                if (entry.timer !== undefined) {
                    clearTimeout(entry.timer);
                }

                entries.delete(key);
                entry = undefined;
            }
        }

        if (entry === undefined) {
            entry = { timestamps: [] };
            entries.set(key, entry);
        }

        if (entry.timestamps.length >= options.maxRequests) {
            const oldestTimestamp = entry.timestamps[0] ?? now;
            const retryAfter = Math.max(
                1,
                Math.ceil(
                    (oldestTimestamp + options.windowMs - now) / 1000
                )
            );

            scheduleExpiration(key, entry);

            return {
                ...createErrorResponse(
                    429,
                    "TOO_MANY_REQUESTS",
                    "Too Many Requests"
                ),
                headers: { "Retry-After": String(retryAfter) },
            };
        }

        entry.timestamps.push(now);
        scheduleExpiration(key, entry);

        return next();
    };

    middleware.clear = () => {
        for (const entry of entries.values()) {
            if (entry.timer !== undefined) {
                clearTimeout(entry.timer);
            }
        }

        entries.clear();
    };
    middleware.trackedClientCount = () => entries.size;

    return middleware;
}

export type RequestLogRecord = {
    durationMs: number;
    ip?: string;
    url: string;
    userAgent?: string | string[];
    status: number;
    routeName?: string;
};

export type RequestLogger = (record: RequestLogRecord) => void;

export function createLoggerMiddleware(
    log: RequestLogger = (record) => console.info(JSON.stringify(record))
): Middleware {
    // finally garantit qu'une erreur en aval est quand même journalisée.
    return async (context, next) => {
        const startedAt = Date.now();
        let status = 500;

        try {
            const response = await next();
            status = response.status ?? 200;
            return response;
        } finally {
            log({
                durationMs: Date.now() - startedAt,
                ...(context.ip === undefined ? {} : { ip: context.ip }),
                // On journalise uniquement le chemin, jamais la query string:
                // celle-ci peut contenir des tokens ou autres données sensibles.
                url: context.path,
                ...(context.headers["user-agent"] === undefined
                    ? {}
                    : { userAgent: context.headers["user-agent"] }),
                status,
                ...(context.routeName === undefined
                    ? {}
                    : { routeName: context.routeName }),
            });
        }
    };
}

export type CompressionOptions = {
    enabled?: boolean;
    minimumSizeBytes?: number;
};

type ContentEncoding = "br" | "gzip" | "deflate";

const ENCODING_PREFERENCE: ContentEncoding[] = ["br", "gzip", "deflate"];

function parseAcceptEncoding(header: string | string[] | undefined): Map<string, number> {
    const qualities = new Map<string, number>();

    for (const item of (Array.isArray(header) ? header.join(",") : header ?? "").split(",")) {
        const [rawEncoding, ...parameters] = item.trim().toLowerCase().split(";");
        const encoding = rawEncoding?.trim();

        if (encoding === undefined || encoding.length === 0) {
            continue;
        }

        let quality = 1;

        for (const parameter of parameters) {
            const [name, value] = parameter.trim().split("=");

            if (name === "q") {
                const parsed = Number(value);
                quality =
                    Number.isFinite(parsed) && parsed >= 0 && parsed <= 1
                        ? parsed
                        : 0;
            }
        }

        qualities.set(encoding, quality);
    }

    return qualities;
}

function selectEncoding(
    header: string | string[] | undefined
): ContentEncoding | undefined {
    // q=1 est préféré à q=0.9; q=0 refuse explicitement un encodage.
    const qualities = parseAcceptEncoding(header);
    const wildcardQuality = qualities.get("*");

    const candidates = ENCODING_PREFERENCE.map((encoding) => ({
        encoding,
        quality:
            qualities.get(encoding) ??
            (wildcardQuality === undefined ? 0 : wildcardQuality),
    }))
        .filter((candidate) => candidate.quality > 0)
        .sort((left, right) => right.quality - left.quality);

    return candidates[0]?.encoding;
}

function isCompressible(contentType: string): boolean {
    const mediaType = contentType.split(";")[0]?.trim().toLowerCase() ?? "";

    return (
        mediaType.startsWith("text/") ||
        mediaType === "application/json" ||
        mediaType.endsWith("+json") ||
        mediaType === "application/xml" ||
        mediaType.endsWith("+xml") ||
        mediaType === "application/javascript"
    );
}

function updateHeader(
    headers: Record<string, string>,
    name: string,
    value: string
): void {
    const existingName = Object.keys(headers).find(
        (headerName) => headerName.toLowerCase() === name.toLowerCase()
    );

    headers[existingName ?? name] = value;
}

function mergeVary(headers: Record<string, string>): void {
    const existing = findHeader(headers, "Vary");

    if (existing === "*") {
        return;
    }

    const values = (existing ?? "")
        .split(",")
        .map((value) => value.trim())
        .filter((value) => value.length > 0);

    if (!values.some((value) => value.toLowerCase() === "accept-encoding")) {
        values.push("Accept-Encoding");
    }

    updateHeader(headers, "Vary", values.join(", "));
}

function compress(
    body: Uint8Array,
    encoding: ContentEncoding
): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        const callback = (error: Error | null, result: Buffer) => {
            if (error !== null) {
                reject(error);
            } else {
                resolve(result);
            }
        };

        if (encoding === "br") {
            brotliCompress(body, callback);
        } else if (encoding === "gzip") {
            gzip(body, callback);
        } else {
            deflate(body, callback);
        }
    });
}

export function createCompressionMiddleware(
    options: CompressionOptions = {}
): Middleware {
    const enabled = options.enabled ?? true;
    const minimumSizeBytes = options.minimumSizeBytes ?? 1024;

    if (
        !Number.isInteger(minimumSizeBytes) ||
        minimumSizeBytes < 0
    ) {
        throw new Error(
            "minimumSizeBytes doit être un entier positif ou nul"
        );
    }

    return async (context, next) => {
        // On laisse d'abord les éléments suivants produire une réponse,
        // puis seulement on transforme son corps en octets compressés.
        const response = await next();

        if (!enabled) {
            return response;
        }

        const headers = { ...(response.headers ?? {}) };
        mergeVary(headers);

        if (
            response.status === 204 ||
            response.status === 304 ||
            findHeader(headers, "Content-Encoding") !== undefined
        ) {
            return { ...response, headers };
        }

        const contentType =
            findHeader(headers, "Content-Type") ??
            "application/json; charset=utf-8";

        if (!isCompressible(contentType)) {
            return { ...response, headers };
        }

        const encoding = selectEncoding(context.headers["accept-encoding"]);

        if (encoding === undefined) {
            return { ...response, headers };
        }

        const serializedBody = serializeResponseBody(
            response.body,
            findHeader(headers, "Content-Type")
        );
        const rawBody = Buffer.from(serializedBody);

        if (rawBody.length < minimumSizeBytes) {
            return { ...response, headers };
        }

        const compressedBody = await compress(rawBody, encoding);

        updateHeader(headers, "Content-Type", contentType);
        updateHeader(headers, "Content-Encoding", encoding);

        for (const headerName of Object.keys(headers)) {
            if (headerName.toLowerCase() === "content-length") {
                delete headers[headerName];
            }
        }

        return {
            ...response,
            headers,
            body: compressedBody,
        };
    };
}
