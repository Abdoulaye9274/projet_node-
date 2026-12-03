import { describe, it, expect, expectTypeOf } from "vitest";
import { and, eq } from "../src/orm/conditions.ts";
import { QueryBuilderError } from "../src/orm/query-errors.ts";
import { defineTable, integer, nullable, text, timestamp, withDefault } from "../src/orm/schema.ts";
import { deleteFrom, insertInto, update, type InsertValues, type UpdateValues } from "../src/orm/write-queries.ts";

const userColumns = {
    id: withDefault(integer()),
    email: text(),
    display_name: text(),
    avatar_path: nullable(text()),
    created_at: withDefault(timestamp()),
};

const users = defineTable("users", userColumns);

const journeys = defineTable("journeys", {
    id: withDefault(integer()),
    author_id: integer(),
    title: text(),
    summary: nullable(text()),
    updated_at: withDefault(timestamp()),
});

const comments = defineTable("comments", {
    id: withDefault(integer()),
    journey_id: integer(),
    deleted_at: nullable(timestamp()),
});

// Une table dont toutes les colonnes sont remplies par la base.
const visits = defineTable("visits", {
    id: withDefault(integer()),
    visited_at: withDefault(timestamp()),
});

const now = new Date("2026-12-01T10:00:00Z");

describe("insertInto", () => {
    it("insère une ligne, chaque valeur en paramètre lié", () => {
        expect(insertInto(users, { email: "ada@example.com", display_name: "Ada" }).toSql()).toEqual({
            text: 'INSERT INTO "users" ("email", "display_name") VALUES ($1, $2)',
            values: ["ada@example.com", "Ada"],
        });
    });

    // Le nom affiché vient du corps de la requête : même test d'injection qu'en lecture, côté écriture.
    it("lie la valeur au lieu de la recopier, même si elle contient du SQL", () => {
        const attack = "Ada'); DROP TABLE users; --";

        expect(insertInto(users, { email: "ada@example.com", display_name: attack }).toSql()).toEqual({
            text: 'INSERT INTO "users" ("email", "display_name") VALUES ($1, $2)',
            values: ["ada@example.com", attack],
        });
    });

    it("n'écrit pas les colonnes undefined, et écrit null dans une colonne nullable", () => {
        const query = insertInto(users, {
            email: "ada@example.com",
            display_name: "Ada",
            avatar_path: null,
            created_at: undefined,
        });

        expect(query.toSql()).toEqual({
            text: 'INSERT INTO "users" ("email", "display_name", "avatar_path") VALUES ($1, $2, $3)',
            values: ["ada@example.com", "Ada", null],
        });
    });

    it("sans aucune colonne, laisse la base remplir toute la ligne", () => {
        expect(insertInto(visits, {}).toSql()).toEqual({ text: 'INSERT INTO "visits" DEFAULT VALUES', values: [] });
    });

    it("onConflictDoNothing n'insère rien, sans erreur, si la ligne viole une contrainte d'unicité", () => {
        expect(insertInto(users, { email: "ada@example.com", display_name: "Ada" }).onConflictDoNothing().toSql()).toEqual({
            text: 'INSERT INTO "users" ("email", "display_name") VALUES ($1, $2) ON CONFLICT DO NOTHING',
            values: ["ada@example.com", "Ada"],
        });
    });

    it("returning renvoie les colonnes demandées de la ligne insérée, typées", () => {
        const query = insertInto(users, { email: "ada@example.com", display_name: "Ada" })
            .onConflictDoNothing()
            .returning({ id: users.columns.id, createdAt: users.columns.created_at });

        expect(query.toSql()).toEqual({
            text: 'INSERT INTO "users" ("email", "display_name") VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING "users"."id" AS "id", "users"."created_at" AS "createdAt"',
            values: ["ada@example.com", "Ada"],
        });
        expect(query.parseRow({ id: 1, createdAt: now })).toEqual({ id: 1, createdAt: now });
        expectTypeOf(query.parseRow).returns.toEqualTypeOf<{ readonly id: number; readonly createdAt: Date }>();
    });

    it("est immuable : onConflictDoNothing renvoie une nouvelle requête", () => {
        const base = insertInto(users, { email: "ada@example.com", display_name: "Ada" });

        base.onConflictDoNothing();

        expect(base.toSql().text).toBe('INSERT INTO "users" ("email", "display_name") VALUES ($1, $2)');
    });

    it("copie les valeurs : modifier l'objet ensuite ne change pas la requête", () => {
        const values = { email: "ada@example.com", display_name: "Ada" };
        const query = insertInto(users, values);

        values.display_name = "Grace";

        expect(query.toSql().values).toEqual(["ada@example.com", "Ada"]);
    });
});

// Tests de types sans `@ts-expect-error` : le sujet (§2.11) compte chaque directive de suppression d'erreur
// comme un contournement. `toExtend` et `not.toExtend` vérifient la même chose, et `tsc` échoue si l'une est fausse.
describe("Types des valeurs à écrire", () => {
    it("à l'insertion, exige les colonnes obligatoires ; les autres sont facultatives", () => {
        // `branded` compare la forme finale du type, et non la façon dont il est écrit (ici une intersection).
        expectTypeOf<InsertValues<typeof userColumns>>().branded.toEqualTypeOf<{
            readonly email: string;
            readonly display_name: string;
            readonly id?: number | undefined;
            readonly avatar_path?: string | null | undefined;
            readonly created_at?: Date | undefined;
        }>();
    });

    it("à la modification, toutes les colonnes sont facultatives", () => {
        expectTypeOf<UpdateValues<typeof userColumns>>().toEqualTypeOf<{
            readonly id?: number | undefined;
            readonly email?: string | undefined;
            readonly display_name?: string | undefined;
            readonly avatar_path?: string | null | undefined;
            readonly created_at?: Date | undefined;
        }>();
    });

    it("refuse à la compilation une colonne obligatoire absente, ou une valeur du mauvais type", () => {
        type NewUser = InsertValues<typeof userColumns>;

        expectTypeOf<{ email: string; display_name: string }>().toExtend<NewUser>();
        expectTypeOf<{ email: string }>().not.toExtend<NewUser>();
        expectTypeOf<{ email: number; display_name: string }>().not.toExtend<NewUser>();
        expectTypeOf<{ email: string; display_name: string; id: null }>().not.toExtend<NewUser>();
    });

    it("n'accepte null que dans une colonne nullable", () => {
        type UserChanges = UpdateValues<typeof userColumns>;

        expectTypeOf<{ avatar_path: null }>().toExtend<UserChanges>();
        expectTypeOf<{ display_name: null }>().not.toExtend<UserChanges>();
    });
});

describe("update", () => {
    // La modification réservée à la propriétaire (§3.2) :
    // la condition sur `author_id` fait partie de l'UPDATE lui-même.
    it("modifie les colonnes données, sur les lignes choisies, en numérotant les valeurs dans l'ordre", () => {
        const query = update(journeys, { title: "Islande du Nord", updated_at: now })
            .where(eq(journeys.columns.id, 4))
            .where(eq(journeys.columns.author_id, 1));

        expect(query.toSql()).toEqual({
            text: 'UPDATE "journeys" SET "title" = $1, "updated_at" = $2 WHERE "journeys"."id" = $3 AND "journeys"."author_id" = $4',
            values: ["Islande du Nord", now, 4, 1],
        });
    });

    // undefined veut dire « non renseigné », null « vider la colonne » : un corps de requête partiel
    // (seulement le titre, par exemple) peut être passé tel quel.
    it("ne modifie pas les colonnes undefined, et peut remettre une colonne nullable à null", () => {
        const query = update(journeys, { title: "Islande", summary: null, updated_at: undefined }).where(
            eq(journeys.columns.id, 4),
        );

        expect(query.toSql()).toEqual({
            text: 'UPDATE "journeys" SET "title" = $1, "summary" = $2 WHERE "journeys"."id" = $3',
            values: ["Islande", null, 4],
        });
    });

    // §3.4 : un commentaire supprimé reste en base, et les listes l'écartent avec `isNull(deleted_at)`.
    it("sert aux suppressions logiques", () => {
        const query = update(comments, { deleted_at: now }).where(eq(comments.columns.id, 9));

        expect(query.toSql()).toEqual({
            text: 'UPDATE "comments" SET "deleted_at" = $1 WHERE "comments"."id" = $2',
            values: [now, 9],
        });
    });

    it("refuse une modification sans aucune colonne", () => {
        const error = new QueryBuilderError("update doit modifier au moins une colonne.");

        expect(() => update(journeys, {})).toThrow(error);
        expect(() => update(journeys, { title: undefined })).toThrow(error);
    });

    // Garde-fou contre un oubli classique : un UPDATE sans WHERE modifierait tous les carnets.
    it("refuse de s'exécuter sans where, mais accepte where(and()) qui vise volontairement toutes les lignes", () => {
        const query = update(journeys, { title: "Islande" });

        expect(() => query.toSql()).toThrow(
            new QueryBuilderError(
                "update sans where viserait toutes les lignes de « journeys » : ajouter where(...), ou where(and()) pour toutes les viser volontairement.",
            ),
        );
        expect(query.where(and()).toSql()).toEqual({
            text: 'UPDATE "journeys" SET "title" = $1 WHERE TRUE',
            values: ["Islande"],
        });
    });

    it("est immuable : where renvoie une nouvelle requête", () => {
        const base = update(journeys, { title: "Islande" });

        base.where(eq(journeys.columns.id, 4));

        expect(() => base.toSql()).toThrow(QueryBuilderError);
    });

    it("returning renvoie les colonnes demandées de chaque ligne modifiée", () => {
        const query = update(journeys, { title: "Islande" })
            .where(eq(journeys.columns.id, 4))
            .returning({ updatedAt: journeys.columns.updated_at });

        expect(query.toSql()).toEqual({
            text: 'UPDATE "journeys" SET "title" = $1 WHERE "journeys"."id" = $2 RETURNING "journeys"."updated_at" AS "updatedAt"',
            values: ["Islande", 4],
        });
        expect(query.parseRow({ updatedAt: now })).toEqual({ updatedAt: now });
    });
});

describe("deleteFrom", () => {
    it("supprime les lignes choisies", () => {
        expect(deleteFrom(comments).where(eq(comments.columns.id, 9)).toSql()).toEqual({
            text: 'DELETE FROM "comments" WHERE "comments"."id" = $1',
            values: [9],
        });
    });

    it("refuse de s'exécuter sans where, mais accepte where(and()) qui vise volontairement toutes les lignes", () => {
        expect(() => deleteFrom(comments).toSql()).toThrow(
            new QueryBuilderError(
                "deleteFrom sans where viserait toutes les lignes de « comments » : ajouter where(...), ou where(and()) pour toutes les viser volontairement.",
            ),
        );
        expect(deleteFrom(comments).where(and()).toSql()).toEqual({ text: 'DELETE FROM "comments" WHERE TRUE', values: [] });
    });

    it("est immuable : where renvoie une nouvelle requête", () => {
        const base = deleteFrom(comments);

        base.where(eq(comments.columns.id, 9));

        expect(() => base.toSql()).toThrow(QueryBuilderError);
    });

    it("returning renvoie les colonnes demandées de chaque ligne supprimée", () => {
        const query = deleteFrom(comments).where(eq(comments.columns.journey_id, 4)).returning({ id: comments.columns.id });

        expect(query.toSql()).toEqual({
            text: 'DELETE FROM "comments" WHERE "comments"."journey_id" = $1 RETURNING "comments"."id" AS "id"',
            values: [4],
        });
    });
});

describe("Vérification des colonnes et des valeurs", () => {
    it("refuse une colonne non déclarée, même quand TypeScript la laisse passer", () => {
        // TypeScript ne signale une propriété en trop que sur un objet écrit directement dans l'appel.
        // Un objet construit ailleurs, comme un corps de requête, passe la compilation : la vérification à l'exécution l'arrête.
        const body = { email: "ada@example.com", display_name: "Ada", role: "admin" };

        expect(() => insertInto(users, body)).toThrow(new QueryBuilderError("La table « users » n'a pas de colonne « role »."));
    });

    it("refuse un nom hérité de tous les objets JavaScript, qui n'est pas une colonne", () => {
        // `table.columns["toString"]` existe sur tout objet JavaScript :
        // sans `Object.hasOwn`, ce nom passerait pour une colonne.
        const values = { email: "ada@example.com", toString: () => "Ada" };

        expect(() => update(users, values)).toThrow(
            new QueryBuilderError("La table « users » n'a pas de colonne « toString »."),
        );
    });

    it("refuse une valeur que TypeScript accepte mais que la colonne rejette, sans la recopier dans le message", () => {
        // Pour TypeScript, NaN et 4.5 sont des `number` ; la colonne `integer()` n'accepte que des entiers.
        // NaN arrive vite, par exemple avec `Number("abc")` sur un paramètre d'URL.
        const error = new QueryBuilderError("La colonne « author_id » doit recevoir un entier.");

        expect(() => insertInto(journeys, { author_id: Number.NaN, title: "Islande" })).toThrow(error);
        expect(() => update(journeys, { author_id: 4.5 })).toThrow(error);
    });

    it("refuse un returning sans colonne", () => {
        const error = new QueryBuilderError("returning doit recevoir au moins une colonne.");

        expect(() => insertInto(visits, {}).returning({})).toThrow(error);
        expect(() => update(journeys, { title: "Islande" }).where(and()).returning({})).toThrow(error);
        expect(() => deleteFrom(comments).where(and()).returning({})).toThrow(error);
    });
});
