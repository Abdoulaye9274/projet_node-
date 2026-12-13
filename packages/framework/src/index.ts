export const FRAMEWORK_VERSION: string = "0.1.0";

export { createKernel, startServer, stopServer } from "./kernel.ts";
export type { Kernel, KernelOptions } from "./kernel.ts";
export { createErrorResponse, HttpError } from "./http-error.ts";
export { routeRegistry, RouteDeclaration, RouteGroup } from "./router.ts";
export { loadConfig } from "./config.ts";
export {
    createCompressionMiddleware,
    createLoggerMiddleware,
    createRateLimiter,
} from "./middleware.ts";
export { runMiddlewareChain } from "./middleware-chain.ts";

// Authentification : chaque fabrique reçoit son bloc de configuration (config.passwordHash, config.jwt).
export {
    createPasswordHasher,
    PasswordTooLongError,
    type PasswordHasher,
    type PasswordHashOptions,
} from "./auth/password.ts";
export {
    createTokenService,
    type TokenClaims,
    type TokenOptions,
    type TokenService,
} from "./auth/tokens.ts";
export { createAuthMiddleware, createRoleMiddleware } from "./auth/middleware.ts";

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

// Query Builder. `sql.ts` (l'assemblage du texte SQL) n'est volontairement pas exporté.
export {
    defineTable,
    integer,
    text,
    boolean,
    timestamp,
    nullable,
    orNull,
    withDefault,
    type Column,
    type ColumnType,
    type ColumnTypes,
    type Table,
} from "./orm/schema.ts";
export {
    eq,
    ne,
    lt,
    lte,
    gt,
    gte,
    eqColumn,
    like,
    ilike,
    contains,
    fullTextSearch,
    isNull,
    isNotNull,
    inList,
    and,
    or,
    type Condition,
} from "./orm/conditions.ts";
export {
    countAll,
    count,
    countDistinct,
    sum,
    avg,
    min,
    max,
    type Aggregate,
    type Expression,
} from "./orm/expressions.ts";
export {
    from,
    type ReadQuery,
    type Row,
    type Selection,
    type SelectQuery,
    type SortDirection,
} from "./orm/query-builder.ts";
export {
    insertInto,
    update,
    deleteFrom,
    type ColumnSelection,
    type DeleteQuery,
    type InsertQuery,
    type InsertValues,
    type UpdateQuery,
    type UpdateValues,
    type WriteQuery,
} from "./orm/write-queries.ts";
export { fetchAll, fetchFirst, fetchTotal, run } from "./orm/fetch.ts";
export { QueryBuilderError, QueryResultError } from "./orm/query-errors.ts";

// Migrations : les types de colonnes sont regroupés sous `column` (`column.text()`…), car leurs noms
// croiseraient ceux de `defineTable`. Les opérations de schéma n'acceptent aucun SQL écrit par l'appelant.
export {
    column,
    type ColumnDefinition,
    type LiteralValue,
    type OnDelete,
    type ReferenceOptions,
} from "./migrations/columns.ts";
export type {
    ColumnDefinitions,
    CreateTableOptions,
    IndexOptions,
    SchemaEditor,
    UniqueOptions,
} from "./migrations/schema-editor.ts";
export {
    defineMigration,
    migrate,
    migrationStatus,
    rollback,
    type MigrateOptions,
    type Migration,
    type MigrationState,
    type MigrationStatus,
    type RollbackOptions,
} from "./migrations/migrator.ts";
export { runMigrationCli, type CliOutput, type MigrationCliOptions } from "./migrations/cli.ts";
export { MigrationError } from "./migrations/errors.ts";

// Validation. Les validateurs sont regroupés sous `v` (`v.string()`, `v.object()`…) : leurs noms
// croiseraient sinon ceux du schéma de base de données (`integer`, `boolean`, `nullable`, `withDefault`).
export * as v from "./validation/validators.ts";
export type {
    Infer,
    ObjectOutput,
    ValidationIssue,
    ValidationResult,
    Validator,
} from "./validation/validators.ts";
export {
    validated,
    validationErrorResponse,
    type RequestShape,
    type ValidatedController,
} from "./validation/request.ts";
// Fichiers : téléversement en flux vers le disque et service de fichiers. La fabrique reçoit config.uploads.
export {
    createFileService,
    type FileService,
    type FileServiceOptions,
} from "./files/file-service.ts";
export type { FileRule, FileRules, UploadedFile } from "./files/upload.ts";
export type { ServeOptions } from "./files/serve.ts";
export type { Size } from "./files/size.ts";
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
