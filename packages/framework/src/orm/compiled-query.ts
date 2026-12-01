// Symbole qui n'existe qu'au niveau des types : il ne produit aucun code à l'exécution.
declare const compiledQueryBrand: unique symbol;

/**
 * Une requête prête à être exécutée : du SQL avec des paramètres `$1, $2…`, et les valeurs liées à part.
 *
 * Le type est « marqué » par `compiledQueryBrand`. Un simple objet `{ text, values }` écrit à la main
 * n'est donc pas un `CompiledQuery` pour TypeScript : seule `compileQuery` en fabrique un.
 * `compileQuery` est réservée au Query Builder et n'est pas exportée par le framework,
 * ce qui empêche une application de faire exécuter du SQL brut (§2.7 du sujet).
 */
export type CompiledQuery = {
    readonly text: string;
    readonly values: readonly unknown[];
    readonly [compiledQueryBrand]: true;
};

export function compileQuery(text: string, values: readonly unknown[]): CompiledQuery {
    // On copie les valeurs : modifier le tableau d'origine après coup ne change pas la requête.
    const query: Omit<CompiledQuery, typeof compiledQueryBrand> = { text, values: [...values] };

    // Seule conversion forcée du module : c'est elle qui appose la marque.
    return query as CompiledQuery;
}
