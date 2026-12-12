import { compileQuery } from "../orm/compiled-query.ts";
import type { QueryExecutor } from "../orm/database.ts";
import { concat, identifier, joinSql, renderSql, sqlText, type SqlFragment } from "../orm/sql.ts";
import { literalSql, type ColumnDefinition, type ColumnState, type LiteralValue, type OnDelete } from "./columns.ts";
import { MigrationError } from "./errors.ts";

/** Les colonnes d'une table à créer : nom → définition. */
export type ColumnDefinitions = Readonly<Record<string, ColumnDefinition<never>>>;

export type CreateTableOptions = {
    /** Clé primaire sur plusieurs colonnes, par exemple `["journey_id", "tag"]`. */
    readonly primaryKey?: readonly string[];
};

export type UniqueOptions = {
    /** Nom de la contrainte ; par défaut `<table>_<colonnes>_key`, comme PostgreSQL. */
    readonly name?: string;
    /**
     * Vérifiée au COMMIT et non à chaque ligne (`DEFERRABLE INITIALLY DEFERRED`). Nécessaire pour échanger
     * deux valeurs dans une transaction, par exemple réordonner des étapes par leur position.
     */
    readonly deferrable?: boolean;
};

export type IndexOptions = {
    /** Nom de l'index ; par défaut `<table>_<colonnes>_idx`. */
    readonly name?: string;
    readonly unique?: boolean;
};

/**
 * Ce que reçoivent `up` et `down` d'une migration. Chaque opération s'exécute aussitôt,
 * dans la transaction de la migration : si l'une échoue, toute la migration est annulée.
 *
 * Les noms de table, de colonne, de contrainte et d'index passent par la même vérification que le Query Builder,
 * et aucune méthode n'accepte de SQL écrit par l'appelant.
 */
export type SchemaEditor = {
    /**
     * La transaction de la migration, pour modifier des données avec le Query Builder :
     * `await run(m.db, update(users, { role: "user" }).where(isNull(users.columns.role)))`.
     */
    readonly db: QueryExecutor;
    createTable(name: string, columns: ColumnDefinitions, options?: CreateTableOptions): Promise<void>;
    dropTable(name: string): Promise<void>;
    renameTable(from: string, to: string): Promise<void>;
    addColumn(table: string, name: string, definition: ColumnDefinition<never>): Promise<void>;
    dropColumn(table: string, name: string): Promise<void>;
    renameColumn(table: string, from: string, to: string): Promise<void>;
    /** Change le type d'une colonne ; les valeurs existantes sont converties par PostgreSQL (`USING colonne::type`). */
    changeColumnType(table: string, name: string, definition: ColumnDefinition<never>): Promise<void>;
    setNotNull(table: string, name: string): Promise<void>;
    dropNotNull(table: string, name: string): Promise<void>;
    setDefault(table: string, name: string, value: LiteralValue): Promise<void>;
    setDefaultNow(table: string, name: string): Promise<void>;
    dropDefault(table: string, name: string): Promise<void>;
    addUnique(table: string, columns: readonly string[], options?: UniqueOptions): Promise<void>;
    dropConstraint(table: string, name: string): Promise<void>;
    createIndex(table: string, columns: readonly string[], options?: IndexOptions): Promise<void>;
    dropIndex(name: string): Promise<void>;
};

const ON_DELETE_SQL: Readonly<Record<OnDelete, string>> = {
    "cascade": "CASCADE",
    "restrict": "RESTRICT",
    "set null": "SET NULL",
    "no action": "NO ACTION",
};

/** Les opérations de schéma, exécutées sur `executor` : la transaction de la migration en cours. */
export function createSchemaEditor(executor: QueryExecutor): SchemaEditor {
    const execute = async (fragment: SqlFragment): Promise<void> => {
        const { text, values } = renderSql(fragment);
        await executor.execute(compileQuery(text, values));
    };

    const alterTable = (table: string, ...parts: readonly SqlFragment[]) =>
        execute(concat(sqlText("ALTER TABLE "), identifier(table), sqlText(" "), ...parts));

    const alterColumn = (table: string, name: string, change: string) =>
        alterTable(table, sqlText("ALTER COLUMN "), identifier(name), sqlText(` ${change}`));

    // Toutes les méthodes sont `async` : un nom invalide devient une promesse rejetée, comme une erreur de la base,
    // au lieu d'une exception levée avant même que la promesse existe.
    return {
        db: executor,
        createTable: async (name, columns, options = {}) => execute(createTableSql(name, columns, options)),
        dropTable: async (name) => execute(concat(sqlText("DROP TABLE "), identifier(name))),
        renameTable: async (from, to) => alterTable(from, sqlText("RENAME TO "), identifier(to)),
        addColumn: async (table, name, definition) => alterTable(table, sqlText("ADD COLUMN "), columnSql(name, definition.state)),
        dropColumn: async (table, name) => alterTable(table, sqlText("DROP COLUMN "), identifier(name)),
        renameColumn: async (table, from, to) =>
            alterTable(table, sqlText("RENAME COLUMN "), identifier(from), sqlText(" TO "), identifier(to)),
        changeColumnType: async (table, name, definition) => {
            const type = typeOnly(definition.state);

            return alterTable(
                table,
                sqlText("ALTER COLUMN "),
                identifier(name),
                sqlText(` TYPE ${type} USING `),
                identifier(name),
                sqlText(`::${type}`),
            );
        },
        setNotNull: async (table, name) => alterColumn(table, name, "SET NOT NULL"),
        dropNotNull: async (table, name) => alterColumn(table, name, "DROP NOT NULL"),
        setDefault: async (table, name, value) => alterColumn(table, name, `SET DEFAULT ${literalSql(value)}`),
        setDefaultNow: async (table, name) => alterColumn(table, name, "SET DEFAULT now()"),
        dropDefault: async (table, name) => alterColumn(table, name, "DROP DEFAULT"),
        addUnique: async (table, columns, options = {}) => {
            const name = options.name ?? defaultName(table, columns, "key");

            return alterTable(
                table,
                sqlText("ADD CONSTRAINT "),
                identifier(name),
                sqlText(" UNIQUE ("),
                columnList("addUnique", columns),
                sqlText(options.deferrable === true ? ") DEFERRABLE INITIALLY DEFERRED" : ")"),
            );
        },
        dropConstraint: async (table, name) => alterTable(table, sqlText("DROP CONSTRAINT "), identifier(name)),
        createIndex: async (table, columns, options = {}) =>
            execute(
                concat(
                    sqlText(options.unique === true ? "CREATE UNIQUE INDEX " : "CREATE INDEX "),
                    identifier(options.name ?? defaultName(table, columns, "idx")),
                    sqlText(" ON "),
                    identifier(table),
                    sqlText(" ("),
                    columnList("createIndex", columns),
                    sqlText(")"),
                ),
            ),
        dropIndex: async (name) => execute(concat(sqlText("DROP INDEX "), identifier(name))),
    };
}

function createTableSql(name: string, columns: ColumnDefinitions, options: CreateTableOptions): SqlFragment {
    const entries = Object.entries(columns);

    if (entries.length === 0) {
        throw new MigrationError(`La table « ${name} » doit avoir au moins une colonne.`);
    }

    const parts = entries.map(([columnName, definition]) => columnSql(columnName, definition.state));

    if (options.primaryKey !== undefined) {
        for (const key of options.primaryKey) {
            if (!Object.hasOwn(columns, key)) {
                throw new MigrationError(`La clé primaire de « ${name} » nomme une colonne absente : « ${key} ».`);
            }
        }

        parts.push(concat(sqlText("PRIMARY KEY ("), columnList("primaryKey", options.primaryKey), sqlText(")")));
    }

    return concat(sqlText("CREATE TABLE "), identifier(name), sqlText(" ("), joinSql(parts, ", "), sqlText(")"));
}

/** `"nom" type contraintes…`, dans un CREATE TABLE ou un ADD COLUMN. */
function columnSql(name: string, state: ColumnState): SqlFragment {
    if (state.nullable && state.primaryKey) {
        throw new MigrationError(`La colonne « ${name} » ne peut pas être à la fois nullable et clé primaire.`);
    }

    const parts: SqlFragment[] = [identifier(name), sqlText(` ${state.sqlType}`)];

    if (state.identity) {
        parts.push(sqlText(" GENERATED BY DEFAULT AS IDENTITY"));
    }

    if (!state.nullable) {
        parts.push(sqlText(" NOT NULL"));
    }

    if (state.defaultValue !== undefined) {
        const value = state.defaultValue.kind === "now" ? "now()" : literalSql(state.defaultValue.value);
        parts.push(sqlText(` DEFAULT ${value}`));
    }

    if (state.primaryKey) {
        parts.push(sqlText(" PRIMARY KEY"));
    }

    if (state.unique) {
        parts.push(sqlText(" UNIQUE"));
    }

    if (state.references !== undefined) {
        const { table, column, onDelete } = state.references;
        parts.push(
            sqlText(" REFERENCES "),
            identifier(table),
            sqlText(" ("),
            identifier(column),
            sqlText(`) ON DELETE ${ON_DELETE_SQL[onDelete]}`),
        );
    }

    if (state.oneOf !== undefined) {
        parts.push(sqlText(" CHECK ("), identifier(name), sqlText(` IN (${state.oneOf.map(literalSql).join(", ")}))`));
    }

    return concat(...parts);
}

// `changeColumnType` ne change que le type : une contrainte donnée avec, ignorée sans rien dire, tromperait le lecteur.
function typeOnly(state: ColumnState): string {
    const hasConstraint =
        state.identity ||
        state.nullable ||
        state.primaryKey ||
        state.unique ||
        state.defaultValue !== undefined ||
        state.references !== undefined ||
        state.oneOf !== undefined;

    if (hasConstraint) {
        throw new MigrationError(
            "changeColumnType ne change que le type (column.text(), column.integer()…) : les contraintes ont leurs propres opérations.",
        );
    }

    return state.sqlType;
}

function columnList(operation: string, columns: readonly string[]): SqlFragment {
    if (columns.length === 0) {
        throw new MigrationError(`${operation} attend au moins une colonne.`);
    }

    return joinSql(
        columns.map((column) => identifier(column)),
        ", ",
    );
}

// Même convention que PostgreSQL : `steps_journey_id_position_key`.
function defaultName(table: string, columns: readonly string[], suffix: string): string {
    const name = [table, ...columns, suffix].join("_");

    // Au-delà de 63 caractères, PostgreSQL tronquerait le nom : on demande d'en choisir un.
    if (name.length > 63) {
        throw new MigrationError(`Le nom « ${name} » dépasse 63 caractères : le donner avec l'option name.`);
    }

    return name;
}
