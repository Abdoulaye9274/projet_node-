import { compileQuery } from "../orm/compiled-query.ts";
import type { Database, QueryExecutor } from "../orm/database.ts";
import { eq } from "../orm/conditions.ts";
import { fetchAll, fetchFirst, run } from "../orm/fetch.ts";
import { from } from "../orm/query-builder.ts";
import { defineTable, text, timestamp, withDefault } from "../orm/schema.ts";
import { deleteFrom, insertInto } from "../orm/write-queries.ts";
import { MigrationError } from "./errors.ts";
import { createSchemaEditor, type SchemaEditor } from "./schema-editor.ts";

/**
 * Une migration : un changement de schéma ou de données (`up`), et la façon de l'annuler (`down`).
 * Chacune s'exécute dans sa propre transaction : en cas d'erreur, rien n'est appliqué pour elle.
 */
export type Migration = {
    /** `AAAAMMJJHHMMSS_description`, par exemple `20261211143000_create_users`. L'ordre des noms est l'ordre d'application. */
    readonly name: string;
    up(m: SchemaEditor): Promise<void>;
    down(m: SchemaEditor): Promise<void>;
};

/** Où en est une migration de la liste dans la base. */
export type MigrationState = {
    readonly name: string;
    /** `undefined` tant que la migration n'est pas appliquée. */
    readonly appliedAt: Date | undefined;
};

export type MigrationStatus = {
    /** Les migrations de la liste, dans l'ordre, appliquées ou non. */
    readonly migrations: readonly MigrationState[];
    /**
     * Les migrations enregistrées comme appliquées mais absentes de la liste : un fichier supprimé ou renommé,
     * ou une base migrée depuis une autre branche. Elles ne peuvent pas être annulées.
     */
    readonly unknown: readonly string[];
};

export type MigrateOptions = {
    /** Appelée après chaque migration validée, pour afficher la progression. */
    readonly onProgress?: (name: string) => void;
};

export type RollbackOptions = MigrateOptions & {
    /** Nombre de migrations à annuler, en partant de la dernière ; 1 par défaut. */
    readonly steps?: number;
};

// Horodatage sur 14 chiffres, puis une description en minuscules : l'ordre alphabétique est l'ordre chronologique.
const NAME_PATTERN = /^\d{14}_[a-z][a-z0-9_]{0,99}$/;

/** La table où le framework note les migrations appliquées. */
const MIGRATIONS_TABLE = "schema_migrations";

const schemaMigrations = defineTable(MIGRATIONS_TABLE, {
    name: text(),
    applied_at: withDefault(timestamp()),
});

/** Déclare une migration. Lève une MigrationError dès le chargement si son nom n'a pas la forme attendue. */
export function defineMigration(migration: Migration): Migration {
    assertMigrationName(migration.name);

    return migration;
}

/** Les migrations de la liste, appliquées ou en attente, et celles que la base connaît mais pas la liste. */
export async function migrationStatus(database: Database, migrations: readonly Migration[]): Promise<MigrationStatus> {
    assertMigrationList(migrations);
    const applied = await appliedMigrations(database);
    const names = new Set(migrations.map(({ name }) => name));

    return {
        migrations: migrations.map(({ name }) => ({ name, appliedAt: applied.get(name) })),
        unknown: [...applied.keys()].filter((name) => !names.has(name)),
    };
}

/**
 * Applique, dans l'ordre de la liste, toutes les migrations qui ne le sont pas encore. Renvoie leurs noms.
 * S'arrête à la première qui échoue : celles d'avant restent appliquées, celle-là ne l'est pas.
 */
export async function migrate(
    database: Database,
    migrations: readonly Migration[],
    options: MigrateOptions = {},
): Promise<string[]> {
    assertMigrationList(migrations);
    const applied = await appliedMigrations(database);
    const done: string[] = [];

    for (const migration of migrations) {
        if (applied.has(migration.name)) {
            continue;
        }

        const ran = await inMigrationTransaction(database, migration, "up", async (transaction, isApplied) => {
            if (isApplied) {
                return false;
            }

            await migration.up(createSchemaEditor(transaction));
            await run(transaction, insertInto(schemaMigrations, { name: migration.name }));
            return true;
        });

        if (ran) {
            done.push(migration.name);
            options.onProgress?.(migration.name);
        }
    }

    return done;
}

/**
 * Annule les dernières migrations appliquées (une par défaut), de la plus récente à la plus ancienne,
 * chacune dans sa transaction. Renvoie leurs noms.
 */
export async function rollback(
    database: Database,
    migrations: readonly Migration[],
    options: RollbackOptions = {},
): Promise<string[]> {
    assertMigrationList(migrations);
    const steps = options.steps ?? 1;

    if (!Number.isSafeInteger(steps) || steps < 1) {
        throw new MigrationError("Le nombre de migrations à annuler doit être un entier supérieur ou égal à 1.");
    }

    const applied = await appliedMigrations(database);
    // Les plus récentes d'abord : les noms commencent par leur date.
    const targets = [...applied.keys()].sort().reverse().slice(0, steps);
    const done: string[] = [];

    for (const name of targets) {
        const migration = migrations.find((candidate) => candidate.name === name);

        if (migration === undefined) {
            throw new MigrationError(
                `La migration « ${name} » est appliquée mais absente de la liste : impossible de l'annuler sans sa méthode down.`,
            );
        }

        const ran = await inMigrationTransaction(database, migration, "down", async (transaction, isApplied) => {
            if (!isApplied) {
                return false;
            }

            await migration.down(createSchemaEditor(transaction));
            await run(transaction, deleteFrom(schemaMigrations).where(eq(schemaMigrations.columns.name, name)));
            return true;
        });

        if (ran) {
            done.push(name);
            options.onProgress?.(name);
        }
    }

    return done;
}

/**
 * Exécute `work` dans une transaction qui détient le verrou des migrations : deux commandes lancées en même temps
 * (deux conteneurs qui démarrent, par exemple) passent l'une après l'autre. Une fois le verrou obtenu,
 * on relit l'état de la migration, que l'autre commande a pu changer entre-temps.
 */
async function inMigrationTransaction(
    database: Database,
    migration: Migration,
    direction: "up" | "down",
    work: (transaction: QueryExecutor, isApplied: boolean) => Promise<boolean>,
): Promise<boolean> {
    try {
        return await database.transaction(async (transaction) => {
            await lockMigrations(transaction);
            const row = await fetchFirst(
                transaction,
                from(schemaMigrations)
                    .select({ name: schemaMigrations.columns.name })
                    .where(eq(schemaMigrations.columns.name, migration.name)),
            );

            return work(transaction, row !== undefined);
        });
    } catch (error) {
        throw new MigrationError(
            `La migration « ${migration.name} » a échoué (${direction}) : ses changements ont été annulés.`,
            { cause: error },
        );
    }
}

/** Verrou consultatif de PostgreSQL, propre aux migrations, relâché tout seul à la fin de la transaction. */
async function lockMigrations(transaction: QueryExecutor): Promise<void> {
    await transaction.execute(compileQuery("SELECT pg_advisory_xact_lock(hashtext($1))", [MIGRATIONS_TABLE]));
}

/** Les migrations appliquées, avec leur date. Crée la table de suivi si c'est la première fois. */
async function appliedMigrations(database: Database): Promise<Map<string, Date>> {
    // Sous le verrou aussi : deux CREATE TABLE IF NOT EXISTS simultanés peuvent échouer dans PostgreSQL.
    await database.transaction(async (transaction) => {
        await lockMigrations(transaction);
        await transaction.execute(
            compileQuery(
                `CREATE TABLE IF NOT EXISTS "${MIGRATIONS_TABLE}" ("name" text PRIMARY KEY, "applied_at" timestamptz NOT NULL DEFAULT now())`,
                [],
            ),
        );
    });

    const rows = await fetchAll(database, from(schemaMigrations).orderBy(schemaMigrations.columns.name));

    return new Map(rows.map((row) => [row.name, row.applied_at]));
}

function assertMigrationName(name: string): void {
    if (!NAME_PATTERN.test(name)) {
        throw new MigrationError(
            `Nom de migration invalide : « ${name} » (attendu : 14 chiffres de date, _, puis des minuscules, chiffres et _).`,
        );
    }
}

/** Les noms doivent être valides, uniques, et la liste triée : c'est l'ordre dans lequel elles s'appliquent. */
function assertMigrationList(migrations: readonly Migration[]): void {
    migrations.forEach(({ name }, index) => {
        assertMigrationName(name);
        const previous = migrations[index - 1];

        if (previous !== undefined && previous.name >= name) {
            throw new MigrationError(
                `La liste des migrations doit être triée sans doublon : « ${name} » arrive après « ${previous.name} ».`,
            );
        }
    });
}
