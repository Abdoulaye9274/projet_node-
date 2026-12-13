import {
    createServer,
    type IncomingMessage,
    type Server,
    type ServerResponse,
} from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { isMultipartFormData } from "./files/multipart.ts";
import {
    findHeader,
    hasNoBody,
    isJsonContentType,
    serializeResponseBody,
} from "./http-response.ts";
import { runMiddlewareChain } from "./middleware-chain.ts";
import { loadConfig } from "./config.ts";
import { routeRegistry } from "./router.ts";
import { closeDatabase, openDatabase, type Database } from "./orm/database.ts";
import { resolveClientIp } from "./client-ip.ts";
import { createErrorResponse, HttpError } from "./http-error.ts";
import { createCorsMiddleware } from "./security/cors.ts";
import { createSecurityHeadersMiddleware } from "./security/security-headers.ts";
import type { FrameworkConfig } from "./config.ts";
import type {
    Controller,
    HttpResponse,
    Middleware,
    RequestContext,
    RouteResult,
} from "./router.ts";

class InvalidJsonBodyError extends Error {}
class PayloadTooLargeError extends Error {}

async function readRequestBody(
    request: IncomingMessage,
    maxBodyBytes: number
): Promise<unknown> {
    const contentLength = request.headers["content-length"];

    if (contentLength !== undefined) {
        const declaredSize = Number(contentLength);

        if (
            Number.isSafeInteger(declaredSize) &&
            declaredSize > maxBodyBytes
        ) {
            // On draine le reste sans le stocker pour pouvoir envoyer 413
            // tout en gardant la connexion HTTP dans un état cohérent.
            request.resume();
            throw new PayloadTooLargeError();
        }
    }

    const rawBody = await readRequestBuffer(request, maxBodyBytes);

    if (isJsonContentType(request.headers["content-type"])) {
        try {
            return JSON.parse(rawBody.toString("utf8"));
        } catch {
            // Sur une chaîne, JSON.parse n'échoue que sur une syntaxe invalide.
            throw new InvalidJsonBodyError();
        }
    }

    return rawBody.length === 0 ? undefined : rawBody;
}

function readRequestBuffer(
    request: IncomingMessage,
    maxBodyBytes: number
): Promise<Buffer> {
    // Une promesse ne se règle qu'une fois : après un 413, la fin ou l'erreur du flux
    // n'ont plus d'effet, et les écouteurs peuvent rester attachés jusqu'à la fin de la requête.
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        let bodySize = 0;
        let tooLarge = false;

        // Sans setEncoding, une requête HTTP émet toujours des Buffer.
        request.on("data", (chunk: Buffer) => {
            if (tooLarge) {
                // Le reste du corps est lu sans être gardé : la connexion reste dans un
                // état cohérent et la réponse 413 peut être envoyée.
                return;
            }

            bodySize += chunk.length;

            if (bodySize > maxBodyBytes) {
                tooLarge = true;
                chunks.length = 0;
                reject(new PayloadTooLargeError());
                return;
            }

            chunks.push(chunk);
        });
        request.once("end", () => resolve(Buffer.concat(chunks)));
        request.once("error", reject);
        request.once("aborted", () =>
            reject(new Error("La requête HTTP a été interrompue"))
        );
        request.resume();
    });
}

function isClientGone(error: unknown): boolean {
    return (
        error instanceof Error &&
        "code" in error &&
        error.code === "ERR_STREAM_PREMATURE_CLOSE"
    );
}

async function sendHttpResponse(
    response: ServerResponse,
    httpResponse: HttpResponse
): Promise<void> {
    // Ce point est l'unique frontière où HttpResponse devient un ServerResponse Node.js.
    const headers = { ...httpResponse.headers };
    const contentType = findHeader(headers, "Content-Type");
    const contentEncoding = findHeader(headers, "Content-Encoding");
    let body: string | Uint8Array | Readable | undefined;

    if (hasNoBody(httpResponse)) {
        // Un flux jamais lu garderait son fichier ouvert.
        if (httpResponse.body instanceof Readable) {
            httpResponse.body.destroy();
        }

        body = undefined;
    } else if (contentEncoding !== undefined) {
        if (!(httpResponse.body instanceof Uint8Array)) {
            throw new TypeError(
                "Une réponse encodée doit contenir un tableau d'octets"
            );
        }

        body = httpResponse.body;
    } else if (httpResponse.body instanceof Readable) {
        body = httpResponse.body;
    } else {
        body = serializeResponseBody(httpResponse.body, contentType);
    }

    response.statusCode = httpResponse.status ?? 200;

    if (contentType === undefined && body !== undefined) {
        response.setHeader(
            "Content-Type",
            body instanceof Readable
                ? "application/octet-stream"
                : "application/json; charset=utf-8"
        );
    }

    for (const [name, value] of Object.entries(headers)) {
        response.setHeader(name, value);
    }

    if (body instanceof Readable) {
        try {
            await pipeline(body, response);
        } catch (error) {
            // Le client qui part en cours de téléchargement n'est pas une erreur du
            // serveur : pipeline a déjà fermé le fichier et la connexion. Une erreur
            // de lecture, elle, remonte pour être journalisée.
            if (!isClientGone(error)) {
                throw error;
            }
        }
    } else {
        response.end(body);
    }
}

function withSecurityHeaders(
    httpResponse: HttpResponse,
    securityHeaders: Record<string, string>
): HttpResponse {
    // Utilisé seulement pour les réponses d'erreur que le kernel construit lui-même, sans
    // en-têtes : les en-têtes de sécurité s'y ajoutent sans rien remplacer.
    return {
        ...httpResponse,
        headers: { ...securityHeaders, ...httpResponse.headers },
    };
}

async function sendInternalServerError(
    response: ServerResponse,
    securityHeaders: Record<string, string>
): Promise<void> {
    // Si les en-têtes ont déjà été envoyés, on ferme la connexion au lieu
    // d'essayer d'écrire une seconde réponse HTTP.
    if (response.headersSent) {
        response.destroy();
        return;
    }

    await sendHttpResponse(
        response,
        withSecurityHeaders(
            createErrorResponse(
                500,
                "INTERNAL_SERVER_ERROR",
                "Internal Server Error"
            ),
            securityHeaders
        )
    );
}

function createFrameworkMiddlewares(config: FrameworkConfig): Middleware[] {
    // Middlewares appliqués par le kernel à toutes les requêtes, avant ceux de
    // l'application. Les en-têtes de sécurité viennent en premier pour atteindre
    // aussi les réponses du CORS (403, préflight). Le CORS passe avant le rate
    // limiter et l'authentification : leurs réponses 429 et 401 restent lisibles
    // par le navigateur, et un préflight ne compte pas dans la limite de débit.
    return [
        createSecurityHeadersMiddleware(config.securityHeaders),
        createCorsMiddleware(config.cors),
    ];
}

// Le contrôleur à appeler selon l'issue de la résolution : celui de la route, ou une
// réponse d'erreur construite par le kernel.
function controllerFor(result: RouteResult): Controller {
    switch (result.status) {
        case 200:
            return result.route.handler;
        case 400:
            // Un paramètre de route contient un encodage invalide (« %E0%A4%A »).
            return () =>
                createErrorResponse(
                    400,
                    "INVALID_PATH",
                    "The request path contains an invalid percent-encoding."
                );
        case 404:
            return () => createErrorResponse(404, "NOT_FOUND", "Not Found");
        case 405: {
            const allowedMethods = result.allowedMethods;

            return () => ({
                ...createErrorResponse(
                    405,
                    "METHOD_NOT_ALLOWED",
                    "Method Not Allowed",
                    { allowedMethods }
                ),
                headers: { Allow: allowedMethods.join(", ") },
            });
        }
    }
}

async function handleRequest(
    request: IncomingMessage,
    response: ServerResponse,
    config: FrameworkConfig,
    frameworkMiddlewares: Middleware[]
): Promise<void> {
    // Pour une requête reçue par un http.Server, Node.js renseigne toujours la méthode et
    // l'URL : leur type ne les rend optionnelles que pour les requêtes créées côté client.
    const method = request.method as string;
    const url = request.url as string;

    const queryIndex = url.indexOf("?");
    // La query string contient des filtres, mais ne fait pas partie du chemin de route.
    const path = queryIndex === -1 ? url : url.slice(0, queryIndex);
    const queryString = queryIndex === -1 ? "" : url.slice(queryIndex + 1);
    const query = Object.fromEntries(
        new URLSearchParams(queryString).entries()
    );
    const result = routeRegistry.resolve(method, path);

    const context: RequestContext = {
        method,
        url,
        path,
        params: result.params ?? {},
        query,
        headers: request.headers,
        body: undefined,
        ip: resolveClientIp(
            request.socket.remoteAddress,
            request.headers["x-forwarded-for"],
            config.http.trustProxy
        ),
        ...(result.route === undefined
            ? {}
            : { routeName: result.route.name ?? result.route.path }),
        apiVersion:
            result.apiVersion ??
            result.route?.apiVersion ??
            config.api.defaultVersion,
    };

    const controller = controllerFor(result);

    // Un préflight OPTIONS ne correspond à aucune route (405) : il ne traverse
    // que les middlewares globaux, où le CORS du framework lui répond.
    const middlewares = [
        ...frameworkMiddlewares,
        ...(result.route === undefined
            ? routeRegistry.getGlobalMiddlewares()
            : routeRegistry.middlewareFor(result.route)),
    ];
    // La chaîne passe toujours dans runMiddlewareChain; le kernel reste
    // responsable du seul envoi final au client.
    const httpResponse = await runMiddlewareChain(
        context,
        middlewares,
        async () => {
            if (result.status !== 200) {
                return controller(context);
            }

            try {
                // La lecture intervient dans la chaîne: les middlewares voient
                // les réponses 400/413 et peuvent les journaliser ou les limiter.
                if (isMultipartFormData(request.headers["content-type"])) {
                    // Un formulaire multipart peut contenir des fichiers de plusieurs mégaoctets :
                    // il n'est pas lu en mémoire, mais laissé en flux au contrôleur, où
                    // files.upload() l'écrit sur le disque au fil de l'eau et applique ses limites.
                    context.bodyStream = request;
                } else {
                    context.body = await readRequestBody(
                        request,
                        config.http.maxBodyBytes
                    );
                }
                return await controller(context);
            } catch (error) {
                if (error instanceof InvalidJsonBodyError) {
                    return createErrorResponse(
                        400,
                        "INVALID_JSON",
                        "The request body contains invalid JSON."
                    );
                }

                if (error instanceof PayloadTooLargeError) {
                    return createErrorResponse(
                        413,
                        "PAYLOAD_TOO_LARGE",
                        "Payload Too Large"
                    );
                }

                if (error instanceof HttpError) {
                    return error.toResponse();
                }

                console.error(error);
                return createErrorResponse(
                    500,
                    "INTERNAL_SERVER_ERROR",
                    "Internal Server Error"
                );
            }
        }
    );

    await sendHttpResponse(response, httpResponse);
}

function startServerWithConfig(
    config: FrameworkConfig,
    port: number,
    host: string
): Promise<Server> {
    routeRegistry.setDefaultApiVersion(config.api.defaultVersion);
    // Créés une seule fois au démarrage, et non à chaque requête.
    const frameworkMiddlewares = createFrameworkMiddlewares(config);

    return new Promise((resolve, reject) => {
        const server = createServer((request, response) => {
            void handleRequest(
                request,
                response,
                config,
                frameworkMiddlewares
            ).catch((error: unknown) => {
                if (!(error instanceof HttpError)) {
                    console.error(error);
                }

                const sending =
                    error instanceof HttpError
                        ? sendHttpResponse(
                              response,
                              withSecurityHeaders(
                                  error.toResponse(),
                                  config.securityHeaders
                              )
                          )
                        : sendInternalServerError(
                              response,
                              config.securityHeaders
                          );

                // Si même cette réponse ne peut pas être envoyée (détails d'erreur impossibles
                // à sérialiser, par exemple), la connexion est fermée.
                void sending.catch((sendError: unknown) => {
                    console.error(sendError);
                    response.destroy();
                });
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

        server.listen(port, host);
    });
}

export function startServer(port: number, host?: string): Promise<Server> {
    const config = loadConfig();

    return startServerWithConfig(config, port, host ?? config.server.host);
}

/**
 * Arrête le serveur : il n'accepte plus de connexion et attend la fin des requêtes en cours.
 * Avec `timeoutMs`, les connexions encore ouvertes après ce délai sont coupées, pour qu'une
 * requête bloquée (client lent, appel qui ne répond pas) n'empêche pas l'arrêt indéfiniment.
 */
export function stopServer(server: Server, timeoutMs?: number): Promise<void> {
    return new Promise((resolve, reject) => {
        let forceTimer: NodeJS.Timeout | undefined;

        server.close((error) => {
            clearTimeout(forceTimer);

            if (error) {
                reject(error);
            } else {
                resolve();
            }
        });

        if (timeoutMs !== undefined) {
            forceTimer = setTimeout(() => {
                console.warn(
                    `Arrêt du serveur : requêtes encore en cours après ${timeoutMs} ms, connexions coupées.`
                );
                server.closeAllConnections();
            }, timeoutMs);
        }
    });
}

export type KernelOptions = {
    config?: FrameworkConfig;
    registerRoutes?: (database: Database | undefined) => void;
};

export type Kernel = {
    readonly config: FrameworkConfig;
    start(): Promise<Server>;
    stop(): Promise<void>;
};

export function createKernel(options: KernelOptions = {}): Kernel {
    const config = options.config ?? loadConfig();
    let database: Database | undefined;
    let server: Server | undefined;
    let stopPromise: Promise<void> | undefined;
    let started = false;

    // La configuration est fixée ici, avant l'enregistrement des routes.
    routeRegistry.setDefaultApiVersion(config.api.defaultVersion);

    const removeSignalHandlers = () => {
        process.removeListener("SIGINT", handleShutdownSignal);
        process.removeListener("SIGTERM", handleShutdownSignal);
    };

    const stop = (): Promise<void> => {
        if (stopPromise !== undefined) {
            return stopPromise;
        }

        removeSignalHandlers();
        const runningServer = server;
        const openedDatabase = database;
        server = undefined;
        database = undefined;

        // server.close attend les requêtes en cours, au plus config.shutdown.timeoutMs,
        // avant de fermer la base.
        stopPromise = (async () => {
            try {
                if (runningServer !== undefined) {
                    await stopServer(runningServer, config.shutdown.timeoutMs);
                }
            } finally {
                if (openedDatabase !== undefined) {
                    await closeDatabase(openedDatabase);
                }
            }
        })();

        return stopPromise;
    };

    function handleShutdownSignal(): void {
        void stop().then(
            () => {
                process.exitCode = 0;
            },
            (error: unknown) => {
                console.error("Échec de l'arrêt du serveur :", error);
                process.exitCode = 1;
            }
        );
    }

    return {
        config,
        async start(): Promise<Server> {
            if (started || stopPromise !== undefined) {
                throw new Error("Ce kernel a déjà été démarré ou arrêté.");
            }

            started = true;

            try {
                if (config.database !== undefined) {
                    database = await openDatabase(config.database);
                }

                options.registerRoutes?.(database);
                server = await startServerWithConfig(
                    config,
                    config.server.port,
                    config.server.host
                );
                process.once("SIGINT", handleShutdownSignal);
                process.once("SIGTERM", handleShutdownSignal);

                return server;
            } catch (error) {
                if (database !== undefined) {
                    await closeDatabase(database);
                    database = undefined;
                }

                throw error;
            }
        },
        stop,
    };
}
