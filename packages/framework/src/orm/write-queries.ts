import type { Condition } from "./conditions.ts";
import { parseRow, selectionSql, whereSql, type ReadQuery, type Row } from "./query-builder.ts";
import { QueryBuilderError } from "./query-errors.ts";
import type { Column, ColumnTypes, Table, ValueOf } from "./schema.ts";
import { concat, identifier, joinSql, renderSql, sqlText, sqlValue, type RenderedSql, type SqlFragment } from "./sql.ts";

/** Une requête d'écriture, à exécuter avec `run`. */
export type WriteQuery = {
    /** Le SQL de la requête, avec ses valeurs liées à part. */
    toSql(): RenderedSql;
};

/** Les colonnes qu'une écriture peut renvoyer avec `returning`, par exemple `{ id: journeys.columns.id }`. */
export type ColumnSelection = Readonly<Record<string, Column<unknown>>>;

// Une colonne est facultative à l'insertion si elle accepte null, ou si la base lui donne une valeur par défaut.
type OptionalOnInsert<C extends ColumnTypes> = {
    [K in keyof C]: null extends ValueOf<C[K]> ? K : C[K] extends { readonly hasDefault: true } ? K : never;
}[keyof C];

/**
 * La ligne à insérer, une valeur par colonne. Les colonnes obligatoires doivent être données ;
 * celles qui acceptent null ou qui ont une valeur par défaut (`withDefault`) sont facultatives.
 * Une colonne absente ou `undefined` n'est pas écrite : la base y met null ou sa valeur par défaut.
 */
export type InsertValues<C extends ColumnTypes> = {
    readonly [K in Exclude<keyof C, OptionalOnInsert<C>>]: ValueOf<C[K]>;
} & {
    readonly [K in OptionalOnInsert<C>]?: ValueOf<C[K]> | undefined;
};

/** Les colonnes à modifier, toutes facultatives. Une colonne absente ou `undefined` garde sa valeur. */
export type UpdateValues<C extends ColumnTypes> = {
    readonly [K in keyof C]?: ValueOf<C[K]> | undefined;
};

/** Une requête INSERT. Immuable, comme une requête SELECT : chaque méthode renvoie une nouvelle requête. */
export type InsertQuery = WriteQuery & {
    /**
     * N'insère rien, sans erreur, si la ligne viole une contrainte d'unicité (un courriel déjà pris…).
     * `run` renvoie alors 0, et la même requête avec `returning` ne renvoie aucune ligne.
     */
    onConflictDoNothing(): InsertQuery;
    /** Renvoie les colonnes demandées de la ligne insérée, par exemple l'identifiant choisi par la base. */
    returning<N extends ColumnSelection>(selection: N): ReadQuery<Row<N>>;
};

/** Une requête UPDATE. Sans `where`, elle refuse de s'exécuter : elle modifierait toutes les lignes. */
export type UpdateQuery = WriteQuery & {
    /** Choisit les lignes à modifier. Plusieurs appels se combinent avec AND. */
    where(condition: Condition): UpdateQuery;
    /** Renvoie les colonnes demandées de chaque ligne modifiée. */
    returning<N extends ColumnSelection>(selection: N): ReadQuery<Row<N>>;
};

/** Une requête DELETE. Sans `where`, elle refuse de s'exécuter : elle supprimerait toutes les lignes. */
export type DeleteQuery = WriteQuery & {
    /** Choisit les lignes à supprimer. Plusieurs appels se combinent avec AND. */
    where(condition: Condition): DeleteQuery;
    /** Renvoie les colonnes demandées de chaque ligne supprimée. */
    returning<N extends ColumnSelection>(selection: N): ReadQuery<Row<N>>;
};

// Une colonne à écrire et sa valeur, déjà vérifiée.
type Assignment = {
    readonly column: Column<unknown>;
    readonly value: unknown;
};

type InsertState = {
    readonly table: string;
    readonly assignments: readonly Assignment[];
    readonly onConflictDoNothing: boolean;
};

type UpdateState = {
    readonly table: string;
    readonly assignments: readonly Assignment[];
    readonly conditions: readonly Condition[];
};

type DeleteState = {
    readonly table: string;
    readonly conditions: readonly Condition[];
};

/**
 * `INSERT INTO table (colonnes) VALUES (valeurs)` : insère une ligne.
 * Les colonnes et les valeurs sont vérifiées dès cet appel, et chaque valeur devient un paramètre lié.
 */
export function insertInto<C extends ColumnTypes>(table: Table<C>, values: NoInfer<InsertValues<C>>): InsertQuery {
    return insertQuery({ table: table.name, assignments: toAssignments(table, values), onConflictDoNothing: false });
}

/**
 * `UPDATE table SET colonne = valeur… WHERE …` : modifie les colonnes données dans `values`,
 * sur les lignes choisies par `where`. Pour une suppression logique : `update(comments, { deleted_at: new Date() })`.
 */
export function update<C extends ColumnTypes>(table: Table<C>, values: NoInfer<UpdateValues<C>>): UpdateQuery {
    const assignments = toAssignments(table, values);

    if (assignments.length === 0) {
        throw new QueryBuilderError("update doit modifier au moins une colonne.");
    }

    return updateQuery({ table: table.name, assignments, conditions: [] });
}

/** `DELETE FROM table WHERE …` : supprime les lignes choisies par `where`. */
export function deleteFrom(table: Table<ColumnTypes>): DeleteQuery {
    return deleteQuery({ table: table.name, conditions: [] });
}

function insertQuery(state: InsertState): InsertQuery {
    return {
        onConflictDoNothing: () => insertQuery({ ...state, onConflictDoNothing: true }),
        returning: <N extends ColumnSelection>(selection: N) => returningQuery(insertSql(state), selection),
        toSql: () => renderSql(insertSql(state)),
    };
}

function updateQuery(state: UpdateState): UpdateQuery {
    return {
        where: (condition) => updateQuery({ ...state, conditions: [...state.conditions, condition] }),
        returning: <N extends ColumnSelection>(selection: N) => returningQuery(updateSql(state), selection),
        toSql: () => renderSql(updateSql(state)),
    };
}

function deleteQuery(state: DeleteState): DeleteQuery {
    return {
        where: (condition) => deleteQuery({ ...state, conditions: [...state.conditions, condition] }),
        returning: <N extends ColumnSelection>(selection: N) => returningQuery(deleteSql(state), selection),
        toSql: () => renderSql(deleteSql(state)),
    };
}

function insertSql(state: InsertState): SqlFragment {
    const { table, assignments } = state;
    // Dans la liste des colonnes d'un INSERT, PostgreSQL attend des noms sans le nom de la table.
    const columns = assignments.map(({ column }) => identifier(column.name));
    const values = assignments.map(({ value }) => sqlValue(value));

    return concat(
        sqlText("INSERT INTO "),
        identifier(table),
        // Sans aucune colonne, la base remplit toute la ligne avec ses valeurs par défaut.
        assignments.length === 0
            ? sqlText(" DEFAULT VALUES")
            : concat(sqlText(" ("), joinSql(columns, ", "), sqlText(") VALUES ("), joinSql(values, ", "), sqlText(")")),
        state.onConflictDoNothing ? sqlText(" ON CONFLICT DO NOTHING") : [],
    );
}

function updateSql(state: UpdateState): SqlFragment {
    // Comme pour l'INSERT, la colonne modifiée s'écrit sans le nom de la table.
    const changes = state.assignments.map(({ column, value }) =>
        concat(identifier(column.name), sqlText(" = "), sqlValue(value)),
    );

    return concat(
        sqlText("UPDATE "),
        identifier(state.table),
        sqlText(" SET "),
        joinSql(changes, ", "),
        requiredWhereSql("update", state.table, state.conditions),
    );
}

function deleteSql(state: DeleteState): SqlFragment {
    return concat(
        sqlText("DELETE FROM "),
        identifier(state.table),
        requiredWhereSql("deleteFrom", state.table, state.conditions),
    );
}

// Un UPDATE ou un DELETE sans WHERE vise toutes les lignes de la table : c'est presque toujours un oubli.
// Pour le vouloir vraiment, `where(and())` (toujours vraie) le dit explicitement.
function requiredWhereSql(
    command: "update" | "deleteFrom",
    table: string,
    conditions: readonly Condition[],
): SqlFragment {
    if (conditions.length === 0) {
        throw new QueryBuilderError(
            `${command} sans where viserait toutes les lignes de « ${table} » : ajouter where(...), ou where(and()) pour toutes les viser volontairement.`,
        );
    }

    return whereSql(conditions);
}

function returningQuery<N extends ColumnSelection>(query: SqlFragment, selection: N): ReadQuery<Row<N>> {
    if (Object.keys(selection).length === 0) {
        throw new QueryBuilderError("returning doit recevoir au moins une colonne.");
    }

    return {
        toSql: () => renderSql(concat(query, sqlText(" RETURNING "), selectionSql(selection))),
        parseRow: (row) => parseRow(selection, row),
    };
}

/**
 * Vérifie les valeurs à écrire et les associe à leur colonne. Les noms viennent des clés de `values` :
 * seuls ceux qui sont déclarés dans la table sont acceptés, et chaque valeur doit avoir le type de sa colonne.
 * Le résultat est une copie : modifier `values` après coup ne change pas la requête.
 */
function toAssignments(table: Table<ColumnTypes>, values: Readonly<Record<string, unknown>>): readonly Assignment[] {
    const assignments: Assignment[] = [];

    for (const [name, value] of Object.entries(values)) {
        // `undefined` veut dire « colonne non renseignée » : elle n'est pas écrite.
        if (value === undefined) {
            continue;
        }

        // `Object.hasOwn` et non `table.columns[name]` seul : « toString » ou « constructor » existent sur
        // tout objet JavaScript, sans être des colonnes.
        const column = Object.hasOwn(table.columns, name) ? table.columns[name] : undefined;

        if (column === undefined) {
            throw new QueryBuilderError(`La table « ${table.name} » n'a pas de colonne « ${name} ».`);
        }

        // Le message nomme la colonne, jamais la valeur, qui peut être une donnée personnelle.
        if (!column.type.check(value)) {
            throw new QueryBuilderError(`La colonne « ${name} » doit recevoir ${column.type.description}.`);
        }

        assignments.push({ column, value });
    }

    return assignments;
}
