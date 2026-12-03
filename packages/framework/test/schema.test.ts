import { describe, it, expect, expectTypeOf } from "vitest";
import { QueryBuilderError } from "../src/orm/query-errors.ts";
import {
    boolean,
    columnSql,
    defineTable,
    integer,
    nullable,
    orNull,
    text,
    timestamp,
    withDefault,
    type Column,
} from "../src/orm/schema.ts";
import { renderSql } from "../src/orm/sql.ts";

describe("Types de colonnes", () => {
    it("integer accepte un entier et refuse le reste", () => {
        const type = integer();

        expect(type.check(42)).toBe(true);
        expect(type.check(4.2)).toBe(false);
        // pg renvoie un `bigint` en texte : refuser "42" révèle un schéma mal déclaré,
        // au lieu de laisser passer une chaîne.
        expect(type.check("42")).toBe(false);
        expect(type.check(null)).toBe(false);
        expect(type.description).toBe("un entier");
    });

    it("text accepte une chaîne et refuse le reste", () => {
        const type = text();

        expect(type.check("Islande")).toBe(true);
        expect(type.check(42)).toBe(false);
        expect(type.description).toBe("un texte");
    });

    it("boolean accepte un booléen et refuse le reste", () => {
        const type = boolean();

        expect(type.check(false)).toBe(true);
        expect(type.check("false")).toBe(false);
        expect(type.description).toBe("un booléen");
    });

    it("timestamp accepte une Date et refuse une date écrite en texte", () => {
        const type = timestamp();

        expect(type.check(new Date("2026-11-24T10:00:00Z"))).toBe(true);
        expect(type.check("2026-11-24T10:00:00Z")).toBe(false);
        expect(type.description).toBe("une date");
    });

    it("nullable accepte null en plus des valeurs du type d'origine", () => {
        const type = nullable(text());

        expect(type.check(null)).toBe(true);
        expect(type.check("Islande")).toBe(true);
        expect(type.check(undefined)).toBe(false);
        expect(type.check(42)).toBe(false);
        expect(type.description).toBe("un texte ou null");
    });

    it("nullable renvoie tel quel un type qui accepte déjà null", () => {
        const once = nullable(text());

        expect(nullable(once)).toBe(once);
        expect(nullable(once).description).toBe("un texte ou null");
    });

    // `hasDefault` sert au typage : c'est lui qui rend `id` ou `created_at` facultatifs dans `insertInto`.
    it("withDefault garde le type d'origine et marque la colonne comme remplie par la base", () => {
        const type = withDefault(integer());

        expect(type.hasDefault).toBe(true);
        expect(type.check(42)).toBe(true);
        expect(type.check(null)).toBe(false);
        expect(type.description).toBe("un entier");
        expect(integer().hasDefault).toBeUndefined();
        expectTypeOf(defineTable("visits", { id: type }).columns.id).toEqualTypeOf<Column<number>>();
    });
});

describe("Déclaration d'une table", () => {
    const journeys = defineTable("journeys", {
        id: integer(),
        summary: nullable(text()),
    });

    it("expose une colonne par clé déclarée, rattachée à sa table", () => {
        expect(journeys.name).toBe("journeys");
        expect(journeys.columns.id).toMatchObject({ kind: "column", table: "journeys", name: "id" });
        expect(journeys.columns.summary).toMatchObject({ table: "journeys", name: "summary" });
    });

    // Ce typage alimente tout le reste : le type des lignes lues, et le refus à la compilation de `eq(id, "texte")`.
    it("donne à chaque colonne le type TypeScript de sa déclaration", () => {
        expectTypeOf(journeys.columns.id).toEqualTypeOf<Column<number>>();
        expectTypeOf(journeys.columns.summary).toEqualTypeOf<Column<string | null>>();
    });

    it("écrit une colonne sous son nom qualifié", () => {
        expect(renderSql(columnSql(journeys.columns.summary)).text).toBe('"journeys"."summary"');
    });

    it("orNull donne la même colonne, qui accepte en plus null", () => {
        const title = defineTable("steps", { title: text() }).columns.title;
        const optionalTitle = orNull(title);

        expect(optionalTitle).toMatchObject({ kind: "column", table: "steps", name: "title" });
        expect(optionalTitle.type.check(null)).toBe(true);
        expect(optionalTitle.type.check("Reykjavik")).toBe(true);
        expect(title.type.check(null)).toBe(false);
        expectTypeOf(optionalTitle).toEqualTypeOf<Column<string | null>>();
    });

    // Les tables sont déclarées au chargement du module : un nom invalide fait échouer le démarrage,
    // et non la première requête d'un utilisateur.
    it("refuse un nom de table invalide dès la déclaration", () => {
        expect(() => defineTable("journeys; DROP TABLE users", { id: integer() })).toThrow(QueryBuilderError);
    });

    it("refuse un nom de colonne invalide dès la déclaration", () => {
        expect(() => defineTable("journeys", { "created at": timestamp() })).toThrow(QueryBuilderError);
    });

    it("refuse une table sans colonne", () => {
        expect(() => defineTable("journeys", {})).toThrow(
            new QueryBuilderError("La table « journeys » doit déclarer au moins une colonne."),
        );
    });
});
