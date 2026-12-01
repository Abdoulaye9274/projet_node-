import { columnSql, integer, nullable, type Column, type ColumnType } from "./schema.ts";
import { concat, sqlText, type SqlFragment } from "./sql.ts";

type AggregateFunction = "count" | "sum" | "avg" | "min" | "max";

/**
 * Un calcul sur un groupe de lignes : nombre, somme, moyenne, minimum ou maximum.
 * Comme une colonne, un agrégat a un type, qui sert à vérifier la valeur renvoyée par la base.
 */
export type Aggregate<T> = {
    readonly kind: "aggregate";
    readonly fn: AggregateFunction;
    /** La colonne agrégée ; absente pour `COUNT(*)`. */
    readonly column: Column<unknown> | undefined;
    readonly distinct: boolean;
    readonly type: ColumnType<T>;
};

/** Ce qu'une requête peut sélectionner ou trier : une colonne, ou un agrégat. */
export type Expression<T> = Column<T> | Aggregate<T>;

// Le texte SQL de chaque fonction vient de cette table, jamais de l'appelant.
const SQL_FUNCTIONS: Readonly<Record<AggregateFunction, string>> = {
    count: "COUNT",
    sum: "SUM",
    avg: "AVG",
    min: "MIN",
    max: "MAX",
};

// COUNT renvoie un `bigint`, SUM et AVG un `bigint` ou un `numeric` : pg transmet ces types en texte,
// pour ne pas perdre de précision. On les convertit en SQL pour recevoir directement un nombre JavaScript.
// MIN et MAX gardent le type de la colonne.
const RESULT_CASTS: Readonly<Record<AggregateFunction, string | undefined>> = {
    count: "integer",
    sum: "double precision",
    avg: "double precision",
    min: undefined,
    max: undefined,
};

// Un `double precision` arrive en nombre JavaScript, pas forcément entier.
const NUMBER: ColumnType<number> = {
    description: "un nombre",
    check: (value): value is number => typeof value === "number",
};

/** `COUNT(*)` : le nombre de lignes. */
export function countAll(): Aggregate<number> {
    return aggregate("count", undefined, false, integer());
}

/** `COUNT(colonne)` : le nombre de valeurs non nulles. */
export function count(column: Column<unknown>): Aggregate<number> {
    return aggregate("count", column, false, integer());
}

/**
 * `COUNT(DISTINCT colonne)` : le nombre de valeurs différentes.
 * Indispensable avec plusieurs jointures : joindre les étapes puis les commentaires d'un carnet
 * multiplie les lignes, et un simple `count` compterait chaque étape autant de fois qu'il y a de commentaires.
 */
export function countDistinct(column: Column<unknown>): Aggregate<number> {
    return aggregate("count", column, true, integer());
}

/** `SUM(colonne)`. Vaut null quand il n'y a aucune valeur à additionner. */
export function sum(column: Column<number | null>): Aggregate<number | null> {
    return aggregate("sum", column, false, nullable(NUMBER));
}

/** `AVG(colonne)`. Vaut null quand il n'y a aucune valeur. */
export function avg(column: Column<number | null>): Aggregate<number | null> {
    return aggregate("avg", column, false, nullable(NUMBER));
}

/** `MIN(colonne)`, du même type que la colonne. Vaut null quand il n'y a aucune valeur. */
export function min<T>(column: Column<T>): Aggregate<T | null> {
    return aggregate("min", column, false, nullable(column.type));
}

/** `MAX(colonne)`, du même type que la colonne. Vaut null quand il n'y a aucune valeur. */
export function max<T>(column: Column<T>): Aggregate<T | null> {
    return aggregate("max", column, false, nullable(column.type));
}

/** Le SQL d'une colonne ou d'un agrégat. */
export function expressionSql(expression: Expression<unknown>): SqlFragment {
    if (expression.kind === "column") {
        return columnSql(expression);
    }

    const argument =
        expression.column === undefined
            ? sqlText("*")
            : concat(expression.distinct ? sqlText("DISTINCT ") : [], columnSql(expression.column));
    const call = concat(sqlText(`${SQL_FUNCTIONS[expression.fn]}(`), argument, sqlText(")"));
    const cast = RESULT_CASTS[expression.fn];

    return cast === undefined ? call : concat(sqlText("CAST("), call, sqlText(` AS ${cast})`));
}

function aggregate<T>(
    fn: AggregateFunction,
    column: Column<unknown> | undefined,
    distinct: boolean,
    type: ColumnType<T>,
): Aggregate<T> {
    return { kind: "aggregate", fn, column, distinct, type };
}
