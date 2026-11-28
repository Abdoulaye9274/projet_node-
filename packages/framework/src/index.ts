export const FRAMEWORK_VERSION: string = "0.1.0";
// Ces exports sont l'API publique du package: l'application métier ne doit
// normalement pas importer les fichiers internes avec des chemins relatifs.
export { startServer, stopServer } from "./kernel.ts";
export { routeRegistry } from "./router.ts";
export { loadConfig } from "./config.ts";
export {
    createCompressionMiddleware,
    createLoggerMiddleware,
    createRateLimiter,
} from "./middleware.ts";
export { runMiddlewareChain } from "./middleware-chain.ts";
export { RouteDeclaration, RouteGroup } from "./router.ts";
export type {
    Controller,
    HttpResponse,
    Middleware,
    Next,
    RequestContext,
    Route,
    RouteGroupOptions,
    RouteParameters,
    RouteResult,
} from "./router.ts";
export type { FrameworkConfig } from "./config.ts";
export type {
    CompressionOptions,
    RateLimitOptions,
    RateLimitMiddleware,
    RequestLogRecord,
    RequestLogger,
} from "./middleware.ts";
