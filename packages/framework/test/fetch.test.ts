import { describe, it, expect, vi } from "vitest";
import { eq } from "../src/orm/conditions.ts";
import type { QueryExecutor } from "../src/orm/database.ts";
import { fetchAll, fetchFirst, fetchTotal, run } from "../src/orm/fetch.ts";
import { from } from "../src/orm/query-builder.ts";
import { QueryResultError } from "../src/orm/query-errors.ts";
import { defineTable, integer, text } from "../src/orm/schema.ts";
import { deleteFrom, insertInto } from "../src/orm/write-queries.ts";

const journeys = defineTable("journeys", { id: integer(), title: text() });

// Un faux exécuteur : les tests ne dépendent d'aucune base démarrée.
function fakeExecutor(rows: unknown[], rowCount = rows.length) {
    const execute = vi.fn<QueryExecutor["execute"]>().mockResolvedValue({ rows, rowCount });

    return { executor: { execute }, execute };
}

describe("fetchAll", () => {
    // Le passage du Query Builder à la couche de connexion : le texte et les valeurs partent séparément
    // vers `pg`, qui les transmet séparément à PostgreSQL.
    it("envoie le SQL et ses valeurs liées, et renvoie des lignes typées", async () => {
        const { executor, execute } = fakeExecutor([{ id: 1, title: "Islande" }]);

        const rows = await fetchAll(executor, from(journeys).where(eq(journeys.columns.id, 1)));

        expect(execute).toHaveBeenCalledWith({
            text: 'SELECT "journeys"."id" AS "id", "journeys"."title" AS "title" FROM "journeys" WHERE "journeys"."id" = $1',
            values: [1],
        });
        expect(rows).toEqual([{ id: 1, title: "Islande" }]);
    });

    // `id` arrive ici en texte, comme le ferait une colonne `bigint` : l'erreur est levée au lieu de laisser
    // circuler une chaîne typée `number`.
    it("lève une QueryResultError si une ligne ne correspond pas au schéma", async () => {
        const { executor } = fakeExecutor([{ id: "1", title: "Islande" }]);

        await expect(fetchAll(executor, from(journeys))).rejects.toBeInstanceOf(QueryResultError);
    });
});

describe("fetchFirst", () => {
    it("limite la requête à une ligne et renvoie cette ligne", async () => {
        const { executor, execute } = fakeExecutor([{ id: 1, title: "Islande" }]);

        const row = await fetchFirst(executor, from(journeys));

        expect(execute.mock.calls[0]?.[0].values).toEqual([1]);
        expect(row).toEqual({ id: 1, title: "Islande" });
    });

    it("renvoie undefined quand la requête ne renvoie aucune ligne", async () => {
        const { executor } = fakeExecutor([]);

        expect(await fetchFirst(executor, from(journeys))).toBeUndefined();
    });
});

describe("fetchTotal", () => {
    it("envoie la requête de comptage, sans la pagination, et renvoie le total", async () => {
        const { executor, execute } = fakeExecutor([{ total: 42 }]);

        const total = await fetchTotal(executor, from(journeys).limit(10).offset(20));

        expect(execute).toHaveBeenCalledWith({
            text: 'SELECT CAST(COUNT(*) AS integer) AS "total" FROM (SELECT "journeys"."id" AS "id", "journeys"."title" AS "title" FROM "journeys") AS "counted"',
            values: [],
        });
        expect(total).toBe(42);
    });

    it("renvoie 0 si la base ne renvoie aucune ligne", async () => {
        const { executor } = fakeExecutor([]);

        expect(await fetchTotal(executor, from(journeys))).toBe(0);
    });
});

describe("run", () => {
    it("envoie la requête d'écriture et renvoie le nombre de lignes touchées", async () => {
        const { executor, execute } = fakeExecutor([], 1);

        const deleted = await run(executor, deleteFrom(journeys).where(eq(journeys.columns.id, 3)));

        expect(execute).toHaveBeenCalledWith({ text: 'DELETE FROM "journeys" WHERE "journeys"."id" = $1', values: [3] });
        expect(deleted).toBe(1);
    });

    // C'est ainsi que l'application sait, en une seule requête, qu'un carnet n'existe pas ou n'appartient pas
    // à l'utilisateur (condition sur l'auteur).
    it("renvoie 0 quand aucune ligne ne correspond aux conditions", async () => {
        const { executor } = fakeExecutor([], 0);

        expect(await run(executor, deleteFrom(journeys).where(eq(journeys.columns.id, 3)))).toBe(0);
    });
});

describe("Écriture avec returning", () => {
    const insertion = insertInto(journeys, { id: 7, title: "Islande" }).onConflictDoNothing();

    it("fetchAll lit et vérifie les lignes renvoyées par returning", async () => {
        const { executor, execute } = fakeExecutor([{ id: 7 }]);

        const [created] = await fetchAll(executor, insertion.returning({ id: journeys.columns.id }));

        expect(execute.mock.calls[0]?.[0].text).toBe(
            'INSERT INTO "journeys" ("id", "title") VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING "journeys"."id" AS "id"',
        );
        expect(created).toEqual({ id: 7 });
    });

    // L'inscription avec un courriel déjà pris (§3.1) : aucune ligne = conflit. L'application n'a pas à lire
    // les codes d'erreur de `pg`, et il n'y a pas de course entre une vérification préalable et l'insertion.
    it("ne renvoie aucune ligne quand onConflictDoNothing a écarté un doublon", async () => {
        const { executor } = fakeExecutor([]);

        const [created] = await fetchAll(executor, insertion.returning({ id: journeys.columns.id }));

        expect(created).toBeUndefined();
    });
});
