import { QueryBuilderError } from "./query-errors.ts";
import { assertIdentifier, identifier, type SqlFragment } from "./sql.ts";

/**
 * Le type d'une colonne : ce que la base doit renvoyer pour elle.
 * `check` vérifie une valeur lue en base ; c'est lui qui transforme un `unknown` en `T`.
 */
export type ColumnType<T> = {
    /** Le type attendu, pour les messages d'erreur : « un entier », « un texte »… */
    readonly description: string;
    readonly check: (value: unknown) => value is T;
    /** Présent quand la base remplit elle-même la colonne si une insertion ne la donne pas : voir `withDefault`. */
    readonly hasDefault?: true;
};

// Les types ci-dessous décrivent les valeurs telles que le module pg les renvoie avec sa configuration par défaut.

/** `integer`, `smallint` ou `serial`. Un `bigint` arrive en texte depuis pg : ce n'est pas ce type-là. */
export function integer(): ColumnType<number> {
    return { description: "un entier", check: (value): value is number => Number.isInteger(value) };
}

/** `text` ou `varchar`. */
export function text(): ColumnType<string> {
    return { description: "un texte", check: (value): value is string => typeof value === "string" };
}

/** `boolean`. */
export function boolean(): ColumnType<boolean> {
    return { description: "un booléen", check: (value): value is boolean => typeof value === "boolean" };
}

/** `timestamp` ou `timestamptz` : pg les convertit en objets `Date`. */
export function timestamp(): ColumnType<Date> {
    return { description: "une date", check: (value): value is Date => value instanceof Date };
}

/** Accepte aussi `null` : `nullable(text())` pour une colonne texte sans `NOT NULL`. */
export function nullable<T>(type: ColumnType<T>): ColumnType<T | null> {
    // Un type qui accepte déjà null est renvoyé tel quel (pas de « ou null ou null » dans les messages).
    if (type.check(null)) {
        return type;
    }

    return {
        description: `${type.description} ou null`,
        check: (value): value is T | null => value === null || type.check(value),
    };
}

/**
 * La base a une valeur par défaut pour cette colonne (`serial`, `DEFAULT now()`…) :
 * `insertInto` permet alors de ne pas la donner. Par exemple `id: withDefault(integer())`.
 */
export function withDefault<T>(type: ColumnType<T>): ColumnType<T> & { readonly hasDefault: true } {
    return { ...type, hasDefault: true };
}

/** Les colonnes d'une table telles qu'on les déclare : nom → type. */
export type ColumnTypes = Readonly<Record<string, ColumnType<unknown>>>;

/** Le type TypeScript décrit par un `ColumnType` : `ColumnType<number>` donne `number`. */
export type ValueOf<C> = C extends ColumnType<infer T> ? T : never;

/**
 * Une colonne d'une table précise. C'est ce qu'on passe au Query Builder, jamais un nom sous forme de chaîne :
 * une colonne qui n'a pas été déclarée ne peut donc pas apparaître dans une requête.
 */
export type Column<T> = {
    readonly kind: "column";
    readonly table: string;
    readonly name: string;
    readonly type: ColumnType<T>;
};

export type Table<C extends ColumnTypes> = {
    readonly name: string;
    /** Une colonne par clé déclarée, avec son type : `journeys.columns.title` est une `Column<string>`. */
    readonly columns: { readonly [K in keyof C]: Column<ValueOf<C[K]>> };
};

/**
 * Déclare une table et ses colonnes. C'est la liste blanche du Query Builder : seules les colonnes déclarées ici
 * peuvent apparaître dans une requête, et leur type sert à vérifier chaque ligne de résultat.
 * Lève une QueryBuilderError dès la déclaration si un nom est invalide.
 */
export function defineTable<C extends ColumnTypes>(name: string, columnTypes: C): Table<C> {
    assertIdentifier(name);

    const entries = Object.entries(columnTypes);

    if (entries.length === 0) {
        throw new QueryBuilderError(`La table « ${name} » doit déclarer au moins une colonne.`);
    }

    const columns = Object.fromEntries(
        entries.map(([columnName, type]) => {
            assertIdentifier(columnName);
            const column: Column<unknown> = { kind: "column", table: name, name: columnName, type };
            return [columnName, column];
        }),
    );

    // Seule conversion forcée du module : TypeScript ne sait pas relier le résultat d'`Object.fromEntries`
    // aux clés de `columnTypes`, alors que chaque clé déclarée vient d'y recevoir sa colonne.
    return { name, columns: columns as Table<C>["columns"] };
}

/**
 * La même colonne, qui peut en plus valoir null. Sert à sélectionner une colonne d'une table jointe par `leftJoin` :
 * quand aucune ligne ne correspond, PostgreSQL renvoie null pour toutes ses colonnes.
 */
export function orNull<T>(column: Column<T>): Column<T | null> {
    return { ...column, type: nullable(column.type) };
}

/** Le nom qualifié d'une colonne dans le SQL : `"journeys"."title"`. */
export function columnSql(column: Column<unknown>): SqlFragment {
    return identifier(column.table, column.name);
}
