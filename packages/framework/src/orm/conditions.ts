import { columnSql, type Column } from "./schema.ts";
import { concat, joinSql, sqlText, sqlValue, type SqlFragment } from "./sql.ts";

type ComparisonOperator = "eq" | "ne" | "lt" | "lte" | "gt" | "gte" | "like" | "ilike";

// Le texte SQL de chaque opérateur vient de cette table, jamais de l'appelant.
const SQL_OPERATORS: Readonly<Record<ComparisonOperator, string>> = {
    eq: "=",
    ne: "<>",
    lt: "<",
    lte: "<=",
    gt: ">",
    gte: ">=",
    like: "LIKE",
    ilike: "ILIKE",
};

/**
 * Une condition de filtrage (WHERE). C'est une simple donnée qui décrit le filtre ; le SQL n'est produit
 * qu'au rendu, par `conditionToSql`, où les colonnes deviennent des identifiants vérifiés
 * et les valeurs des paramètres liés.
 */
export type Condition =
    | {
          readonly kind: "comparison";
          readonly column: Column<unknown>;
          readonly operator: ComparisonOperator;
          readonly value: unknown;
      }
    | { readonly kind: "columnsEqual"; readonly left: Column<unknown>; readonly right: Column<unknown> }
    | { readonly kind: "isNull"; readonly column: Column<unknown> }
    | { readonly kind: "isNotNull"; readonly column: Column<unknown> }
    | { readonly kind: "in"; readonly column: Column<unknown>; readonly values: readonly unknown[] }
    | {
          readonly kind: "fullTextSearch";
          readonly columns: readonly Column<string | null>[];
          readonly search: string;
      }
    | { readonly kind: "and"; readonly conditions: readonly Condition[] }
    | { readonly kind: "or"; readonly conditions: readonly Condition[] };

// Dans les signatures ci-dessous :
// - `NoInfer` : le type attendu est déduit de la colonne seule, puis imposé à la valeur ;
// - `NonNullable` : `colonne = NULL` n'est jamais vrai en SQL, il faut utiliser `isNull`.

/** `colonne = valeur` */
export function eq<T>(column: Column<T>, value: NoInfer<NonNullable<T>>): Condition {
    return compare(column, "eq", value);
}

/** `colonne <> valeur` */
export function ne<T>(column: Column<T>, value: NoInfer<NonNullable<T>>): Condition {
    return compare(column, "ne", value);
}

/** `colonne < valeur` */
export function lt<T>(column: Column<T>, value: NoInfer<NonNullable<T>>): Condition {
    return compare(column, "lt", value);
}

/** `colonne <= valeur` */
export function lte<T>(column: Column<T>, value: NoInfer<NonNullable<T>>): Condition {
    return compare(column, "lte", value);
}

/** `colonne > valeur` */
export function gt<T>(column: Column<T>, value: NoInfer<NonNullable<T>>): Condition {
    return compare(column, "gt", value);
}

/** `colonne >= valeur` */
export function gte<T>(column: Column<T>, value: NoInfer<NonNullable<T>>): Condition {
    return compare(column, "gte", value);
}

/**
 * `colonne1 = colonne2` : compare deux colonnes entre elles, typiquement dans le ON d'une jointure,
 * par exemple `eqColumn(steps.columns.journey_id, journeys.columns.id)`. Les deux colonnes doivent avoir
 * le même type ; l'une ou l'autre peut accepter null.
 */
export function eqColumn<T>(left: Column<T>, right: Column<NoInfer<NonNullable<T>> | null>): Condition {
    return { kind: "columnsEqual", left, right };
}

/** `colonne LIKE motif`, sensible à la casse. Dans le motif, `%` et `_` sont des jokers. */
export function like(column: Column<string | null>, pattern: string): Condition {
    return compare(column, "like", pattern);
}

/** Comme `like`, sans tenir compte de la casse. */
export function ilike(column: Column<string | null>, pattern: string): Condition {
    return compare(column, "ilike", pattern);
}

/**
 * Vraie si la colonne contient `search`, sans tenir compte de la casse.
 * Les `%` et `_` de `search` sont cherchés tels quels : ce ne sont pas des jokers.
 */
export function contains(column: Column<string | null>, search: string): Condition {
    return compare(column, "ilike", `%${escapeLikePattern(search)}%`);
}

/** Recherche plein texte PostgreSQL en français, sur un ou plusieurs champs, y compris nullables. */
export function fullTextSearch(columns: readonly Column<string | null>[], search: string): Condition {
    return { kind: "fullTextSearch", columns: [...columns], search };
}

/** `colonne IS NULL` */
export function isNull(column: Column<unknown>): Condition {
    return { kind: "isNull", column };
}

/** `colonne IS NOT NULL` */
export function isNotNull(column: Column<unknown>): Condition {
    return { kind: "isNotNull", column };
}

/** `colonne IN (valeur1, valeur2…)`. Une liste vide ne correspond à aucune ligne. */
export function inList<T>(column: Column<T>, values: readonly NoInfer<NonNullable<T>>[]): Condition {
    // On copie les valeurs : modifier le tableau d'origine après coup ne change pas la condition.
    return { kind: "in", column, values: [...values] };
}

/** Vraie si toutes les conditions le sont. Sans aucune condition, toujours vraie. */
export function and(...conditions: readonly Condition[]): Condition {
    return { kind: "and", conditions };
}

/** Vraie si au moins une des conditions l'est. Sans aucune condition, toujours fausse. */
export function or(...conditions: readonly Condition[]): Condition {
    return { kind: "or", conditions };
}

/** Le SQL d'une condition. Le texte vient du Query Builder ; les valeurs restent des paramètres liés. */
export function conditionToSql(condition: Condition): SqlFragment {
    switch (condition.kind) {
        case "comparison":
            return concat(
                columnSql(condition.column),
                sqlText(` ${SQL_OPERATORS[condition.operator]} `),
                sqlValue(condition.value),
            );
        case "columnsEqual":
            return concat(columnSql(condition.left), sqlText(" = "), columnSql(condition.right));
        case "isNull":
            return concat(columnSql(condition.column), sqlText(" IS NULL"));
        case "isNotNull":
            return concat(columnSql(condition.column), sqlText(" IS NOT NULL"));
        case "in":
            return inListSql(condition.column, condition.values);
        case "fullTextSearch":
            if (condition.columns.length === 0) {
                return sqlText("FALSE");
            }

            return concat(
                sqlText("to_tsvector('french', "),
                joinSql(
                    condition.columns.map((column) =>
                        concat(sqlText("COALESCE("), columnSql(column), sqlText(", '')"))),
                    " || ' ' || ",
                ),
                sqlText(") @@ plainto_tsquery('french', "),
                sqlValue(condition.search),
                sqlText(")"),
            );
        case "and":
            return groupSql(condition.conditions, " AND ", "TRUE");
        case "or":
            return groupSql(condition.conditions, " OR ", "FALSE");
    }
}

function compare(column: Column<unknown>, operator: ComparisonOperator, value: unknown): Condition {
    return { kind: "comparison", column, operator, value };
}

function inListSql(column: Column<unknown>, values: readonly unknown[]): SqlFragment {
    // `IN ()` est une erreur de syntaxe en SQL : une liste vide donne directement FALSE.
    if (values.length === 0) {
        return sqlText("FALSE");
    }

    return concat(columnSql(column), sqlText(" IN ("), joinSql(values.map(sqlValue), ", "), sqlText(")"));
}

// Une condition composée porte toujours ses propres parenthèses : elle garde son sens quelle que soit sa place.
function groupSql(conditions: readonly Condition[], separator: string, whenEmpty: string): SqlFragment {
    if (conditions.length === 0) {
        return sqlText(whenEmpty);
    }

    return concat(sqlText("("), joinSql(conditions.map(conditionToSql), separator), sqlText(")"));
}

// Dans un motif LIKE, PostgreSQL utilise `\` comme caractère d'échappement par défaut : `\%` cherche un vrai « % ».
function escapeLikePattern(search: string): string {
    return search.replace(/[\\%_]/g, "\\$&");
}
