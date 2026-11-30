import { describe, it, expect, expectTypeOf } from "vitest";
import { contains, eq, isNull, or } from "../src/orm/conditions.ts";
import { from } from "../src/orm/query-builder.ts";
import { QueryBuilderError, QueryResultError } from "../src/orm/query-errors.ts";
import { defineTable, integer, nullable, text, timestamp } from "../src/orm/schema.ts";

const users = defineTable("users", {
    id: integer(),
    email: text(),
    display_name: nullable(text()),
});

const journeys = defineTable("journeys", {
    id: integer(),
    title: text(),
    created_at: timestamp(),
});

describe("SELECT : colonnes", () => {
    it("renvoie par défaut toutes les colonnes déclarées, chacune sous son nom", () => {
        expect(from(users).toSql()).toEqual({
            text: 'SELECT "users"."id" AS "id", "users"."email" AS "email", "users"."display_name" AS "display_name" FROM "users"',
            values: [],
        });
    });

    it("select remplace les colonnes, et chaque clé devient le nom du champ", () => {
        const query = from(journeys).select({ id: journeys.columns.id, createdAt: journeys.columns.created_at });

        expect(query.toSql().text).toBe(
            'SELECT "journeys"."id" AS "id", "journeys"."created_at" AS "createdAt" FROM "journeys"',
        );
    });

    it("refuse une sélection vide", () => {
        expect(() => from(users).select({})).toThrow(
            new QueryBuilderError("select doit recevoir au moins une colonne."),
        );
    });

    it("refuse un nom de champ qui n'est pas un identifiant valide", () => {
        const query = from(users).select({ "id; DROP TABLE users": users.columns.id });

        expect(() => query.toSql()).toThrow(QueryBuilderError);
    });
});

describe("SELECT : conditions", () => {
    it("combine plusieurs where avec AND", () => {
        const query = from(users)
            .select({ id: users.columns.id })
            .where(eq(users.columns.email, "ana@example.com"))
            .where(or(isNull(users.columns.display_name), contains(users.columns.display_name, "Ana")));

        expect(query.toSql()).toEqual({
            text: 'SELECT "users"."id" AS "id" FROM "users" WHERE "users"."email" = $1 AND ("users"."display_name" IS NULL OR "users"."display_name" ILIKE $2)',
            values: ["ana@example.com", "%Ana%"],
        });
    });

    it("ne recopie jamais une valeur reçue dans le SQL", () => {
        const attack = "' OR 1=1; --";

        const { text, values } = from(users).select({ id: users.columns.id }).where(eq(users.columns.email, attack)).toSql();

        expect(text).not.toContain(attack);
        expect(values).toEqual([attack]);
    });
});

describe("SELECT : tri et pagination", () => {
    it("trie par ordre croissant par défaut, et enchaîne les critères dans l'ordre", () => {
        const query = from(journeys)
            .select({ id: journeys.columns.id })
            .orderBy(journeys.columns.created_at, "desc")
            .orderBy(journeys.columns.id);

        expect(query.toSql().text).toBe(
            'SELECT "journeys"."id" AS "id" FROM "journeys" ORDER BY "journeys"."created_at" DESC, "journeys"."id" ASC',
        );
    });

    it("lie la limite et le décalage, numérotés après les valeurs des conditions", () => {
        const query = from(journeys)
            .select({ id: journeys.columns.id })
            .where(eq(journeys.columns.title, "Islande"))
            .limit(20)
            .offset(40);

        expect(query.toSql()).toEqual({
            text: 'SELECT "journeys"."id" AS "id" FROM "journeys" WHERE "journeys"."title" = $1 LIMIT $2 OFFSET $3',
            values: ["Islande", 20, 40],
        });
    });

    it("accepte une limite et un décalage nuls", () => {
        expect(from(journeys).select({ id: journeys.columns.id }).limit(0).offset(0).toSql().values).toEqual([0, 0]);
    });

    it.each([-1, 2.5, Number.NaN, Number.POSITIVE_INFINITY])("refuse la limite et le décalage %s", (count) => {
        const query = from(journeys);

        expect(() => query.limit(count)).toThrow(new QueryBuilderError("limit doit être un entier positif ou nul."));
        expect(() => query.offset(count)).toThrow(new QueryBuilderError("offset doit être un entier positif ou nul."));
    });
});

describe("SELECT : immuabilité", () => {
    it("chaque méthode renvoie une nouvelle requête et laisse l'originale intacte", () => {
        const base = from(journeys).select({ id: journeys.columns.id });

        const filtered = base.where(eq(journeys.columns.title, "Islande")).orderBy(journeys.columns.id).limit(5);

        expect(base.toSql()).toEqual({ text: 'SELECT "journeys"."id" AS "id" FROM "journeys"', values: [] });
        expect(filtered.toSql().values).toEqual(["Islande", 5]);
    });
});

describe("SELECT : lecture des résultats", () => {
    const query = from(users).select({ id: users.columns.id, name: users.columns.display_name });

    it("convertit une ligne en objet typé d'après la sélection", () => {
        const row = query.parseRow({ id: 1, name: null });

        expect(row).toEqual({ id: 1, name: null });
        expectTypeOf(row).toEqualTypeOf<{ readonly id: number; readonly name: string | null }>();
    });

    it("ne garde que les champs sélectionnés", () => {
        expect(query.parseRow({ id: 1, name: "Ana", password_hash: "secret" })).toEqual({ id: 1, name: "Ana" });
    });

    it.each([null, "ligne", 42])("refuse une ligne qui n'est pas un objet : %s", (row) => {
        expect(() => query.parseRow(row)).toThrow(
            new QueryResultError("La base a renvoyé une ligne qui n'est pas un objet."),
        );
    });

    it("refuse une ligne à laquelle il manque un champ sélectionné", () => {
        expect(() => query.parseRow({ id: 1 })).toThrow(
            new QueryResultError("La colonne « name » est absente du résultat."),
        );
    });

    it("refuse une valeur du mauvais type, sans la révéler dans le message", () => {
        const error = (() => {
            try {
                query.parseRow({ id: "ana@example.com", name: "Ana" });
            } catch (caught) {
                return caught;
            }
            throw new Error("parseRow aurait dû lever une QueryResultError");
        })();

        expect(error).toBeInstanceOf(QueryResultError);
        expect(error).toMatchObject({
            name: "QueryResultError",
            message: "La colonne « id » devrait contenir un entier.",
        });
    });
});
