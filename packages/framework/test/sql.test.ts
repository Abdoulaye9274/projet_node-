import { describe, it, expect } from "vitest";
import { QueryBuilderError } from "../src/orm/query-errors.ts";
import { concat, identifier, joinSql, renderSql, sqlText, sqlValue } from "../src/orm/sql.ts";

describe("Assemblage SQL", () => {
    // Le cœur de la règle « aucune valeur concaténée » : une valeur reste à part et ne devient qu'un `$n`.
    // La numérotation se fait à la toute fin : les morceaux peuvent donc être assemblés dans n'importe quel ordre.
    it("remplace chaque valeur par $1, $2… dans l'ordre d'apparition, et la garde à part", () => {
        const fragment = concat(sqlText("a = "), sqlValue("x"), sqlText(" AND b = "), sqlValue(2));

        expect(renderSql(fragment)).toEqual({ text: "a = $1 AND b = $2", values: ["x", 2] });
    });

    // Test d'injection au plus bas niveau : tout le SQL du Query Builder passe par `renderSql`,
    // donc une valeur qui ne peut pas entrer dans le texte ici ne peut y entrer nulle part.
    it("ne recopie jamais une valeur dans le texte, même si elle ressemble à du SQL", () => {
        const attack = "'; DROP TABLE users; --";

        const rendered = renderSql(concat(sqlText("SELECT "), sqlValue(attack)));

        expect(rendered.text).toBe("SELECT $1");
        expect(rendered.values).toEqual([attack]);
    });

    it("sépare des morceaux par le séparateur donné", () => {
        const fragment = joinSql([sqlText("a"), sqlValue(1), sqlText("c")], ", ");

        expect(renderSql(fragment)).toEqual({ text: "a, $1, c", values: [1] });
    });

    it("ne produit rien à partir d'une liste vide de morceaux", () => {
        expect(renderSql(joinSql([], ", "))).toEqual({ text: "", values: [] });
    });
});

// PostgreSQL n'accepte pas de paramètre `$n` à la place d'un nom de table ou de colonne : un nom ne peut pas
// être lié comme une valeur. La protection est la vérification du nom (lettres, chiffres et _) et les guillemets doubles.
describe("Identifiants SQL", () => {
    it("met chaque partie entre guillemets doubles et les relie par un point", () => {
        expect(renderSql(identifier("journeys", "created_at")).text).toBe('"journeys"."created_at"');
    });

    it("accepte majuscules, chiffres et _ et un nom de 63 caractères", () => {
        const longest = "a".repeat(63);

        expect(renderSql(identifier("createdAt_2")).text).toBe('"createdAt_2"');
        expect(renderSql(identifier(longest)).text).toBe(`"${longest}"`);
    });

    it.each([
        ["vide", ""],
        ["avec une espace", "created at"],
        // L'attaque visée : un guillemet double fermerait l'identifiant, et la suite serait lue comme du SQL.
        ["avec un guillemet double", 'id"; DROP TABLE users; --'],
        ["avec un point", "journeys.id"],
        ["qui commence par un chiffre", "1column"],
        ["de plus de 63 caractères", "a".repeat(64)],
    ])("refuse un nom %s", (_label, name) => {
        expect(() => identifier(name)).toThrow(QueryBuilderError);
    });

    it("nomme l'identifiant refusé dans le message d'erreur", () => {
        expect(() => identifier("journeys", "bad name")).toThrow(
            "Identifiant SQL invalide : « bad name » (lettres, chiffres et _ uniquement, sans commencer par un chiffre, 63 caractères au plus).",
        );
    });

    it("nomme la classe d'erreur pour la reconnaître dans les journaux", () => {
        expect(() => identifier("")).toThrow(expect.objectContaining({ name: "QueryBuilderError" }));
    });
});
