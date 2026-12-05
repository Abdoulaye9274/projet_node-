import { describe, it, expect, expectTypeOf } from "vitest";
import {
    avg,
    count,
    countAll,
    countDistinct,
    expressionSql,
    max,
    min,
    sum,
    type Aggregate,
    type Expression,
} from "../src/orm/expressions.ts";
import { defineTable, integer, nullable, text, timestamp } from "../src/orm/schema.ts";
import { renderSql } from "../src/orm/sql.ts";

const steps = defineTable("steps", {
    id: integer(),
    position: integer(),
    title: text(),
    taken_at: nullable(timestamp()),
});

function render(expression: Expression<unknown>) {
    return renderSql(expressionSql(expression));
}

// Les CAST sont voulus : COUNT renvoie un `bigint`, SUM et AVG un `bigint` ou un `numeric`, que pg transmet en texte.
// Convertis en SQL, ils arrivent directement sous forme de nombres JavaScript.
describe("Agrégats : SQL produit", () => {
    it.each([
        ["countAll", countAll(), "CAST(COUNT(*) AS integer)"],
        ["count", count(steps.columns.title), 'CAST(COUNT("steps"."title") AS integer)'],
        ["countDistinct", countDistinct(steps.columns.id), 'CAST(COUNT(DISTINCT "steps"."id") AS integer)'],
        ["sum", sum(steps.columns.position), 'CAST(SUM("steps"."position") AS double precision)'],
        ["avg", avg(steps.columns.position), 'CAST(AVG("steps"."position") AS double precision)'],
        ["min", min(steps.columns.taken_at), 'MIN("steps"."taken_at")'],
        ["max", max(steps.columns.title), 'MAX("steps"."title")'],
    ])("%s", (_name, aggregate, sql) => {
        expect(render(aggregate)).toEqual({ text: sql, values: [] });
    });

    it("une colonne s'écrit sous son nom qualifié", () => {
        expect(render(steps.columns.title)).toEqual({ text: '"steps"."title"', values: [] });
    });
});

describe("Agrégats : types des résultats", () => {
    it("les comptes renvoient un entier, jamais null", () => {
        const type = countDistinct(steps.columns.id).type;

        expect(type.check(3)).toBe(true);
        expect(type.check("3")).toBe(false);
        expect(type.check(null)).toBe(false);
        expectTypeOf(countAll()).toEqualTypeOf<Aggregate<number>>();
        expectTypeOf(count(steps.columns.title)).toEqualTypeOf<Aggregate<number>>();
    });

    it("sum et avg renvoient un nombre, ou null s'il n'y a aucune valeur", () => {
        const type = avg(steps.columns.position).type;

        expect(type.check(2.5)).toBe(true);
        expect(type.check(null)).toBe(true);
        expect(type.check("2.5")).toBe(false);
        expect(type.description).toBe("un nombre ou null");
        expectTypeOf(sum(steps.columns.position)).toEqualTypeOf<Aggregate<number | null>>();
    });

    it("min et max gardent le type de la colonne, et acceptent null", () => {
        const type = max(steps.columns.title).type;

        expect(type.check("Reykjavik")).toBe(true);
        expect(type.check(null)).toBe(true);
        expect(type.check(42)).toBe(false);
        expect(type.description).toBe("un texte ou null");
        expectTypeOf(min(steps.columns.title)).toEqualTypeOf<Aggregate<string | null>>();
    });

    it("min d'une colonne déjà nullable n'ajoute pas un second « ou null »", () => {
        expect(min(steps.columns.taken_at).type.description).toBe("une date ou null");
        expectTypeOf(min(steps.columns.taken_at)).toEqualTypeOf<Aggregate<Date | null>>();
    });
});
