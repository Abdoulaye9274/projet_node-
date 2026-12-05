/**
 * Levée quand une requête est mal construite : identifiant SQL invalide, table sans colonne,
 * pagination négative… C'est une erreur de programmation, détectée avant tout envoi à la base.
 */
export class QueryBuilderError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "QueryBuilderError";
    }
}

/**
 * Levée quand une ligne renvoyée par la base ne correspond pas au schéma déclaré
 * (colonne absente, type inattendu) : le schéma et la base ne sont plus synchronisés.
 * Le message nomme la colonne, jamais la valeur reçue, qui peut être une donnée personnelle.
 */
export class QueryResultError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "QueryResultError";
    }
}
