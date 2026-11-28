import { Pool, type PoolClient } from "pg";
import type { CompiledQuery } from "./compiled-query.ts";
import type { DatabaseConfig } from "./database-config.ts";
import { DatabaseError } from "./errors.ts";

/**
 * Résultat d'une requête. Les lignes sont typées `unknown` : ce qui vient de la base
 * est une donnée extérieure, à vérifier avant usage (§2.11 du sujet).
 */
export type QueryResult = {
    readonly rows: readonly unknown[];
    readonly rowCount: number;
};

/** Ce qui sait exécuter une requête compilée : la base elle-même, ou une transaction en cours. */
export type QueryExecutor = {
    execute(query: CompiledQuery): Promise<QueryResult>;
};

export type Database = QueryExecutor & {
    /**
     * Exécute `work` dans une transaction, sur une connexion réservée.
     * COMMIT si `work` réussit ; ROLLBACK puis relance de l'erreur sinon.
     */
    transaction<T>(work: (transaction: QueryExecutor) => Promise<T>): Promise<T>;
};

// Ce dont on a besoin de `Pool` et de `PoolClient` : les deux savent exécuter une requête.
type Queryable = {
    query(text: string, values: unknown[]): Promise<{ rows: unknown[]; rowCount: number | null }>;
};

// Le pool reste privé à ce module : l'application ne peut pas s'en servir pour envoyer du SQL brut.
const pools = new WeakMap<Database, Pool>();

/**
 * Ouvre le pool de connexions et vérifie que la base répond.
 * Échoue dès le démarrage si la base est injoignable, plutôt qu'à la première requête HTTP.
 */
export async function openDatabase(config: DatabaseConfig): Promise<Database> {
    const pool = new Pool({
        connectionString: config.connectionString,
        max: config.poolMax,
        connectionTimeoutMillis: config.connectionTimeoutMs,
    });

    // Sans écouteur, une connexion inactive coupée par PostgreSQL ferait planter le processus.
    // Le pool retire de lui-même la connexion cassée ; on se contente de le signaler.
    pool.on("error", (error) => {
        console.error("[database] Une connexion inactive a été perdue :", error.message);
    });

    try {
        await pool.query("SELECT 1");
    } catch (error) {
        await pool.end();
        throw new DatabaseError(
            "Impossible de se connecter à la base de données (vérifier DATABASE_URL et que PostgreSQL est démarré).",
            error,
        );
    }

    const database: Database = {
        execute: (query) => run(pool, query.text, query.values),
        transaction: (work) => runTransaction(pool, work),
    };

    pools.set(database, pool);

    return database;
}

/**
 * Ferme toutes les connexions, pour l'arrêt propre de l'application.
 * Peut être appelée plusieurs fois (par exemple sur SIGINT puis SIGTERM) sans erreur.
 */
export async function closeDatabase(database: Database): Promise<void> {
    const pool = pools.get(database);

    if (pool === undefined) {
        return;
    }

    pools.delete(database);
    await pool.end();
}

async function run(target: Queryable, text: string, values: readonly unknown[]): Promise<QueryResult> {
    try {
        const result = await target.query(text, [...values]);

        // pg renvoie `null` pour les commandes qui ne comptent pas de lignes.
        return { rows: result.rows, rowCount: result.rowCount ?? 0 };
    } catch (error) {
        throw new DatabaseError("La requête SQL a échoué.", error);
    }
}

async function runTransaction<T>(pool: Pool, work: (transaction: QueryExecutor) => Promise<T>): Promise<T> {
    const client = await connectClient(pool);
    let destroyClient = false;

    try {
        await run(client, "BEGIN", []);
        const result = await work({ execute: (query) => run(client, query.text, query.values) });
        await run(client, "COMMIT", []);

        return result;
    } catch (error) {
        // Si même le ROLLBACK échoue, la connexion est dans un état inconnu :
        // on la détruit au lieu de la rendre au pool.
        destroyClient = !(await rollback(client));
        throw error;
    } finally {
        client.release(destroyClient);
    }
}

async function connectClient(pool: Pool): Promise<PoolClient> {
    try {
        return await pool.connect();
    } catch (error) {
        throw new DatabaseError("Impossible d'obtenir une connexion à la base de données.", error);
    }
}

// L'erreur du ROLLBACK est volontairement ignorée : c'est l'erreur d'origine qui est relancée.
async function rollback(client: PoolClient): Promise<boolean> {
    try {
        await client.query("ROLLBACK");
        return true;
    } catch {
        return false;
    }
}
