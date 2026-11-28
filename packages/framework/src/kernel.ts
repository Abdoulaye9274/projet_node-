import {
    createServer,
    type IncomingMessage,
    type Server,
    type ServerResponse,
} from "node:http";
import {
    findHeader,
    isJsonContentType,
    serializeResponseBody,
} from "./http-response.ts";
import { runMiddlewareChain } from "./middleware-chain.ts";
import { loadConfig } from "./config.ts";
import { routeRegistry } from "./router.ts";
import type {
    Controller,
    HttpResponse,
    RequestContext,
} from "./router.ts";

class InvalidJsonBodyError extends Error {}
class PayloadTooLargeError extends Error {}

async function readRequestBody(
    request: IncomingMessage,
    maxBodyBytes?: number
): Promise<unknown> {
    // for await collecte les morceaux de la requête sans connaître sa taille
    // au préalable. Pour l'instant cette lecture reste entièrement en mémoire.
    const chunks: Buffer[] = [];
    let bodySize = 0;
    const contentLength = request.headers["content-length"];

    if (contentLength !== undefined && maxBodyBytes !== undefined) {
        const declaredSize = Number(contentLength);

        if (
            Number.isSafeInteger(declaredSize) &&
            declaredSize > maxBodyBytes
        ) {
            throw new PayloadTooLargeError();
        }
    }

    for await (const chunk of request) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        bodySize += buffer.length;

        if (maxBodyBytes !== undefined && bodySize > maxBodyBytes) {
            throw new PayloadTooLargeError();
        }

        chunks.push(buffer);
    }

    const rawBody = Buffer.concat(chunks);

    if (isJsonContentType(request.headers["content-type"])) {
        try {
            return JSON.parse(rawBody.toString("utf8"));
        } catch (error) {
            if (error instanceof SyntaxError) {
                throw new InvalidJsonBodyError();
            }

            throw error;
        }
    }

    return rawBody.length === 0 ? undefined : rawBody;
}

function sendHttpResponse(
    response: ServerResponse,
    httpResponse: HttpResponse
): void {
    // Ce point est l'unique frontière où HttpResponse devient un ServerResponse Node.js.
    const headers = httpResponse.headers ?? {};
    const contentType = findHeader(headers, "Content-Type");
    const contentEncoding = findHeader(headers, "Content-Encoding");
    let body: string | Uint8Array;

    if (contentEncoding !== undefined) {
        if (!(httpResponse.body instanceof Uint8Array)) {
            throw new TypeError(
                "Une réponse encodée doit contenir un tableau d'octets"
            );
        }

        body = httpResponse.body;
    } else {
        body = serializeResponseBody(httpResponse.body, contentType);
    }

    response.statusCode = httpResponse.status ?? 200;

    if (contentType === undefined) {
        // L'absence de Content-Type explicite est une convention JSON du framework.
        response.setHeader("Content-Type", "application/json; charset=utf-8");
    }

    for (const [name, value] of Object.entries(headers)) {
        response.setHeader(name, value);
    }

    response.end(body);
}

function sendInternalServerError(response: ServerResponse): void {
    // Si les en-têtes ont déjà été envoyés, on ferme la connexion au lieu
    // d'essayer d'écrire une seconde réponse HTTP.
    if (response.headersSent) {
        response.destroy();
        return;
    }

    response.statusCode = 500;
    response.setHeader("Content-Type", "application/json; charset=utf-8");
    response.end(JSON.stringify({ error: "Internal Server Error" }));
}

async function handleRequest(
    request: IncomingMessage,
    response: ServerResponse,
    maxBodyBytes?: number
): Promise<void> {
    const method = request.method;
    const url = request.url;

    if (method === undefined || url === undefined) {
        sendHttpResponse(response, {
            status: 400,
            body: { error: "Bad Request" },
        });
        return;
    }

    const queryIndex = url.indexOf("?");
    // La query string contient des filtres, mais ne fait pas partie du chemin de route.
    const path = queryIndex === -1 ? url : url.slice(0, queryIndex);
    const queryString = queryIndex === -1 ? "" : url.slice(queryIndex + 1);
    const query = Object.fromEntries(
        new URLSearchParams(queryString).entries()
    );
    const result = routeRegistry.resolve(method, path);

    const remoteAddress = request.socket.remoteAddress;
    const context: RequestContext = {
        method,
        url,
        path,
        params: result.params ?? {},
        query,
        headers: request.headers,
        body: undefined,
        ...(remoteAddress === undefined ? {} : { ip: remoteAddress }),
        ...(result.route === undefined
            ? {}
            : { routeName: result.route.name ?? result.route.path }),
    };

    let controller: Controller;

    if (result.status === 404) {
        controller = () => ({
            status: 404,
            body: { error: "Not Found" },
        });
    } else if (result.status === 405) {
        const allowedMethods = result.allowedMethods;

        if (allowedMethods === undefined) {
            throw new Error("La résolution 405 ne contient aucune méthode autorisée");
        }

        controller = () => ({
            status: 405,
            headers: { Allow: allowedMethods.join(", ") },
            body: { error: "Method Not Allowed" },
        });
    } else if (result.status === 200 && result.route !== undefined) {
        controller = result.route.handler;
    } else {
        throw new Error("Résultat de résolution de route invalide");
    }

    const middlewares =
        result.route === undefined
            ? routeRegistry.getGlobalMiddlewares()
            : routeRegistry.middlewareFor(result.route);
    // La chaîne passe toujours dans runMiddlewareChain; le kernel reste
    // responsable du seul envoi final au client.
    const httpResponse = await runMiddlewareChain(
        context,
        middlewares,
        async () => {
            if (result.status !== 200 || result.route === undefined) {
                return controller(context);
            }

            try {
                // La lecture intervient dans la chaîne: les middlewares voient
                // les réponses 400/413 et peuvent les journaliser ou les limiter.
                context.body = await readRequestBody(request, maxBodyBytes);
                return await controller(context);
            } catch (error) {
                if (error instanceof InvalidJsonBodyError) {
                    return { status: 400, body: { error: "Bad Request" } };
                }

                if (error instanceof PayloadTooLargeError) {
                    return {
                        status: 413,
                        body: { error: "Payload Too Large" },
                    };
                }

                throw error;
            }
        }
    );

    sendHttpResponse(response, httpResponse);
}

export function startServer(port: number, host?: string): Promise<Server> {
    const config = loadConfig();
    const listenHost = host ?? config.server.host;
    const maxBodyBytes = config.http.maxBodyBytes;

    return new Promise((resolve, reject) => {
        const server = createServer((request, response) => {
            void handleRequest(request, response, maxBodyBytes).catch((error: unknown) => {
                // Les détails restent dans les logs; le client reçoit une erreur générique.
                console.error(error);
                sendInternalServerError(response);
            });
        });

        function onListening() {
            server.removeListener("error", onError);
            resolve(server);
        }

        function onError(error: Error) {
            server.removeListener("listening", onListening);
            reject(error);
        }

        server.once("listening", onListening);
        server.once("error", onError);

        server.listen(port, listenHost);
    });
}

export function stopServer(server: Server): Promise<void> {
    return new Promise((resolve, reject) => {
        server.close((error) => {
            if (error) {
                reject(error);
            } else {
                resolve();
            }
        });
    });
}
