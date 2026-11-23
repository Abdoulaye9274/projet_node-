export const FRAMEWORK_VERSION: string = "0.1.0";
export { startServer, stopServer } from "./kernel.ts";

// Base de données. `compileQuery` n'est volontairement pas exportée : seul le Query Builder fabrique des requêtes.
export { parseDatabaseConfig, type DatabaseConfig, type DatabaseEnv } from "./orm/database-config.ts";
export {
    openDatabase,
    closeDatabase,
    type Database,
    type QueryExecutor,
    type QueryResult,
} from "./orm/database.ts";
export type { CompiledQuery } from "./orm/compiled-query.ts";
export { DatabaseConfigError, DatabaseError } from "./orm/errors.ts";