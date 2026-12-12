import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DatabaseConfig } from "../src/orm/database-config.ts";
import { column } from "../src/migrations/columns.ts";
import { runMigrationCli, type MigrationCliOptions } from "../src/migrations/cli.ts";
import { defineMigration, type Migration } from "../src/migrations/migrator.ts";
import { createFakeDatabase } from "./fake-migration-database.ts";

// L'ouverture et la fermeture de la base sont remplacées : aucune connexion réelle, et on vérifie la fermeture.
const database = vi.hoisted(() => ({ open: vi.fn(), close: vi.fn() }));
vi.mock("../src/orm/database.ts", () => ({ openDatabase: database.open, closeDatabase: database.close }));

const CONFIG: DatabaseConfig = {
    connectionString: "postgres://carnet:secret@localhost:5432/carnet_voyage",
    poolMax: 1,
    connectionTimeoutMs: 1000,
};

const users = defineMigration({
    name: "20261201000000_create_users",
    up: async (m) => m.createTable("users", { id: column.serial().primaryKey() }),
    down: async (m) => m.dropTable("users"),
});

const journeys = defineMigration({
    name: "20261202000000_create_journeys",
    up: async (m) => m.createTable("journeys", { id: column.serial().primaryKey() }),
    down: async (m) => m.dropTable("journeys"),
});

let directory: string;

beforeEach(async () => {
    database.open.mockReset();
    database.close.mockReset().mockResolvedValue(undefined);
    directory = await mkdtemp(join(tmpdir(), "migrations-"));
});

afterEach(async () => {
    vi.restoreAllMocks();
    await rm(directory, { recursive: true, force: true });
});

// Lance une commande avec une fausse base et une sortie capturée.
async function cli(args: readonly string[], overrides: Partial<MigrationCliOptions> = {}) {
    const fake = createFakeDatabase();
    const logs: string[] = [];
    const errors: string[] = [];
    const openDatabase = vi.fn(async () => fake.database);
    const code = await runMigrationCli(args, {
        migrations: [users, journeys],
        directory,
        database: CONFIG,
        output: { log: (line) => logs.push(line), error: (line) => errors.push(line) },
        now: () => new Date("2026-12-11T14:30:05.123Z"),
        openDatabase,
        ...overrides,
    });

    return { code, logs, errors, fake, openDatabase };
}

describe("aide et commandes inconnues", () => {
    it("affiche l'aide avec help, sans ouvrir la base", async () => {
        const { code, logs, openDatabase } = await cli(["help"]);

        expect(code).toBe(0);
        expect(logs.join("\n")).toContain("migrate:rollback [--steps N]");
        expect(openDatabase).not.toHaveBeenCalled();
        expect((await cli(["--help"])).code).toBe(0);
    });

    it("affiche l'aide et échoue sans commande", async () => {
        const { code, logs } = await cli([]);

        expect(code).toBe(1);
        expect(logs.join("\n")).toContain("Commandes :");
    });

    it("refuse une commande inconnue", async () => {
        const { code, errors } = await cli(["migrate:fresh"]);

        expect(code).toBe(1);
        expect(errors).toEqual(["Commande inconnue : « migrate:fresh »."]);
    });
});

describe("migrate", () => {
    it("applique les migrations en attente et affiche chacune", async () => {
        const { code, logs, fake } = await cli(["migrate"]);

        expect(code).toBe(0);
        expect(logs).toEqual([
            "  appliquée : 20261201000000_create_users",
            "  appliquée : 20261202000000_create_journeys",
            "2 migration(s) appliquée(s).",
        ]);
        expect(fake.appliedNames()).toEqual([users.name, journeys.name]);
    });

    it("dit que la base est à jour quand il n'y a rien à appliquer", async () => {
        const { logs } = await cli(["migrate"], { migrations: [] });

        expect(logs).toEqual(["La base est à jour."]);
    });

    it("refuse un argument en trop", async () => {
        const { code, errors, openDatabase } = await cli(["migrate", "--force"]);

        expect(code).toBe(1);
        expect(errors).toEqual(["Erreur : migrate n'attend aucun argument."]);
        expect(openDatabase).not.toHaveBeenCalled();
    });

    it("exige DATABASE_URL", async () => {
        const { code, errors } = await cli(["migrate"], { database: undefined });

        expect(code).toBe(1);
        expect(errors).toEqual(["Erreur : DATABASE_URL doit être défini pour cette commande."]);
    });

    it("affiche l'erreur et chacune de ses causes quand une migration échoue", async () => {
        const broken: Migration = defineMigration({
            name: "20261203000000_broken",
            up: async () => {
                throw new Error("La requête SQL a échoué.", { cause: 'relation "users" already exists' });
            },
            down: async () => undefined,
        });

        const { code, logs, errors } = await cli(["migrate"], { migrations: [users, broken] });

        expect(code).toBe(1);
        expect(logs).toEqual(["  appliquée : 20261201000000_create_users"]);
        expect(errors).toEqual([
            "Erreur : La migration « 20261203000000_broken » a échoué (up) : ses changements ont été annulés.",
            "  cause : La requête SQL a échoué.",
            '  cause : relation "users" already exists',
        ]);
    });

    it("ferme la base après la commande, qu'elle réussisse ou non", async () => {
        const success = await cli(["migrate"]);
        expect(database.close).toHaveBeenCalledWith(success.fake.database);

        database.close.mockClear();
        const broken = createFakeDatabase();
        const failing = { ...broken.database, execute: async () => Promise.reject(new Error("connexion perdue")) };
        const failure = await cli(["migrate"], { openDatabase: async () => failing });

        expect(failure.code).toBe(1);
        expect(failure.errors).toEqual(["Erreur : connexion perdue"]);
        expect(database.close).toHaveBeenCalledWith(failing);
    });

    it("ouvre la base avec openDatabase du framework par défaut", async () => {
        const fake = createFakeDatabase();
        database.open.mockResolvedValue(fake.database);

        const code = await runMigrationCli(["migrate"], {
            migrations: [users],
            directory,
            database: CONFIG,
            output: { log: () => undefined, error: () => undefined },
        });

        expect(code).toBe(0);
        expect(database.open).toHaveBeenCalledWith(CONFIG);
        expect(fake.appliedNames()).toEqual([users.name]);
    });
});

describe("migrate:status", () => {
    it("liste les migrations appliquées, en attente et inconnues", async () => {
        const fake = createFakeDatabase([
            { name: users.name, applied_at: new Date("2026-12-01T08:00:00Z") },
            { name: "20261130000000_removed", applied_at: new Date("2026-11-30T08:00:00Z") },
        ]);

        const { code, logs } = await cli(["migrate:status"], { openDatabase: async () => fake.database });

        expect(code).toBe(0);
        expect(logs).toEqual([
            "  [x] 20261201000000_create_users  appliquée le 2026-12-01T08:00:00.000Z",
            "  [ ] 20261202000000_create_journeys  en attente",
            "  [?] 20261130000000_removed  appliquée, mais absente de la liste des migrations",
            "1 appliquée(s), 1 en attente.",
        ]);
    });

    it("refuse un argument en trop", async () => {
        expect((await cli(["migrate:status", "all"])).code).toBe(1);
    });
});

describe("migrate:rollback", () => {
    function appliedDatabase() {
        return createFakeDatabase([
            { name: users.name, applied_at: new Date() },
            { name: journeys.name, applied_at: new Date() },
        ]);
    }

    it("annule la dernière migration par défaut", async () => {
        const fake = appliedDatabase();
        const { code, logs } = await cli(["migrate:rollback"], { openDatabase: async () => fake.database });

        expect(code).toBe(0);
        expect(logs).toEqual(["  annulée : 20261202000000_create_journeys", "1 migration(s) annulée(s)."]);
        expect(fake.appliedNames()).toEqual([users.name]);
    });

    it("accepte --steps N et --steps=N", async () => {
        const fake = appliedDatabase();

        expect((await cli(["migrate:rollback", "--steps", "2"], { openDatabase: async () => fake.database })).logs).toContain(
            "2 migration(s) annulée(s).",
        );
        expect((await cli(["migrate:rollback", "--steps=1"], { openDatabase: async () => fake.database })).logs).toEqual([
            "Aucune migration à annuler.",
        ]);
    });

    it("refuse un nombre invalide ou une option inconnue", async () => {
        for (const args of [["--steps", "0"], ["--steps"], ["--steps=abc"], ["--force"], ["--steps", "1", "2"]]) {
            const { code, errors, openDatabase } = await cli(["migrate:rollback", ...args]);

            expect(code).toBe(1);
            expect(errors).toEqual([
                "Erreur : migrate:rollback accepte seulement --steps N, avec N entier supérieur ou égal à 1.",
            ]);
            expect(openDatabase).not.toHaveBeenCalled();
        }
    });
});

describe("migrate:generate", () => {
    it("crée une migration datée et réécrit l'index avec tous les fichiers du dossier, dans l'ordre", async () => {
        await writeFile(join(directory, "20261201000000_create_users.ts"), "");
        await writeFile(join(directory, "README.md"), "");

        const { code, logs, openDatabase } = await cli(["migrate:generate", "add_tags"]);

        expect(code).toBe(0);
        expect(openDatabase).not.toHaveBeenCalled();
        expect(logs).toEqual([`Migration créée : ${join(directory, "20261211143005_add_tags.ts")}`]);
        expect((await readdir(directory)).sort()).toEqual([
            "20261201000000_create_users.ts",
            "20261211143005_add_tags.ts",
            "README.md",
            "index.ts",
        ]);

        const migration = await readFile(join(directory, "20261211143005_add_tags.ts"), "utf8");
        expect(migration).toContain('import { column, defineMigration } from "@projet/framework";');
        expect(migration).toContain('name: "20261211143005_add_tags",');

        expect(await readFile(join(directory, "index.ts"), "utf8")).toBe(
            `// Fichier généré par migrate:generate à partir des fichiers de ce dossier : ne pas le modifier à la main.
import type { Migration } from "@projet/framework";
import m20261201000000_create_users from "./20261201000000_create_users.ts";
import m20261211143005_add_tags from "./20261211143005_add_tags.ts";

export const migrations: readonly Migration[] = [
    m20261201000000_create_users,
    m20261211143005_add_tags,
];
`,
        );
    });

    it("n'écrase pas une migration existante", async () => {
        await writeFile(join(directory, "20261211143005_add_tags.ts"), "contenu");

        const { code, errors } = await cli(["migrate:generate", "add_tags"]);

        expect(code).toBe(1);
        expect(errors[0]).toContain("EEXIST");
        expect(await readFile(join(directory, "20261211143005_add_tags.ts"), "utf8")).toBe("contenu");
    });

    it("refuse une description absente, en trop ou avec d'autres caractères", async () => {
        for (const args of [[], ["Add-Tags"], ["../evil"], ["add_tags", "encore"]]) {
            const { code, errors } = await cli(["migrate:generate", ...args]);

            expect(code).toBe(1);
            expect(errors).toEqual([
                "Erreur : migrate:generate attend une seule description, en minuscules, chiffres et _ (par exemple : add_tags) : la date est ajoutée devant.",
            ]);
        }

        expect(await readdir(directory)).toEqual([]);
    });

    it("date la migration avec l'horloge réelle et écrit dans la console par défaut", async () => {
        const log = vi.spyOn(console, "log").mockImplementation(() => undefined);

        const code = await runMigrationCli(["migrate:generate", "first"], { migrations: [], directory, database: undefined });

        expect(code).toBe(0);
        expect(log).toHaveBeenCalledOnce();
        expect((await readdir(directory)).filter((file) => /^\d{14}_first\.ts$/.test(file))).toHaveLength(1);
    });
});

describe("erreurs non standard", () => {
    it("affiche une erreur qui n'est pas un objet Error", async () => {
        const { code, errors } = await cli(["migrate"], {
            openDatabase: async () => Promise.reject("refusé"),
        });

        expect(code).toBe(1);
        expect(errors).toEqual(["Erreur : refusé"]);
    });
});
