import { describe, it, expect } from "vitest";
import {
    and,
    conditionToSql,
    contains,
    eq,
    eqColumn,
    fullTextSearch,
    gt,
    gte,
    ilike,
    inList,
    isNotNull,
    isNull,
    like,
    lt,
    lte,
    ne,
    or,
    type Condition,
} from "../src/orm/conditions.ts";
import { defineTable, integer, nullable, text } from "../src/orm/schema.ts";
import { renderSql } from "../src/orm/sql.ts";

const journeys = defineTable("journeys", {
    id: integer(),
    title: text(),
    summary: nullable(text()),
    visibility: text(),
});

const { id, title, summary, visibility } = journeys.columns;

const steps = defineTable("steps", {
    journey_id: integer(),
    previous_step_id: nullable(integer()),
});

function render(condition: Condition) {
    return renderSql(conditionToSql(condition));
}

describe("Comparaisons", () => {
    it.each([
        ["eq", eq(id, 7), "="],
        ["ne", ne(id, 7), "<>"],
        ["lt", lt(id, 7), "<"],
        ["lte", lte(id, 7), "<="],
        ["gt", gt(id, 7), ">"],
        ["gte", gte(id, 7), ">="],
    ])("%s compare la colonne à une valeur liée", (_name, condition, operator) => {
        expect(render(condition)).toEqual({ text: `"journeys"."id" ${operator} $1`, values: [7] });
    });

    // Un filtre comme la visibilité vient du client (`?visibility=…`) : c'est le cas d'injection le plus direct.
    it("lie la valeur au lieu de la recopier, même si elle contient du SQL", () => {
        const attack = "public' OR '1'='1";

        expect(render(eq(visibility, attack))).toEqual({
            text: '"journeys"."visibility" = $1',
            values: [attack],
        });
    });
});

describe("Comparaison de deux colonnes", () => {
    it("eqColumn compare deux colonnes sans aucune valeur liée", () => {
        expect(render(eqColumn(steps.columns.journey_id, id))).toEqual({
            text: '"steps"."journey_id" = "journeys"."id"',
            values: [],
        });
    });

    it("eqColumn accepte une colonne nullable d'un côté ou de l'autre", () => {
        expect(render(eqColumn(steps.columns.previous_step_id, id)).text).toBe(
            '"steps"."previous_step_id" = "journeys"."id"',
        );
        expect(render(eqColumn(id, steps.columns.previous_step_id)).text).toBe(
            '"journeys"."id" = "steps"."previous_step_id"',
        );
    });
});

describe("Recherche de texte", () => {
    it("cherche en plein texte dans plusieurs colonnes, en traitant les champs nullables", () => {
        expect(render(fullTextSearch([title, summary], "voyage Japon"))).toEqual({
            text: "to_tsvector('french', COALESCE(\"journeys\".\"title\", '') || ' ' || COALESCE(\"journeys\".\"summary\", '')) @@ plainto_tsquery('french', $1)",
            values: ["voyage Japon"],
        });
    });

    it("lie le texte recherché et conserve la numérotation dans une condition composée", () => {
        const attack = "Japon'); DROP TABLE journeys; --";
        const result = render(and(eq(visibility, "public"), fullTextSearch([title], attack)));

        expect(result.text).toBe(
            "(\"journeys\".\"visibility\" = $1 AND to_tsvector('french', COALESCE(\"journeys\".\"title\", '')) @@ plainto_tsquery('french', $2))",
        );
        expect(result.values).toEqual(["public", attack]);
        expect(result.text).not.toContain(attack);
    });

    it("une recherche plein texte sans colonne ne correspond à aucune ligne", () => {
        expect(render(fullTextSearch([], "Japon"))).toEqual({ text: "FALSE", values: [] });
    });

    it("la recherche plein texte copie la liste des colonnes", () => {
        const columns = [title, summary];
        const condition = fullTextSearch(columns, "Japon");
        columns.length = 0;

        expect(render(condition).text).toContain('"journeys"."title"');
        expect(render(condition).text).toContain('"journeys"."summary"');
    });

    it("like et ilike lient le motif tel quel", () => {
        expect(render(like(title, "Is%"))).toEqual({ text: '"journeys"."title" LIKE $1', values: ["Is%"] });
        expect(render(ilike(summary, "%nord%"))).toEqual({
            text: '"journeys"."summary" ILIKE $1',
            values: ["%nord%"],
        });
    });

    it("contains cherche le texte n'importe où, sans tenir compte de la casse", () => {
        expect(render(contains(title, "islande"))).toEqual({
            text: '"journeys"."title" ILIKE $1',
            values: ["%islande%"],
        });
    });

    // Ce n'est pas une injection, la valeur reste liée. Mais sans échappement, une recherche « 50% » trouverait
    // tout ce qui contient 50, et « _ » remplacerait n'importe quel caractère.
    it("contains échappe %, _ et \\ pour les chercher littéralement", () => {
        expect(render(contains(title, "50%_off\\")).values).toEqual(["%50\\%\\_off\\\\%"]);
    });
});

describe("Valeurs nulles et listes", () => {
    it("isNull et isNotNull n'ont aucune valeur liée", () => {
        expect(render(isNull(summary))).toEqual({ text: '"journeys"."summary" IS NULL', values: [] });
        expect(render(isNotNull(summary))).toEqual({ text: '"journeys"."summary" IS NOT NULL', values: [] });
    });

    it("inList lie chaque valeur de la liste", () => {
        expect(render(inList(visibility, ["public", "unlisted"]))).toEqual({
            text: '"journeys"."visibility" IN ($1, $2)',
            values: ["public", "unlisted"],
        });
    });

    // `IN ()` est une erreur de syntaxe en SQL : une liste vide venue d'un filtre ne doit pas faire échouer la requête.
    it("inList avec une liste vide ne correspond à aucune ligne", () => {
        expect(render(inList(visibility, []))).toEqual({ text: "FALSE", values: [] });
    });

    it("inList copie la liste : la modifier ensuite ne change pas la condition", () => {
        const values = ["public"];
        const condition = inList(visibility, values);

        values.push("private");

        expect(render(condition).values).toEqual(["public"]);
    });
});

describe("Combinaisons ET / OU", () => {
    it("and et or entourent leurs conditions de parenthèses", () => {
        expect(render(and(eq(id, 1), eq(visibility, "public")))).toEqual({
            text: '("journeys"."id" = $1 AND "journeys"."visibility" = $2)',
            values: [1, "public"],
        });
        expect(render(or(isNull(summary), contains(summary, "nord")))).toEqual({
            text: '("journeys"."summary" IS NULL OR "journeys"."summary" ILIKE $1)',
            values: ["%nord%"],
        });
    });

    // Les parenthèses sont une question de sécurité : sans elles, `public AND titre OR résumé` se lirait
    // `(public AND titre) OR résumé`, et un carnet privé ressortirait par la seconde branche.
    it("garde le sens des conditions imbriquées et numérote les valeurs dans l'ordre", () => {
        const condition = and(eq(visibility, "public"), or(contains(title, "lac"), contains(summary, "lac")));

        expect(render(condition)).toEqual({
            text: '("journeys"."visibility" = $1 AND ("journeys"."title" ILIKE $2 OR "journeys"."summary" ILIKE $3))',
            values: ["public", "%lac%", "%lac%"],
        });
    });

    // `and()` sert aussi à viser volontairement toutes les lignes d'un update ou d'un deleteFrom : `where(and())`.
    it("and sans condition est toujours vraie, or sans condition toujours fausse", () => {
        expect(render(and())).toEqual({ text: "TRUE", values: [] });
        expect(render(or())).toEqual({ text: "FALSE", values: [] });
    });
});
