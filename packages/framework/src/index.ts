export const FRAMEWORK_VERSION: string = "0.1.0";

export { startServer, stopServer } from "./kernel.ts";
export { routeRegistry, RouteDeclaration, RouteGroup } from "./router.ts";
export { loadConfig } from "./config.ts";
export {
    createCompressionMiddleware,
    createLoggerMiddleware,
    createRateLimiter,
} from "./middleware.ts";
export { runMiddlewareChain } from "./middleware-chain.ts";

// Base de données. compileQuery reste interne au Query Builder.
export {
    parseDatabaseConfig,
    type DatabaseConfig,
    type DatabaseEnv,
} from "./orm/database-config.ts";
export {
    openDatabase,
    closeDatabase,
    type Database,
    type QueryExecutor,
    type QueryResult,
} from "./orm/database.ts";
export type { CompiledQuery } from "./orm/compiled-query.ts";
export { DatabaseConfigError, DatabaseError } from "./orm/errors.ts";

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
    VersionedRouteGroupOptions,
} from "./router.ts";
export type { FrameworkConfig } from "./config.ts";
export type {
    CompressionOptions,
    RateLimitOptions,
    RateLimitMiddleware,
    RequestLogRecord,
    RequestLogger,
} from "./middleware.ts";