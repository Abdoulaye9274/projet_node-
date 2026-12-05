import { conditionToSql, type Condition } from "./conditions.ts";
import { countAll, expressionSql, type Expression } from "./expressions.ts";
import { QueryBuilderError, QueryResultError } from "./query-errors.ts";
import { columnSql, type Column, type ColumnTypes, type Table, type ValueOf } from "./schema.ts";
import { concat, identifier, joinSql, renderSql, sqlText, sqlValue, type RenderedSql, type SqlFragment } from "./sql.ts";

/**
 * Ce que renvoie une requête : chaque clé devient le nom d'un champ dans les lignes du résultat,
 * et sa valeur est une colonne ou un agrégat.
 */
export type Selection = Readonly<Record<string, Expression<unknown>>>;

/** Le type d'une ligne de résultat, déduit de la sélection : `{ id: Column<number> }` donne `{ id: number }`. */
export type Row<S extends Selection> = { readonly [K in keyof S]: ValueOf<S[K]["type"]> };

export type SortDirection = "asc" | "desc";

/** Une requête prête à être lue : son SQL, et de quoi vérifier et typer chacune de ses lignes. */
export type ReadQuery<R> = {
    /** Le SQL de la requête, avec ses valeurs liées à part. */
    toSql(): RenderedSql;
    /** Vérifie une ligne renvoyée par la base et la convertit en objet typé. Lève une QueryResultError sinon. */
    parseRow(row: unknown): R;
};

/**
 * Une requête SELECT en construction. Elle est immuable : chaque méthode renvoie une nouvelle requête
 * et laisse l'originale intacte, ce qui permet de partir d'une base commune et d'ajouter des filtres au cas par cas.
 */
export type SelectQuery<S extends Selection> = ReadQuery<Row<S>> & {
    /** Remplace ce que renvoie la requête. Les clés de `selection` deviennent les noms des champs du résultat. */
    select<N extends Selection>(selection: N): SelectQuery<N>;
    /** Jointure interne : ne garde que les lignes qui ont une correspondance dans `table`. */
    innerJoin(table: Table<ColumnTypes>, on: Condition): SelectQuery<S>;
    /**
     * Jointure externe gauche : garde toutes les lignes, même sans correspondance dans `table`.
     * Les colonnes de `table` valent alors null : les sélectionner avec `orNull(...)`.
     */
    leftJoin(table: Table<ColumnTypes>, on: Condition): SelectQuery<S>;
    /** Ajoute une condition. Plusieurs appels se combinent avec AND. */
    where(condition: Condition): SelectQuery<S>;
    /** Regroupe les lignes qui ont les mêmes valeurs dans ces colonnes, pour calculer des agrégats par groupe. */
    groupBy(...columns: readonly Column<unknown>[]): SelectQuery<S>;
    /** Ajoute un critère de tri (une colonne ou un agrégat), après ceux déjà présents. */
    orderBy(expression: Expression<unknown>, direction?: SortDirection): SelectQuery<S>;
    /** Nombre maximum de lignes renvoyées. */
    limit(count: number): SelectQuery<S>;
    /** Nombre de lignes à sauter avant la première ligne renvoyée. */
    offset(count: number): SelectQuery<S>;
    /**
     * Une requête qui compte toutes les lignes de celle-ci, sans tenir compte du tri, de `limit` ni d'`offset` :
     * le nombre total de résultats à renvoyer avec une page.
     */
    total(): ReadQuery<{ readonly total: number }>;
};

type JoinKind = "inner" | "left";

// Le texte SQL de chaque jointure vient de cette table, jamais de l'appelant.
const SQL_JOINS: Readonly<Record<JoinKind, string>> = {
    inner: " INNER JOIN ",
    left: " LEFT JOIN ",
};

type Join = {
    readonly kind: JoinKind;
    readonly table: string;
    readonly on: Condition;
};

type Ordering = {
    readonly expression: Expression<unknown>;
    readonly direction: SortDirection;
};

// Tout ce qui décrit la requête. Jamais modifié : chaque méthode en crée une copie.
type SelectState<S extends Selection> = {
    readonly table: string;
    readonly selection: S;
    readonly joins: readonly Join[];
    readonly conditions: readonly Condition[];
    readonly grouping: readonly Column<unknown>[];
    readonly ordering: readonly Ordering[];
    readonly limit: number | undefined;
    readonly offset: number | undefined;
};

/** Commence une requête SELECT sur `table`. Sans appel à `select`, toutes les colonnes déclarées sont renvoyées. */
export function from<C extends ColumnTypes>(table: Table<C>): SelectQuery<Table<C>["columns"]> {
    return selectQuery({
        table: table.name,
        selection: table.columns,
        joins: [],
        conditions: [],
        grouping: [],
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
        innerJoin: (table, on) => selectQuery({ ...state, joins: [...state.joins, { kind: "inner", table: table.name, on }] }),
        leftJoin: (table, on) => selectQuery({ ...state, joins: [...state.joins, { kind: "left", table: table.name, on }] }),
        where: (condition) => selectQuery({ ...state, conditions: [...state.conditions, condition] }),
        groupBy: (...columns) => selectQuery({ ...state, grouping: [...state.grouping, ...columns] }),
        orderBy: (expression, direction = "asc") =>
            selectQuery({ ...state, ordering: [...state.ordering, { expression, direction }] }),
        limit: (count) => selectQuery({ ...state, limit: checkCount("limit", count) }),
        offset: (count) => selectQuery({ ...state, offset: checkCount("offset", count) }),
        toSql: () => renderSql(selectSql(state)),
        parseRow: (row) => parseRow(state.selection, row),
        total: () => totalQuery(state),
    };
}

function totalQuery<S extends Selection>(state: SelectState<S>): ReadQuery<{ readonly total: number }> {
    // Le tri et la pagination ne changent pas le nombre de lignes : on les retire de la requête comptée.
    const counted: SelectState<S> = { ...state, ordering: [], limit: undefined, offset: undefined };
    const selection = { total: countAll() };

    return {
        // La requête d'origine devient une sous-requête. Avec un GROUP BY, un simple COUNT(*) compterait
        // les lignes de chaque groupe ; ici, on compte bien les lignes que la requête renvoie.
        toSql: () =>
            renderSql(
                concat(
                    sqlText("SELECT "),
                    selectionSql(selection),
                    sqlText(" FROM ("),
                    selectSql(counted),
                    sqlText(") AS "),
                    identifier("counted"),
                ),
            ),
        parseRow: (row) => parseRow(selection, row),
    };
}

function selectSql<S extends Selection>(state: SelectState<S>): SqlFragment {
    return concat(
        sqlText("SELECT "),
        selectionSql(state.selection),
        sqlText(" FROM "),
        identifier(state.table),
        joinsSql(state.joins),
        whereSql(state.conditions),
        groupBySql(state.grouping),
        orderBySql(state.ordering),
        // LIMIT et OFFSET sont eux aussi des paramètres liés : la taille de page vient souvent du client.
        state.limit === undefined ? [] : concat(sqlText(" LIMIT "), sqlValue(state.limit)),
        state.offset === undefined ? [] : concat(sqlText(" OFFSET "), sqlValue(state.offset)),
    );
}

// `selectionSql`, `whereSql` et `parseRow` servent aussi aux requêtes d'écriture (`write-queries.ts`).
// Elles restent internes au framework : `index.ts` ne les exporte pas.

/** Le SQL d'une sélection : `"journeys"."id" AS "id", …`. */
export function selectionSql(selection: Selection): SqlFragment {
    const expressions = Object.entries(selection).map(([alias, expression]) =>
        concat(expressionSql(expression), sqlText(" AS "), identifier(alias)),
    );

    return joinSql(expressions, ", ");
}

function joinsSql(joins: readonly Join[]): SqlFragment {
    return concat(
        ...joins.map(({ kind, table, on }) =>
            concat(sqlText(SQL_JOINS[kind]), identifier(table), sqlText(" ON "), conditionToSql(on)),
        ),
    );
}

/** La clause WHERE : les conditions jointes par AND, ou rien s'il n'y en a aucune. */
export function whereSql(conditions: readonly Condition[]): SqlFragment {
    if (conditions.length === 0) {
        return [];
    }

    // Les conditions composées portent leurs parenthèses : les joindre par AND ne change pas leur sens.
    return concat(sqlText(" WHERE "), joinSql(conditions.map(conditionToSql), " AND "));
}

function groupBySql(grouping: readonly Column<unknown>[]): SqlFragment {
    if (grouping.length === 0) {
        return [];
    }

    return concat(sqlText(" GROUP BY "), joinSql(grouping.map(columnSql), ", "));
}

function orderBySql(ordering: readonly Ordering[]): SqlFragment {
    if (ordering.length === 0) {
        return [];
    }

    // Le sens du tri est choisi ici parmi deux textes fixes : la valeur reçue n'est jamais recopiée dans le SQL.
    const criteria = ordering.map(({ expression, direction }) =>
        concat(expressionSql(expression), sqlText(direction === "desc" ? " DESC" : " ASC")),
    );

    return concat(sqlText(" ORDER BY "), joinSql(criteria, ", "));
}

function checkCount(clause: "limit" | "offset", count: number): number {
    if (!Number.isInteger(count) || count < 0) {
        throw new QueryBuilderError(`${clause} doit être un entier positif ou nul.`);
    }

    return count;
}

/** Vérifie une ligne renvoyée par la base d'après la sélection, et la convertit en objet typé. */
export function parseRow<S extends Selection>(selection: S, row: unknown): Row<S> {
    if (!isRecord(row)) {
        throw new QueryResultError("La base a renvoyé une ligne qui n'est pas un objet.");
    }

    const parsed: Record<string, unknown> = {};

    for (const [alias, expression] of Object.entries(selection)) {
        if (!(alias in row)) {
            throw new QueryResultError(`La colonne « ${alias} » est absente du résultat.`);
        }

        const value = row[alias];

        if (!expression.type.check(value)) {
            throw new QueryResultError(`La colonne « ${alias} » devrait contenir ${expression.type.description}.`);
        }

        parsed[alias] = value;
    }

    // Conversion forcée : chaque champ de la sélection vient d'être vérifié par son type,
    // mais TypeScript ne peut pas suivre cette vérification champ par champ dans une boucle.
    return parsed as Row<S>;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
    return typeof value === "object" && value !== null;
}
