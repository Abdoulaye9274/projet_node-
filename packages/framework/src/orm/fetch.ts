import { compileQuery } from "./compiled-query.ts";
import type { QueryExecutor } from "./database.ts";
import type { Row, Selection, SelectQuery } from "./query-builder.ts";

/**
 * Exécute une requête SELECT et renvoie ses lignes, vérifiées et typées d'après le schéma.
 * `executor` est la base (`openDatabase`) ou la transaction en cours (`database.transaction`).
 */
export async function fetchAll<S extends Selection>(
    executor: QueryExecutor,
    query: SelectQuery<S>,
): Promise<Row<S>[]> {
    const { text, values } = query.toSql();
    const result = await executor.execute(compileQuery(text, values));

    return result.rows.map((row) => query.parseRow(row));
}

/** Renvoie la première ligne de la requête, ou `undefined` si elle n'en renvoie aucune. */
export async function fetchFirst<S extends Selection>(
    executor: QueryExecutor,
    query: SelectQuery<S>,
): Promise<Row<S> | undefined> {
    const [first] = await fetchAll(executor, query.limit(1));

    return first;
}
