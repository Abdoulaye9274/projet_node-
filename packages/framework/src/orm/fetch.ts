import { compileQuery } from "./compiled-query.ts";
import type { QueryExecutor } from "./database.ts";
import type { ReadQuery, Row, Selection, SelectQuery } from "./query-builder.ts";
import type { WriteQuery } from "./write-queries.ts";

/**
 * Exécute une requête et renvoie ses lignes, vérifiées et typées d'après le schéma.
 * `executor` est la base (`openDatabase`) ou la transaction en cours (`database.transaction`).
 */
export async function fetchAll<R>(executor: QueryExecutor, query: ReadQuery<R>): Promise<R[]> {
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

/**
 * Le nombre total de lignes de la requête, sans tenir compte du tri, de `limit` ni d'`offset` :
 * à renvoyer avec une page de résultats pour que le client puisse afficher la pagination.
 */
export async function fetchTotal<S extends Selection>(executor: QueryExecutor, query: SelectQuery<S>): Promise<number> {
    const [row] = await fetchAll(executor, query.total());

    // COUNT(*) renvoie toujours une ligne ; s'il n'y en a pas, il n'y a rien à compter.
    return row?.total ?? 0;
}

/**
 * Exécute une requête d'écriture (`insertInto`, `update`, `deleteFrom`) et renvoie le nombre de lignes touchées.
 * Avec une condition sur l'auteur, 0 veut dire que la ligne n'existe pas ou n'appartient pas à cet utilisateur.
 */
export async function run(executor: QueryExecutor, query: WriteQuery): Promise<number> {
    const { text, values } = query.toSql();
    const result = await executor.execute(compileQuery(text, values));

    return result.rowCount;
}
