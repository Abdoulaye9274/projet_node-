/**
 * Levée quand une migration est mal écrite (nom invalide, liste dans le désordre, valeur impossible à écrire…)
 * ou qu'elle ne peut pas être appliquée ou annulée. Comme une QueryBuilderError, c'est une erreur de programmation
 * ou d'état de la base, à corriger avant de relancer la commande. L'erreur d'origine, s'il y en a une, est dans `cause`.
 */
export class MigrationError extends Error {
    constructor(message: string, options?: ErrorOptions) {
        super(message, options);
        this.name = "MigrationError";
    }
}
