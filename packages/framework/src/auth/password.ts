import { randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";

/**
 * Options du hachage. Même forme que le bloc `passwordHash` de la configuration,
 * que l'application passe tel quel : `createPasswordHasher(config.passwordHash)`.
 */
export type PasswordHashOptions = {
    readonly saltRounds: number;
};

export type PasswordHasher = {
    /** Hache un mot de passe avec un sel tiré au hasard à chaque appel, donc propre à chaque utilisateur. */
    hash(password: string): Promise<string>;
    /**
     * Compare un mot de passe à l'empreinte enregistrée. `undefined` signifie « aucun compte trouvé » :
     * la comparaison a quand même lieu, contre une empreinte factice, pour que la réponse prenne
     * le même temps qu'avec un mauvais mot de passe et ne révèle pas si le compte existe.
     */
    verify(password: string, passwordHash: string | undefined): Promise<boolean>;
};

/** Levée par `hash` : au-delà de 72 octets, bcrypt ignorerait la fin du mot de passe. */
export class PasswordTooLongError extends Error {
    constructor() {
        super("Le mot de passe dépasse 72 octets, la limite de bcrypt.");
        this.name = "PasswordTooLongError";
    }
}

// Bornes acceptées par bcrypt. Le coût est un exposant : chaque cran double le temps de calcul.
const MIN_SALT_ROUNDS = 4;
const MAX_SALT_ROUNDS = 31;

export function createPasswordHasher(options: PasswordHashOptions): PasswordHasher {
    const { saltRounds } = options;

    // Comme les autres fabriques du framework, les options sont revérifiées à la création.
    if (
        !Number.isInteger(saltRounds) ||
        saltRounds < MIN_SALT_ROUNDS ||
        saltRounds > MAX_SALT_ROUNDS
    ) {
        throw new Error(
            `saltRounds (BCRYPT_SALT_ROUNDS) doit être un entier entre ${MIN_SALT_ROUNDS} et ${MAX_SALT_ROUNDS}`,
        );
    }

    // Empreinte d'une valeur aléatoire, avec le même coût que les vraies empreintes pour que la
    // comparaison dure autant. Elle est lancée dès la création, sans bloquer le démarrage : calculée
    // au premier compte inexistant, elle doublerait le temps de cette requête et révélerait l'absence
    // du compte.
    const dummyHash = bcrypt.hash(randomBytes(16).toString("hex"), saltRounds);

    return {
        async hash(password) {
            // bcrypt ne lit que les 72 premiers octets : deux mots de passe qui ne diffèrent
            // qu'après seraient acceptés l'un pour l'autre. On refuse plutôt que tronquer en silence.
            if (bcrypt.truncates(password)) {
                throw new PasswordTooLongError();
            }

            // Le sel et le coût sont rangés dans l'empreinte, d'où leur relecture par `compare`.
            return bcrypt.hash(password, saltRounds);
        },

        async verify(password, passwordHash) {
            // Refusé avant toute comparaison, que le compte existe ou non : le temps de réponse
            // reste le même dans les deux cas. `hash` n'a de toute façon jamais pu l'enregistrer.
            if (bcrypt.truncates(password)) {
                return false;
            }

            if (passwordHash === undefined) {
                await bcrypt.compare(password, await dummyHash);
                return false;
            }

            return bcrypt.compare(password, passwordHash);
        },
    };
}
