import { describe, it, expect, expectTypeOf } from "vitest";
import { and, contains, eq, eqColumn, isNull, or } from "../src/orm/conditions.ts";
import { countDistinct } from "../src/orm/expressions.ts";
import { from } from "../src/orm/query-builder.ts";
import { QueryBuilderError, QueryResultError } from "../src/orm/query-errors.ts";
import { defineTable, integer, nullable, orNull, text, timestamp } from "../src/orm/schema.ts";

const users = defineTable("users", {
    id: integer(),
    email: text(),
    display_name: nullable(text()),
});

const journeys = defineTable("journeys", {
    id: integer(),
    author_id: integer(),
    title: text(),
    created_at: timestamp(),
});

const steps = defineTable("steps", {
    id: integer(),
    journey_id: integer(),
    title: text(),
});

const comments = defineTable("comments", {
    id: integer(),
    journey_id: integer(),
    deleted_at: nullable(timestamp()),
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

    // Les clés de `select` entrent aussi dans le SQL, comme alias :
    // elles passent par la même vérification que les noms de colonnes.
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

    // Test d'injection de bout en bout : la valeur hostile n'apparaît que dans `values`, jamais dans le texte.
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

    // La taille de page et le décalage viennent du client (`?limit=…&offset=…`) : eux aussi sont des paramètres liés.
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

    // NaN arrive vite, avec `Number("abc")` sur un paramètre d'URL : la requête est refusée avant d'atteindre la base.
    it.each([-1, 2.5, Number.NaN, Number.POSITIVE_INFINITY])("refuse la limite et le décalage %s", (count) => {
        const query = from(journeys);

        expect(() => query.limit(count)).toThrow(new QueryBuilderError("limit doit être un entier positif ou nul."));
        expect(() => query.offset(count)).toThrow(new QueryBuilderError("offset doit être un entier positif ou nul."));
    });
});

describe("SELECT : immuabilité", () => {
    // C'est ce qui permet de construire la liste des carnets une fois, puis d'en tirer la page (`limit`, `offset`)
    // et le total (`fetchTotal`) sans que l'un modifie l'autre.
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

    // Une colonne renvoyée en trop par la base (ici un hachage de mot de passe) ne sort pas de `parseRow`.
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

    // §2.11 : un résultat de base est une donnée extérieure, vérifiée avant usage. Le message nomme la colonne,
    // jamais la valeur, qui peut être une donnée personnelle (ici un courriel).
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

describe("SELECT : jointures", () => {
    it("innerJoin ajoute la table et sa condition de jointure", () => {
        const query = from(journeys)
            .select({ title: journeys.columns.title, author: users.columns.email })
            .innerJoin(users, eqColumn(users.columns.id, journeys.columns.author_id));

        expect(query.toSql()).toEqual({
            text: 'SELECT "journeys"."title" AS "title", "users"."email" AS "author" FROM "journeys" INNER JOIN "users" ON "users"."id" = "journeys"."author_id"',
            values: [],
        });
    });

    it("leftJoin garde les lignes sans correspondance, dont les colonnes se lisent avec orNull", () => {
        const query = from(journeys)
            .select({ id: journeys.columns.id, stepTitle: orNull(steps.columns.title) })
            .leftJoin(steps, eqColumn(steps.columns.journey_id, journeys.columns.id));

        const row = query.parseRow({ id: 1, stepTitle: null });

        expect(query.toSql().text).toBe(
            'SELECT "journeys"."id" AS "id", "steps"."title" AS "stepTitle" FROM "journeys" LEFT JOIN "steps" ON "steps"."journey_id" = "journeys"."id"',
        );
        expect(row).toEqual({ id: 1, stepTitle: null });
        expectTypeOf(row).toEqualTypeOf<{ readonly id: number; readonly stepTitle: string | null }>();
    });

    // `where` est appelé avant `innerJoin`, mais le ON s'écrit avant le WHERE dans le SQL. C'est pour cela que
    // les `$n` ne sont numérotés qu'au rendu final, et non au moment où chaque condition est ajoutée.
    it("numérote les valeurs dans l'ordre du SQL : celles du ON avant celles du WHERE", () => {
        const query = from(journeys)
            .select({ id: journeys.columns.id })
            .where(eq(journeys.columns.title, "Islande"))
            .innerJoin(
                users,
                and(eqColumn(users.columns.id, journeys.columns.author_id), eq(users.columns.email, "ana@example.com")),
            );

        expect(query.toSql()).toEqual({
            text: 'SELECT "journeys"."id" AS "id" FROM "journeys" INNER JOIN "users" ON ("users"."id" = "journeys"."author_id" AND "users"."email" = $1) WHERE "journeys"."title" = $2',
            values: ["ana@example.com", "Islande"],
        });
    });
});

describe("SELECT : regroupement et agrégats", () => {
    // La requête de la liste des carnets (§3.2). Deux choix à savoir expliquer :
    // - `countDistinct` : avec deux jointures, chaque étape est répétée une fois par commentaire ;
    // - le filtre sur `deleted_at` est dans le ON : dans le WHERE, un carnet dont tous les commentaires
    //   sont supprimés disparaîtrait de la liste.
    it("compte les étapes et les commentaires de chaque carnet, et trie par nombre d'étapes", () => {
        const query = from(journeys)
            .select({
                id: journeys.columns.id,
                title: journeys.columns.title,
                stepsCount: countDistinct(steps.columns.id),
                commentsCount: countDistinct(comments.columns.id),
            })
            .leftJoin(steps, eqColumn(steps.columns.journey_id, journeys.columns.id))
            .leftJoin(
                comments,
                and(eqColumn(comments.columns.journey_id, journeys.columns.id), isNull(comments.columns.deleted_at)),
            )
            .groupBy(journeys.columns.id)
            .orderBy(countDistinct(steps.columns.id), "desc")
            .limit(20);

        const row = query.parseRow({ id: 1, title: "Islande", stepsCount: 3, commentsCount: 0 });

        expect(query.toSql()).toEqual({
            text:
                'SELECT "journeys"."id" AS "id", "journeys"."title" AS "title", ' +
                'CAST(COUNT(DISTINCT "steps"."id") AS integer) AS "stepsCount", ' +
                'CAST(COUNT(DISTINCT "comments"."id") AS integer) AS "commentsCount" ' +
                'FROM "journeys" ' +
                'LEFT JOIN "steps" ON "steps"."journey_id" = "journeys"."id" ' +
                'LEFT JOIN "comments" ON ("comments"."journey_id" = "journeys"."id" AND "comments"."deleted_at" IS NULL) ' +
                'GROUP BY "journeys"."id" ' +
                'ORDER BY CAST(COUNT(DISTINCT "steps"."id") AS integer) DESC LIMIT $1',
            values: [20],
        });
        expect(row).toEqual({ id: 1, title: "Islande", stepsCount: 3, commentsCount: 0 });
        expectTypeOf(row).toEqualTypeOf<{
            readonly id: number;
            readonly title: string;
            readonly stepsCount: number;
            readonly commentsCount: number;
        }>();
    });

    it("enchaîne les colonnes de plusieurs groupBy, et ignore un groupBy vide", () => {
        const query = from(journeys)
            .select({ author: journeys.columns.author_id, title: journeys.columns.title })
            .groupBy(journeys.columns.author_id)
            .groupBy()
            .groupBy(journeys.columns.title);

        expect(query.toSql().text).toBe(
            'SELECT "journeys"."author_id" AS "author", "journeys"."title" AS "title" FROM "journeys" GROUP BY "journeys"."author_id", "journeys"."title"',
        );
    });
});

describe("SELECT : total pour la pagination", () => {
    // Le total renvoyé avec la page (§3.2) : mêmes filtres que la liste, mais sans LIMIT ni OFFSET,
    // sinon il ne dépasserait jamais la taille de la page.
    it("compte les lignes de la requête sans son tri ni sa pagination, en gardant ses valeurs liées", () => {
        const query = from(journeys)
            .select({ id: journeys.columns.id })
            .where(eq(journeys.columns.title, "Islande"))
            .orderBy(journeys.columns.id)
            .limit(20)
            .offset(40);

        expect(query.total().toSql()).toEqual({
            text: 'SELECT CAST(COUNT(*) AS integer) AS "total" FROM (SELECT "journeys"."id" AS "id" FROM "journeys" WHERE "journeys"."title" = $1) AS "counted"',
            values: ["Islande"],
        });
    });

    // Pourquoi une sous-requête : un COUNT(*) ajouté à une requête groupée compterait les lignes de chaque groupe,
    // au lieu du nombre de groupes, c'est-à-dire de lignes, que la page affiche.
    it("compte les groupes, et non les lignes de chaque groupe, quand la requête a un GROUP BY", () => {
        const query = from(journeys)
            .select({ author: journeys.columns.author_id, journeys: countDistinct(journeys.columns.id) })
            .groupBy(journeys.columns.author_id);

        expect(query.total().toSql().text).toBe(
            'SELECT CAST(COUNT(*) AS integer) AS "total" FROM (SELECT "journeys"."author_id" AS "author", CAST(COUNT(DISTINCT "journeys"."id") AS integer) AS "journeys" FROM "journeys" GROUP BY "journeys"."author_id") AS "counted"',
        );
    });

    it("lit le total comme un entier", () => {
        const total = from(journeys).total();

        expect(total.parseRow({ total: 42 })).toEqual({ total: 42 });
        expect(() => total.parseRow({ total: "42" })).toThrow(
            new QueryResultError("La colonne « total » devrait contenir un entier."),
        );
    });

    it("laisse la requête d'origine intacte", () => {
        const query = from(journeys).select({ id: journeys.columns.id }).limit(5);

        query.total();

        expect(query.toSql().values).toEqual([5]);
    });
});
