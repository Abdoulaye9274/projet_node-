import { conditionToSql, type Condition } from "./conditions.ts";
import { QueryBuilderError, QueryResultError } from "./query-errors.ts";
import { columnSql, type Column, type ColumnTypes, type Table, type ValueOf } from "./schema.ts";
import { concat, identifier, joinSql, renderSql, sqlText, sqlValue, type RenderedSql, type SqlFragment } from "./sql.ts";

/** Les colonnes renvoyées par une requête : chaque clé devient le nom d'un champ dans les lignes du résultat. */
export type Selection = Readonly<Record<string, Column<unknown>>>;

/** Le type d'une ligne de résultat, déduit de la sélection : `{ id: Column<number> }` donne `{ id: number }`. */
export type Row<S extends Selection> = { readonly [K in keyof S]: ValueOf<S[K]["type"]> };

export type SortDirection = "asc" | "desc";

/**
 * Une requête SELECT en construction. Elle est immuable : chaque méthode renvoie une nouvelle requête
 * et laisse l'originale intacte, ce qui permet de partir d'une base commune et d'ajouter des filtres au cas par cas.
 */
export type SelectQuery<S extends Selection> = {
    /** Remplace les colonnes renvoyées. Les clés de `selection` deviennent les noms des champs du résultat. */
    select<N extends Selection>(selection: N): SelectQuery<N>;
    /** Ajoute une condition. Plusieurs appels se combinent avec AND. */
    where(condition: Condition): SelectQuery<S>;
    /** Ajoute un critère de tri, après ceux déjà présents. */
    orderBy(column: Column<unknown>, direction?: SortDirection): SelectQuery<S>;
    /** Nombre maximum de lignes renvoyées. */
    limit(count: number): SelectQuery<S>;
    /** Nombre de lignes à sauter avant la première ligne renvoyée. */
    offset(count: number): SelectQuery<S>;
    /** Le SQL de la requête, avec ses valeurs liées à part. */
    toSql(): RenderedSql;
    /** Vérifie une ligne renvoyée par la base et la convertit en objet typé. Lève une QueryResultError sinon. */
    parseRow(row: unknown): Row<S>;
};

type Ordering = {
    readonly column: Column<unknown>;
    readonly direction: SortDirection;
};

// Tout ce qui décrit la requête. Jamais modifié : chaque méthode en crée une copie.
type SelectState<S extends Selection> = {
    readonly table: string;
    readonly selection: S;
    readonly conditions: readonly Condition[];
    readonly ordering: readonly Ordering[];
    readonly limit: number | undefined;
    readonly offset: number | undefined;
};

/** Commence une requête SELECT sur `table`. Sans appel à `select`, toutes les colonnes déclarées sont renvoyées. */
export function from<C extends ColumnTypes>(table: Table<C>): SelectQuery<Table<C>["columns"]> {
    return selectQuery({
        table: table.name,
        selection: table.columns,
        conditions: [],
        ordering: [],
        limit: undefined,
        offset: undefined,
    });
}

function selectQuery<S extends Selection>(state: SelectState<S>): SelectQuery<S> {
    return {
        select: <N extends Selection>(selection: N) => {
            if (Object.keys(selection).length === 0) {
                throw new QueryBuilderError("select doit recevoir au moins une colonne.");
            }
            return selectQuery({ ...state, selection });
        },
        where: (condition) => selectQuery({ ...state, conditions: [...state.conditions, condition] }),
        orderBy: (column, direction = "asc") =>
            selectQuery({ ...state, ordering: [...state.ordering, { column, direction }] }),
        limit: (count) => selectQuery({ ...state, limit: checkCount("limit", count) }),
        offset: (count) => selectQuery({ ...state, offset: checkCount("offset", count) }),
        toSql: () => renderSql(selectSql(state)),
        parseRow: (row) => parseRow(state.selection, row),
    };
}

function selectSql<S extends Selection>(state: SelectState<S>): SqlFragment {
    const columns = Object.entries(state.selection).map(([alias, column]) =>
        concat(columnSql(column), sqlText(" AS "), identifier(alias)),
    );

    return concat(
        sqlText("SELECT "),
        joinSql(columns, ", "),
        sqlText(" FROM "),
        identifier(state.table),
        whereSql(state.conditions),
        orderBySql(state.ordering),
        // LIMIT et OFFSET sont eux aussi des paramètres liés : la taille de page vient souvent du client.
        state.limit === undefined ? [] : concat(sqlText(" LIMIT "), sqlValue(state.limit)),
        state.offset === undefined ? [] : concat(sqlText(" OFFSET "), sqlValue(state.offset)),
    );
}

function whereSql(conditions: readonly Condition[]): SqlFragment {
    if (conditions.length === 0) {
        return [];
    }

    // Les conditions composées portent leurs parenthèses : les joindre par AND ne change pas leur sens.
    return concat(sqlText(" WHERE "), joinSql(conditions.map(conditionToSql), " AND "));
}

function orderBySql(ordering: readonly Ordering[]): SqlFragment {
    if (ordering.length === 0) {
        return [];
    }

    // Le sens du tri est choisi ici parmi deux textes fixes : la valeur reçue n'est jamais recopiée dans le SQL.
    const criteria = ordering.map(({ column, direction }) =>
        concat(columnSql(column), sqlText(direction === "desc" ? " DESC" : " ASC")),
    );

    return concat(sqlText(" ORDER BY "), joinSql(criteria, ", "));
}

function checkCount(clause: "limit" | "offset", count: number): number {
    if (!Number.isInteger(count) || count < 0) {
        throw new QueryBuilderError(`${clause} doit être un entier positif ou nul.`);
    }

    return count;
}

function parseRow<S extends Selection>(selection: S, row: unknown): Row<S> {
    if (!isRecord(row)) {
        throw new QueryResultError("La base a renvoyé une ligne qui n'est pas un objet.");
    }

    const parsed: Record<string, unknown> = {};

    for (const [alias, column] of Object.entries(selection)) {
        if (!(alias in row)) {
            throw new QueryResultError(`La colonne « ${alias} » est absente du résultat.`);
        }

        const value = row[alias];

        if (!column.type.check(value)) {
            throw new QueryResultError(`La colonne « ${alias} » devrait contenir ${column.type.description}.`);
        }

        parsed[alias] = value;
    }

    // Conversion forcée : chaque champ de la sélection vient d'être vérifié par le type de sa colonne,
    // mais TypeScript ne peut pas suivre cette vérification champ par champ dans une boucle.
    return parsed as Row<S>;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
    return typeof value === "object" && value !== null;
}
