import type { CompiledQuery } from "../src/orm/compiled-query.ts";
import type { Database, QueryResult } from "../src/orm/database.ts";

type AppliedRow = { name: string; applied_at: Date };

/**
 * Une fausse base en mémoire : elle tient la table `schema_migrations` et note le reste du SQL.
 * Une transaction qui échoue remet la table dans son état d'avant, comme un ROLLBACK.
 */
export function createFakeDatabase(initial: readonly AppliedRow[] = []) {
    let applied: AppliedRow[] = [...initial];
    const statements: string[] = [];
    let transactions = 0;

    const execute = async (query: CompiledQuery): Promise<QueryResult> => {
        const { text, values } = query;

        if (text.includes('"schema_migrations"')) {
            if (text.startsWith("INSERT")) {
                applied.push({ name: String(values[0]), applied_at: new Date("2026-12-11T12:00:00Z") });
                return { rows: [], rowCount: 1 };
            }

            if (text.startsWith("DELETE")) {
                applied = applied.filter((row) => row.name !== values[0]);
                return { rows: [], rowCount: 1 };
            }

            if (text.startsWith("SELECT") && text.includes("WHERE")) {
                return { rows: applied.filter((row) => row.name === values[0]), rowCount: 0 };
            }

            if (text.startsWith("SELECT")) {
                const rows = [...applied].sort((a, b) => a.name.localeCompare(b.name));
                return { rows, rowCount: rows.length };
            }
        }

        statements.push(text);
        return { rows: [], rowCount: 0 };
    };

    const database: Database = {
        execute,
        transaction: async (work) => {
            const snapshot = [...applied];
            transactions += 1;

            try {
                return await work({ execute });
            } catch (error) {
                applied = snapshot;
                throw error;
            }
        },
    };

    return {
        database,
        statements,
        appliedNames: () => applied.map((row) => row.name),
        transactions: () => transactions,
        // Simule une autre commande qui applique une migration pendant que celle-ci attend le verrou.
        markApplied: (name: string) => applied.push({ name, applied_at: new Date() }),
        markReverted: (name: string) => {
            applied = applied.filter((row) => row.name !== name);
        },
    };
}
