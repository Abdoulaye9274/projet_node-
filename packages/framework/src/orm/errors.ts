/**
 * Levée au démarrage quand une variable de configuration de la base est absente ou invalide.
 * Le nom de la variable fautive est exposé, mais jamais sa valeur : DATABASE_URL contient un mot de passe.
 */
export class DatabaseConfigError extends Error {
    readonly variable: string;

    constructor(variable: string, reason: string) {
        super(`Configuration de la base invalide : ${variable} ${reason}.`);
        this.name = "DatabaseConfigError";
        this.variable = variable;
    }
}

/**
 * Levée quand la base est injoignable ou qu'une requête échoue.
 * Le message reste générique : l'erreur d'origine du pilote `pg` est gardée dans `cause`
 * pour les journaux, et ne doit jamais être renvoyée telle quelle à un client HTTP.
 */
export class DatabaseError extends Error {
    constructor(message: string, cause: unknown) {
        super(message, { cause });
        this.name = "DatabaseError";
    }
}
