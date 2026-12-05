import { QueryBuilderError } from "./query-errors.ts";

/**
 * Un élément de requête en cours d'assemblage : soit du texte SQL écrit par le Query Builder,
 * soit une valeur, qui ne sera jamais collée dans le texte.
 */
type SqlToken =
    | { readonly kind: "text"; readonly text: string }
    | { readonly kind: "value"; readonly value: unknown };

/**
 * Un morceau de requête : une suite d'éléments. Les morceaux s'assemblent par simple concaténation,
 * et les valeurs ne deviennent des paramètres `$1, $2…` qu'à la toute fin, dans `renderSql`.
 * On peut donc écrire une condition sans savoir à quelle position ses paramètres arriveront.
 *
 * Ce module est interne : il n'est pas exporté par le framework.
 */
export type SqlFragment = readonly SqlToken[];

/** Le SQL final : le texte avec ses paramètres `$n`, et les valeurs liées dans le même ordre. */
export type RenderedSql = {
    readonly text: string;
    readonly values: readonly unknown[];
};

// Lettres, chiffres et _, sans commencer par un chiffre, 63 caractères au plus :
// au-delà, PostgreSQL tronque le nom sans prévenir.
const IDENTIFIER_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;

/**
 * Du texte SQL écrit par le Query Builder lui-même : mots-clés, opérateurs, ponctuation.
 * Ne reçoit jamais une chaîne venant de l'appelant.
 */
export function sqlText(text: string): SqlFragment {
    return [{ kind: "text", text }];
}

/** Une valeur liée : elle deviendra un paramètre `$n`, jamais du texte SQL. */
export function sqlValue(value: unknown): SqlFragment {
    return [{ kind: "value", value }];
}

/**
 * Un nom de table, de colonne ou d'alias, entre guillemets doubles. Plusieurs parties donnent
 * un nom qualifié : `identifier("journeys", "id")` donne `"journeys"."id"`.
 * Chaque nom est vérifié au moment où il entre dans le SQL : un nom non conforme ne peut pas y arriver,
 * même s'il n'est pas passé par `defineTable`.
 */
export function identifier(...parts: readonly string[]): SqlFragment {
    for (const part of parts) {
        assertIdentifier(part);
    }

    return sqlText(parts.map((part) => `"${part}"`).join("."));
}

/** Lève une QueryBuilderError si `name` ne peut pas servir de nom de table, de colonne ou d'alias. */
export function assertIdentifier(name: string): void {
    if (!IDENTIFIER_PATTERN.test(name)) {
        throw new QueryBuilderError(
            `Identifiant SQL invalide : « ${name} » (lettres, chiffres et _ uniquement, sans commencer par un chiffre, 63 caractères au plus).`,
        );
    }
}

export function concat(...fragments: readonly SqlFragment[]): SqlFragment {
    return fragments.flat();
}

/** Assemble des morceaux en les séparant par `separator`, par exemple ", " ou " AND ". */
export function joinSql(fragments: readonly SqlFragment[], separator: string): SqlFragment {
    return fragments.flatMap((fragment, index) => (index === 0 ? fragment : concat(sqlText(separator), fragment)));
}

/** Produit le SQL final : chaque valeur est remplacée par `$1, $2…`, dans l'ordre où elle apparaît. */
export function renderSql(fragment: SqlFragment): RenderedSql {
    let text = "";
    const values: unknown[] = [];

    for (const token of fragment) {
        if (token.kind === "text") {
            text += token.text;
        } else {
            values.push(token.value);
            text += `$${values.length}`;
        }
    }

    return { text, values };
}
