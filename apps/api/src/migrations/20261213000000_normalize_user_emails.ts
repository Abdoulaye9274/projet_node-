import {
    defineMigration,
    eq,
    fetchAll,
    from,
    MigrationError,
    run,
    update,
} from "@projet/framework";
import { users } from "../database/users.ts";

export default defineMigration({
    name: "20261213000000_normalize_user_emails",

    async up(m) {
        const accounts = await fetchAll(
            m.db,
            from(users)
                .select({ id: users.columns.id, email: users.columns.email })
                .orderBy(users.columns.id, "asc"),
        );
        const normalizedAccounts = accounts.map((account) => ({
            ...account,
            normalizedEmail: account.email.trim().toLowerCase(),
        }));
        const owners = new Map<string, number>();

        // Vérifier tous les doublons avant d'écrire : aucun compte n'est supprimé ni fusionné.
        for (const account of normalizedAccounts) {
            const previousId = owners.get(account.normalizedEmail);
            if (previousId !== undefined) {
                throw new MigrationError(
                    "Les comptes " + previousId + " et " + account.id
                    + " ont le même courriel après normalisation. "
                    + "Attribuer des adresses distinctes avant de relancer la migration.",
                );
            }
            owners.set(account.normalizedEmail, account.id);
        }

        // La contrainte UNIQUE(email) existante protège les écritures canoniques, y compris concurrentes.
        for (const account of normalizedAccounts) {
            if (account.email !== account.normalizedEmail) {
                await run(
                    m.db,
                    update(users, { email: account.normalizedEmail })
                        .where(eq(users.columns.id, account.id)),
                );
            }
        }
    },

    async down() {
        // Aucun schéma à annuler. La casse initiale n'étant pas conservée, les adresses restent normalisées.
    },
});
