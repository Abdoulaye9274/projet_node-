import { readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { DatabaseConfig } from "../orm/database-config.ts";
import { closeDatabase, openDatabase, type Database } from "../orm/database.ts";
import { MigrationError } from "./errors.ts";
import { migrate, migrationStatus, rollback, type Migration } from "./migrator.ts";

/** Où la commande écrit : la console par défaut. */
export type CliOutput = {
    log(line: string): void;
    error(line: string): void;
};

export type MigrationCliOptions = {
    /** Les migrations de l'application, dans l'ordre : le tableau exporté par le fichier index du dossier. */
    readonly migrations: readonly Migration[];
    /** Le dossier des fichiers de migration (chemin absolu), où `migrate:generate` écrit. */
    readonly directory: string;
    /** `config.database` de `loadConfig()` : `undefined` si DATABASE_URL n'est pas défini. */
    readonly database: DatabaseConfig | undefined;
    readonly output?: CliOutput;
    /** Pour les tests : l'horloge qui date les nouvelles migrations, et l'ouverture de la base. */
    readonly now?: () => Date;
    readonly openDatabase?: (config: DatabaseConfig) => Promise<Database>;
};

const USAGE = [
    "Commandes :",
    "  migrate                         applique les migrations en attente",
    "  migrate:status                  liste les migrations, appliquées ou en attente",
    "  migrate:rollback [--steps N]    annule la dernière migration (ou les N dernières)",
    "  migrate:generate <description>  crée une migration vide, par exemple : migrate:generate add_tags",
    "  help                            affiche cette aide",
].join("\n");

// Le nom d'une migration (et de son fichier) : sa date sur 14 chiffres, puis sa description.
// `migrate:generate` ne reçoit que la description ; la date est ajoutée devant.
const MIGRATION_FILE = /^(\d{14}_[a-z][a-z0-9_]*)\.ts$/;
const DESCRIPTION = /^[a-z][a-z0-9_]{0,99}$/;
const INDEX_FILE = "index.ts";

/**
 * Exécute une commande de migration à partir des arguments de la ligne de commande
 * (`process.argv.slice(2)`), et renvoie le code de sortie : 0 si tout s'est bien passé, 1 sinon.
 * N'appelle jamais `process.exit` : l'application fixe `process.exitCode`, et les connexions se ferment avant.
 */
export async function runMigrationCli(args: readonly string[], options: MigrationCliOptions): Promise<number> {
    const output = options.output ?? console;
    const [command, ...rest] = args;

    try {
        switch (command) {
            case undefined:
            case "help":
            case "--help":
                output.log(USAGE);
                return command === undefined ? 1 : 0;
            case "migrate":
                expectNoArgument(command, rest);
                await withDatabase(options, (database) => runMigrate(database, options.migrations, output));
                return 0;
            case "migrate:status":
                expectNoArgument(command, rest);
                await withDatabase(options, (database) => runStatus(database, options.migrations, output));
                return 0;
            case "migrate:rollback": {
                const steps = parseSteps(rest);
                await withDatabase(options, (database) => runRollback(database, options.migrations, steps, output));
                return 0;
            }
            case "migrate:generate":
                await generateMigration(rest, options, output);
                return 0;
            default:
                output.error(`Commande inconnue : « ${command} ».`);
                output.log(USAGE);
                return 1;
        }
    } catch (error) {
        printError(error, output);
        return 1;
    }
}

async function withDatabase(options: MigrationCliOptions, work: (database: Database) => Promise<void>): Promise<void> {
    if (options.database === undefined) {
        throw new MigrationError("DATABASE_URL doit être défini pour cette commande.");
    }

    const database = await (options.openDatabase ?? openDatabase)(options.database);

    try {
        await work(database);
    } finally {
        await closeDatabase(database);
    }
}

async function runMigrate(database: Database, migrations: readonly Migration[], output: CliOutput): Promise<void> {
    const applied = await migrate(database, migrations, { onProgress: (name) => output.log(`  appliquée : ${name}`) });

    output.log(applied.length === 0 ? "La base est à jour." : `${applied.length} migration(s) appliquée(s).`);
}

async function runStatus(database: Database, migrations: readonly Migration[], output: CliOutput): Promise<void> {
    const status = await migrationStatus(database, migrations);
    let pending = 0;

    for (const { name, appliedAt } of status.migrations) {
        if (appliedAt === undefined) {
            pending += 1;
            output.log(`  [ ] ${name}  en attente`);
        } else {
            output.log(`  [x] ${name}  appliquée le ${appliedAt.toISOString()}`);
        }
    }

    for (const name of status.unknown) {
        output.log(`  [?] ${name}  appliquée, mais absente de la liste des migrations`);
    }

    output.log(`${status.migrations.length - pending} appliquée(s), ${pending} en attente.`);
}

async function runRollback(
    database: Database,
    migrations: readonly Migration[],
    steps: number,
    output: CliOutput,
): Promise<void> {
    const reverted = await rollback(database, migrations, {
        steps,
        onProgress: (name) => output.log(`  annulée : ${name}`),
    });

    output.log(reverted.length === 0 ? "Aucune migration à annuler." : `${reverted.length} migration(s) annulée(s).`);
}

/**
 * Crée `<date>_<description>.ts` avec une migration vide, puis réécrit `index.ts`, qui importe tous les fichiers
 * du dossier dans l'ordre. La liste est ainsi un import ordinaire, que le build de production embarque.
 */
async function generateMigration(args: readonly string[], options: MigrationCliOptions, output: CliOutput): Promise<void> {
    const [description, ...extra] = args;

    if (description === undefined || extra.length > 0 || !DESCRIPTION.test(description)) {
        throw new MigrationError(
            "migrate:generate attend une seule description, en minuscules, chiffres et _ (par exemple : add_tags) : la date est ajoutée devant.",
        );
    }

    const name = `${timestampOf((options.now ?? (() => new Date()))())}_${description}`;
    const file = `${name}.ts`;

    // `wx` : échoue si le fichier existe déjà, au lieu de l'écraser.
    await writeFile(join(options.directory, file), migrationTemplate(name), { flag: "wx" });

    const files = (await readdir(options.directory)).filter((entry) => MIGRATION_FILE.test(entry)).sort();
    await writeFile(join(options.directory, INDEX_FILE), indexTemplate(files));

    output.log(`Migration créée : ${join(options.directory, file)}`);
}

/** `AAAAMMJJHHMMSS` en temps universel, pour que l'ordre ne dépende pas du fuseau de chacun. */
function timestampOf(date: Date): string {
    return date.toISOString().replace(/\D/g, "").slice(0, 14);
}

function migrationTemplate(name: string): string {
    return `import { column, defineMigration } from "@projet/framework";

export default defineMigration({
    name: "${name}",
    async up(m) {
        // Par exemple : await m.addColumn("journeys", "subtitle", column.text().nullable());
    },
    async down(m) {
        // L'inverse de up : await m.dropColumn("journeys", "subtitle");
    },
});
`;
}

function indexTemplate(files: readonly string[]): string {
    const names = files.map((file) => file.slice(0, -".ts".length));
    const imports = names.map((name) => `import m${name} from "./${name}.ts";\n`).join("");
    const entries = names.map((name) => `    m${name},\n`).join("");

    return `// Fichier généré par migrate:generate à partir des fichiers de ce dossier : ne pas le modifier à la main.
import type { Migration } from "@projet/framework";
${imports}
export const migrations: readonly Migration[] = [
${entries}];
`;
}

function expectNoArgument(command: string, args: readonly string[]): void {
    if (args.length > 0) {
        throw new MigrationError(`${command} n'attend aucun argument.`);
    }
}

/** `--steps 3` ou `--steps=3`. Sans option : 1. */
function parseSteps(args: readonly string[]): number {
    if (args.length === 0) {
        return 1;
    }

    const [first, second] = args;
    let value: string | undefined;

    if (args.length === 1 && first?.startsWith("--steps=") === true) {
        value = first.slice("--steps=".length);
    } else if (args.length === 2 && first === "--steps") {
        value = second;
    }

    if (value === undefined || !/^[1-9]\d*$/.test(value)) {
        throw new MigrationError("migrate:rollback accepte seulement --steps N, avec N entier supérieur ou égal à 1.");
    }

    return Number(value);
}

/** Affiche le message, puis celui de chaque cause : l'erreur de PostgreSQL est souvent la plus utile. */
function printError(error: unknown, output: CliOutput): void {
    let current: unknown = error;
    let prefix = "Erreur : ";

    while (current instanceof Error) {
        output.error(`${prefix}${current.message}`);
        current = current.cause;
        prefix = "  cause : ";
    }

    if (current !== undefined) {
        output.error(`${prefix}${String(current)}`);
    }
}
