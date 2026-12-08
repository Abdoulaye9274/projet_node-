import { describe, expect, expectTypeOf, it } from "vitest";
import { v, type Infer, type ValidationResult } from "../src/index.ts";

// Raccourcis : la valeur obtenue quand la validation réussit, les erreurs quand elle échoue.
function accepted<T>(result: ValidationResult<T>): T {
    if (!result.ok) {
        throw new Error(`validation refusée : ${JSON.stringify(result.issues)}`);
    }
    return result.value;
}

function refused<T>(result: ValidationResult<T>) {
    if (result.ok) {
        throw new Error("validation acceptée alors qu'elle devait échouer");
    }
    return result.issues;
}

describe("v.string", () => {
    it("accepte une chaîne et refuse les autres types", () => {
        expect(accepted(v.validate(v.string(), "Lisbonne"))).toBe("Lisbonne");
        expect(refused(v.validate(v.string(), 42))).toEqual([
            { field: "", message: "doit être une chaîne de caractères" },
        ]);
        expect(refused(v.validate(v.string(), null))[0]?.message).toBe("doit être une chaîne de caractères");
    });

    it("refuse une valeur absente", () => {
        expect(refused(v.validate(v.string(), undefined))).toEqual([{ field: "", message: "est obligatoire" }]);
    });

    it("vérifie les longueurs minimale et maximale, bornes incluses", () => {
        const title = v.string({ minLength: 2, maxLength: 4 });

        expect(accepted(v.validate(title, "ab"))).toBe("ab");
        expect(accepted(v.validate(title, "abcd"))).toBe("abcd");
        expect(refused(v.validate(title, "a"))[0]?.message).toBe("doit contenir au moins 2 caractères");
        expect(refused(v.validate(title, "abcde"))[0]?.message).toBe("doit contenir au plus 4 caractères");
    });

    it("accorde « caractère » au singulier pour 0 et 1", () => {
        expect(refused(v.validate(v.string({ minLength: 1 }), ""))[0]?.message).toBe(
            "doit contenir au moins 1 caractère",
        );
        expect(refused(v.validate(v.string({ maxLength: 0 }), "a"))[0]?.message).toBe(
            "doit contenir au plus 0 caractère",
        );
    });

    it("compte les caractères comme PostgreSQL : un emoji compte pour un", () => {
        // Pour JavaScript, "🗺" occupe 2 unités UTF-16 ; pour la base, c'est un seul caractère.
        expect("🗺".length).toBe(2);
        expect(accepted(v.validate(v.string({ maxLength: 1 }), "🗺"))).toBe("🗺");
    });

    it("vérifie l'expression régulière", () => {
        const slug = v.string({ pattern: /^[a-z-]+$/ });

        expect(accepted(v.validate(slug, "tour-du-monde"))).toBe("tour-du-monde");
        expect(refused(v.validate(slug, "Tour du monde"))).toEqual([
            { field: "", message: "n'a pas le format attendu" },
        ]);
    });

    it("vérifie la longueur avant l'expression régulière", () => {
        const code = v.string({ maxLength: 3, pattern: /^\d+$/ });

        expect(refused(v.validate(code, "12345"))[0]?.message).toBe("doit contenir au plus 3 caractères");
    });

    it("refuse les options incohérentes dès la déclaration", () => {
        expect(() => v.string({ minLength: -1 })).toThrow("v.string : minLength doit être un entier positif ou nul.");
        expect(() => v.string({ maxLength: 1.5 })).toThrow("v.string : maxLength doit être un entier positif ou nul.");
        expect(() => v.string({ minLength: 5, maxLength: 2 })).toThrow(
            "v.string : minLength ne peut pas dépasser maxLength.",
        );
    });

    it("refuse une expression avec le drapeau g ou y, dont le résultat dépendrait de l'appel précédent", () => {
        expect(() => v.string({ pattern: /a/g })).toThrow("v.string : pattern ne doit avoir ni le drapeau g ni le drapeau y.");
        expect(() => v.string({ pattern: /a/y })).toThrow("v.string : pattern ne doit avoir ni le drapeau g ni le drapeau y.");
    });
});

describe("v.integer", () => {
    it("accepte un entier et refuse les décimaux, le texte et les entiers trop grands", () => {
        expect(accepted(v.validate(v.integer(), 12))).toBe(12);
        expect(accepted(v.validate(v.integer(), -3))).toBe(-3);
        expect(refused(v.validate(v.integer(), 1.5))).toEqual([{ field: "", message: "doit être un entier" }]);
        expect(refused(v.validate(v.integer(), "12"))[0]?.message).toBe("doit être un entier");
        // Au-delà de Number.MAX_SAFE_INTEGER, deux entiers différents peuvent avoir la même valeur en JavaScript.
        expect(refused(v.validate(v.integer(), 2 ** 53))[0]?.message).toBe("doit être un entier");
    });

    it("vérifie les bornes, incluses", () => {
        const page = v.integer({ min: 1, max: 100 });

        expect(accepted(v.validate(page, 1))).toBe(1);
        expect(accepted(v.validate(page, 100))).toBe(100);
        expect(refused(v.validate(page, 0))[0]?.message).toBe("doit être supérieur ou égal à 1");
        expect(refused(v.validate(page, 101))[0]?.message).toBe("doit être inférieur ou égal à 100");
    });

    it("vérifie le signe, strictement", () => {
        expect(accepted(v.validate(v.integer({ sign: "positive" }), 1))).toBe(1);
        expect(refused(v.validate(v.integer({ sign: "positive" }), 0))[0]?.message).toBe("doit être strictement positif");
        expect(accepted(v.validate(v.integer({ sign: "negative" }), -1))).toBe(-1);
        expect(refused(v.validate(v.integer({ sign: "negative" }), 0))[0]?.message).toBe("doit être strictement négatif");
    });

    it("convertit un entier écrit en texte seulement avec fromString", () => {
        const id = v.integer({ min: 1, fromString: true });

        expect(accepted(v.validate(id, "42"))).toBe(42);
        expect(accepted(v.validate(id, 42))).toBe(42);
        expect(refused(v.validate(id, "0"))[0]?.message).toBe("doit être supérieur ou égal à 1");
    });

    it("ne convertit que le texte qui a exactement la forme d'un entier", () => {
        const id = v.integer({ fromString: true });

        for (const text of ["", " 4", "4 ", "4.0", "1e3", "0x10", "abc", "99999999999999999999"]) {
            expect(refused(v.validate(id, text))[0]?.message).toBe("doit être un entier");
        }
    });

    it("refuse des bornes non finies ou inversées dès la déclaration", () => {
        expect(() => v.integer({ min: Number.NaN })).toThrow("v.integer : min doit être un nombre fini.");
        expect(() => v.integer({ max: Infinity })).toThrow("v.integer : max doit être un nombre fini.");
        expect(() => v.integer({ min: 10, max: 1 })).toThrow("v.integer : min ne peut pas dépasser max.");
    });
});

describe("v.number", () => {
    it("accepte un décimal fini", () => {
        expect(accepted(v.validate(v.number(), 4.75))).toBe(4.75);
        expect(refused(v.validate(v.number(), Number.NaN))).toEqual([{ field: "", message: "doit être un nombre" }]);
        expect(refused(v.validate(v.number(), Infinity))[0]?.message).toBe("doit être un nombre");
        expect(refused(v.validate(v.number(), "4.75"))[0]?.message).toBe("doit être un nombre");
    });

    it("vérifie bornes et signe", () => {
        const latitude = v.number({ min: -90, max: 90 });

        expect(refused(v.validate(latitude, -90.5))[0]?.message).toBe("doit être supérieur ou égal à -90");
        expect(refused(v.validate(latitude, 90.5))[0]?.message).toBe("doit être inférieur ou égal à 90");
        expect(refused(v.validate(v.number({ sign: "positive" }), 0))[0]?.message).toBe("doit être strictement positif");
    });

    it("convertit un décimal écrit en texte avec fromString", () => {
        const price = v.number({ fromString: true });

        expect(accepted(v.validate(price, "-12.5"))).toBe(-12.5);
        expect(refused(v.validate(price, "12,5"))[0]?.message).toBe("doit être un nombre");
        expect(refused(v.validate(price, "Infinity"))[0]?.message).toBe("doit être un nombre");
    });

    it("refuse des bornes incohérentes dès la déclaration", () => {
        expect(() => v.number({ min: 1, max: 0 })).toThrow("v.number : min ne peut pas dépasser max.");
    });
});

describe("v.boolean", () => {
    it("accepte true et false, et refuse le reste", () => {
        expect(accepted(v.validate(v.boolean(), true))).toBe(true);
        expect(accepted(v.validate(v.boolean(), false))).toBe(false);
        expect(refused(v.validate(v.boolean(), "true"))).toEqual([{ field: "", message: "doit être un booléen" }]);
        expect(refused(v.validate(v.boolean(), 1))[0]?.message).toBe("doit être un booléen");
    });

    it("convertit \"true\" et \"false\" avec fromString, et seulement eux", () => {
        const flag = v.boolean({ fromString: true });

        expect(accepted(v.validate(flag, "true"))).toBe(true);
        expect(accepted(v.validate(flag, "false"))).toBe(false);
        expect(refused(v.validate(flag, "1"))[0]?.message).toBe("doit être un booléen");
        expect(refused(v.validate(flag, "TRUE"))[0]?.message).toBe("doit être un booléen");
    });
});

describe("v.oneOf", () => {
    it("accepte une valeur de la liste et refuse les autres", () => {
        const visibility = v.oneOf(["public", "private"]);

        expect(accepted(v.validate(visibility, "private"))).toBe("private");
        expect(refused(v.validate(visibility, "secret"))).toEqual([
            { field: "", message: "doit valoir l'une de ces valeurs : \"public\", \"private\"" },
        ]);
        expect(refused(v.validate(visibility, undefined))[0]?.message).toBe("est obligatoire");
    });

    it("compare les valeurs sans conversion", () => {
        const size = v.oneOf([10, 20, true]);

        expect(accepted(v.validate(size, 20))).toBe(20);
        expect(accepted(v.validate(size, true))).toBe(true);
        expect(refused(v.validate(size, "20"))[0]?.message).toBe("doit valoir l'une de ces valeurs : 10, 20, true");
    });

    it("garde sa liste même si le tableau d'origine change ensuite", () => {
        const values: string[] = ["a"];
        const letter = v.oneOf(values);
        values.push("b");

        expect(refused(v.validate(letter, "b"))).toHaveLength(1);
    });

    it("refuse une liste vide dès la déclaration", () => {
        expect(() => v.oneOf([])).toThrow("v.oneOf : la liste des valeurs autorisées est vide.");
    });

    it("produit l'union des valeurs autorisées", () => {
        const visibility = v.oneOf(["public", "private"]);
        expectTypeOf<Infer<typeof visibility>>().toEqualTypeOf<"public" | "private">();
    });
});

describe("v.array", () => {
    it("vérifie chaque élément et renvoie un nouveau tableau", () => {
        const input = ["plage", "montagne"];
        const output = accepted(v.validate(v.array(v.string()), input));

        expect(output).toEqual(["plage", "montagne"]);
        expect(output).not.toBe(input);
    });

    it("nomme chaque élément fautif par sa position", () => {
        expect(refused(v.validate(v.array(v.string({ minLength: 1 })), ["ok", 3, ""]))).toEqual([
            { field: "[1]", message: "doit être une chaîne de caractères" },
            { field: "[2]", message: "doit contenir au moins 1 caractère" },
        ]);
    });

    it("refuse ce qui n'est pas un tableau", () => {
        expect(refused(v.validate(v.array(v.string()), "plage"))).toEqual([{ field: "", message: "doit être un tableau" }]);
        expect(refused(v.validate(v.array(v.string()), { 0: "plage", length: 1 }))[0]?.message).toBe(
            "doit être un tableau",
        );
    });

    it("vérifie le nombre d'éléments, bornes incluses", () => {
        const tags = v.array(v.string(), { minLength: 1, maxLength: 2 });

        expect(accepted(v.validate(tags, ["a", "b"]))).toEqual(["a", "b"]);
        expect(refused(v.validate(tags, []))[0]?.message).toBe("doit contenir au moins 1 élément");
        expect(refused(v.validate(tags, ["a", "b", "c"]))[0]?.message).toBe("doit contenir au plus 2 éléments");
    });

    it("refuse des longueurs incohérentes dès la déclaration", () => {
        expect(() => v.array(v.string(), { maxLength: -2 })).toThrow("v.array : maxLength doit être un entier positif ou nul.");
        expect(() => v.array(v.string(), { minLength: 3, maxLength: 1 })).toThrow(
            "v.array : minLength ne peut pas dépasser maxLength.",
        );
    });
});

describe("v.object", () => {
    const journey = v.object({
        title: v.string({ minLength: 1, maxLength: 120 }),
        summary: v.optional(v.string()),
        visibility: v.withDefault(v.oneOf(["public", "private"]), "private"),
    });

    it("renvoie les champs déclarés, vérifiés", () => {
        expect(accepted(v.validate(journey, { title: "Lisbonne", summary: "Cinq jours", visibility: "public" }))).toEqual({
            title: "Lisbonne",
            summary: "Cinq jours",
            visibility: "public",
        });
    });

    it("ne garde que les clés déclarées : un champ en plus n'atteint pas le contrôleur", () => {
        const output = accepted(v.validate(journey, { title: "Lisbonne", role: "admin", authorId: 1 }));

        expect(output).toEqual({ title: "Lisbonne", visibility: "private" });
        expect(Object.keys(output)).not.toContain("role");
        expect(Object.keys(output)).not.toContain("authorId");
    });

    it("omet un champ facultatif absent au lieu de lui donner undefined", () => {
        const output = accepted(v.validate(journey, { title: "Lisbonne" }));

        expect(Object.hasOwn(output, "summary")).toBe(false);
    });

    it("vérifie un champ facultatif quand il est présent", () => {
        expect(refused(v.validate(journey, { title: "Lisbonne", summary: 3 }))).toEqual([
            { field: "summary", message: "doit être une chaîne de caractères" },
        ]);
        // null n'est pas une absence : il faut nullable pour l'accepter.
        expect(refused(v.validate(journey, { title: "Lisbonne", summary: null }))[0]?.field).toBe("summary");
    });

    it("remonte toutes les erreurs ensemble, champ par champ", () => {
        expect(refused(v.validate(journey, { summary: 3, visibility: "secret" }))).toEqual([
            { field: "title", message: "est obligatoire" },
            { field: "summary", message: "doit être une chaîne de caractères" },
            { field: "visibility", message: "doit valoir l'une de ces valeurs : \"public\", \"private\"" },
        ]);
    });

    it("refuse ce qui n'est pas un objet simple", () => {
        for (const value of [null, "texte", 3, ["Lisbonne"], Buffer.from("{}"), new Date()]) {
            expect(refused(v.validate(journey, value))).toEqual([{ field: "", message: "doit être un objet" }]);
        }
    });

    it("accepte un objet sans prototype", () => {
        const input: Record<string, unknown> = Object.create(null);
        input.title = "Lisbonne";

        expect(accepted(v.validate(journey, input))).toEqual({ title: "Lisbonne", visibility: "private" });
    });

    it("ignore les clés héritées et ne recopie pas __proto__", () => {
        const withToString = v.object({ toString: v.optional(v.string()) });
        expect(accepted(v.validate(withToString, {}))).toEqual({});

        // JSON.parse crée une vraie clé « __proto__ » : non déclarée, elle est simplement écartée.
        const output = accepted(v.validate(journey, JSON.parse('{"title":"Lisbonne","__proto__":{"role":"admin"}}')));
        expect(Object.getPrototypeOf(output)).toBe(Object.prototype);
        expect("role" in output).toBe(false);
    });

    it("nomme les champs imbriqués par leur chemin complet", () => {
        const schema = v.object({
            steps: v.array(v.object({ title: v.string(), position: v.integer({ min: 0 }) })),
        });

        expect(refused(v.validate(schema, { steps: [{ title: "Porto", position: 0 }, { title: 1, position: -1 }] }))).toEqual([
            { field: "steps[1].title", message: "doit être une chaîne de caractères" },
            { field: "steps[1].position", message: "doit être supérieur ou égal à 0" },
        ]);
        expect(refused(v.validate(schema, { steps: [{ title: "Porto" }] }))).toEqual([
            { field: "steps[0].position", message: "est obligatoire" },
        ]);
    });

    it("nettoie aussi les objets imbriqués", () => {
        const schema = v.object({ author: v.object({ name: v.string() }) });

        expect(accepted(v.validate(schema, { author: { name: "Inès", role: "admin" } }))).toEqual({
            author: { name: "Inès" },
        });
    });

    it("déduit le type de sortie : clés obligatoires, facultatives et valeurs par défaut", () => {
        expectTypeOf<Infer<typeof journey>>().toEqualTypeOf<{
            title: string;
            visibility: "public" | "private";
            summary?: string;
        }>();

        const nested = v.object({
            tags: v.array(v.string()),
            cover: v.optional(v.nullable(v.string())),
            steps: v.array(v.object({ position: v.integer() })),
        });
        expectTypeOf<Infer<typeof nested>>().toEqualTypeOf<{
            tags: string[];
            steps: { position: number }[];
            cover?: string | null;
        }>();
    });
});

describe("v.optional, v.withDefault, v.nullable", () => {
    it("optional accepte une valeur absente et vérifie une valeur présente", () => {
        expect(accepted(v.validate(v.optional(v.integer()), undefined))).toBeUndefined();
        expect(accepted(v.validate(v.optional(v.integer()), 3))).toBe(3);
        expect(refused(v.validate(v.optional(v.integer()), "3"))[0]?.message).toBe("doit être un entier");
    });

    it("withDefault remplace une valeur absente et vérifie une valeur présente", () => {
        const limit = v.withDefault(v.integer({ min: 1 }), 20);

        expect(accepted(v.validate(limit, undefined))).toBe(20);
        expect(accepted(v.validate(limit, 5))).toBe(5);
        expect(refused(v.validate(limit, 0))[0]?.message).toBe("doit être supérieur ou égal à 1");
    });

    it("withDefault donne une copie neuve d'un tableau par défaut à chaque appel", () => {
        const tags = v.withDefault(v.array(v.string()), []);
        const first = accepted(v.validate(tags, undefined));
        first.push("modifié par un contrôleur");

        expect(accepted(v.validate(tags, undefined))).toEqual([]);
    });

    it("withDefault refuse une valeur par défaut invalide dès la déclaration", () => {
        expect(() => v.withDefault(v.integer({ min: 1 }), 0)).toThrow(
            "v.withDefault : la valeur par défaut ne respecte pas son propre validateur.",
        );
    });

    it("withDefault rend la clé obligatoire dans le type de sortie", () => {
        const limit = v.withDefault(v.integer(), 20);
        expectTypeOf<Infer<typeof limit>>().toEqualTypeOf<number>();
        const maybe = v.optional(v.integer());
        expectTypeOf<Infer<typeof maybe>>().toEqualTypeOf<number | undefined>();
    });

    it("nullable accepte null, mais pas une valeur absente", () => {
        const cover = v.nullable(v.string());

        expect(accepted(v.validate(cover, null))).toBeNull();
        expect(accepted(v.validate(cover, "photo.jpg"))).toBe("photo.jpg");
        expect(refused(v.validate(cover, undefined))[0]?.message).toBe("est obligatoire");
        expectTypeOf<Infer<typeof cover>>().toEqualTypeOf<string | null>();
    });
});
