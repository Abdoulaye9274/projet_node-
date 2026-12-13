import {
    closeDatabase,
    eq,
    fetchAll,
    loadConfig,
    openDatabase,
    update,
    v,
} from "@projet/framework";
import { users } from "./database/users.ts";

const roleInput = v.object({
    email: v.string({ maxLength: 254, pattern: /^[^\s@]+@[^\s@]+\.[^\s@]+$/ }),
    role: v.oneOf(["user", "admin"]),
});

async function main(args: readonly string[]): Promise<number> {
    const usage = "Usage : npm run user:role -- <email> <user|admin>";

    if (args.length === 1 && args[0] === "--help") {
        console.log(usage);
        return 0;
    }

    const input = v.validate(roleInput, { email: args[0], role: args[1] });

    if (args.length !== 2 || !input.ok) {
        console.error(usage);
        return 1;
    }

    const config = loadConfig();

    if (config.database === undefined) {
        console.error("DATABASE_URL doit être défini pour modifier un rôle.");
        return 1;
    }

    const database = await openDatabase(config.database);

    try {
        const [user] = await fetchAll(
            database,
            update(users, { role: input.value.role, updated_at: new Date() })
                .where(eq(users.columns.email, input.value.email))
                .returning({ id: users.columns.id, role: users.columns.role }),
        );

        if (user === undefined) {
            console.error("Utilisateur introuvable.");
            return 1;
        }

        console.log(`Utilisateur ${user.id} : rôle ${user.role}.`);
        console.log("Reconnecte-toi pour obtenir un jeton avec le nouveau rôle.");
        return 0;
    } finally {
        await closeDatabase(database);
    }
}

try {
    process.exitCode = await main(process.argv.slice(2));
} catch {
    console.error("Impossible de modifier le rôle. Vérifie la configuration et la connexion à la base.");
    process.exitCode = 1;
}
