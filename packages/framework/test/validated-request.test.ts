import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { startServer, stopServer } from "../src/kernel.ts";
import {
    routeRegistry,
    v,
    validated,
    validationErrorResponse,
    type RequestContext,
} from "../src/index.ts";

function contextWith(parts: Partial<Pick<RequestContext, "params" | "query" | "body">>): RequestContext {
    return {
        method: "POST",
        url: "/journeys",
        path: "/journeys",
        params: {},
        query: {},
        headers: {},
        body: undefined,
        ...parts,
    };
}

const createJourney = {
    body: v.object({
        title: v.string({ minLength: 1, maxLength: 120 }),
        visibility: v.withDefault(v.oneOf(["public", "private"]), "private"),
    }),
};

describe("validated", () => {
    it("appelle le contrôleur avec le corps validé et nettoyé", async () => {
        const handler = vi.fn((_context: RequestContext, input: { body: { title: string } }) => ({
            status: 201,
            body: input.body,
        }));

        const response = await validated(createJourney, handler)(
            contextWith({ body: { title: "Lisbonne", authorId: 99 } }),
        );

        expect(response).toEqual({ status: 201, body: { title: "Lisbonne", visibility: "private" } });
        expect(handler).toHaveBeenCalledOnce();
    });

    it("transmet aussi le contexte d'origine au contrôleur", async () => {
        const context = contextWith({ body: { title: "Lisbonne" } });
        let received: RequestContext | undefined;

        await validated(createJourney, (ctx) => {
            received = ctx;
            return { body: null };
        })(context);

        expect(received).toBe(context);
    });

    it("répond 422 avec le détail champ par champ, sans appeler le contrôleur", async () => {
        const handler = vi.fn(() => ({ body: "ne doit pas être appelé" }));

        const response = await validated(createJourney, handler)(
            contextWith({ body: { title: "", visibility: "secret" } }),
        );

        expect(response).toEqual({
            status: 422,
            body: {
                error: {
                    code: "VALIDATION_FAILED",
                    message: "Les données envoyées sont invalides.",
                    details: [
                        { field: "body.title", message: "doit contenir au moins 1 caractère" },
                        { field: "body.visibility", message: "doit valoir l'une de ces valeurs : \"public\", \"private\"" },
                    ],
                },
            },
        });
        expect(handler).not.toHaveBeenCalled();
    });

    it("signale un corps absent", async () => {
        const response = await validated(createJourney, () => ({ body: null }))(contextWith({}));

        expect(response.status).toBe(422);
        expect(response.body).toMatchObject({
            error: { details: [{ field: "body", message: "est obligatoire" }] },
        });
    });

    it("valide paramètres de route et query string, en convertissant le texte en nombres", async () => {
        const listSteps = validated(
            {
                params: v.object({ journeyId: v.integer({ min: 1, fromString: true }) }),
                query: v.object({
                    limit: v.withDefault(v.integer({ min: 1, fromString: true }), 20),
                    offset: v.withDefault(v.integer({ min: 0, fromString: true }), 0),
                }),
            },
            (_context, { params, query }) => {
                expectTypeOf(params).toEqualTypeOf<{ journeyId: number }>();
                expectTypeOf(query).toEqualTypeOf<{ limit: number; offset: number }>();
                return { body: { journeyId: params.journeyId, ...query } };
            },
        );

        expect(await listSteps(contextWith({ params: { journeyId: "7" }, query: { offset: "40", sort: "x" } }))).toEqual({
            body: { journeyId: 7, limit: 20, offset: 40 },
        });

        const response = await listSteps(contextWith({ params: { journeyId: "abc" }, query: { limit: "0" } }));
        expect(response.body).toMatchObject({
            error: {
                details: [
                    { field: "params.journeyId", message: "doit être un entier" },
                    { field: "query.limit", message: "doit être supérieur ou égal à 1" },
                ],
            },
        });
    });

    it("ne vérifie que les parties déclarées", async () => {
        const handler = validated({}, (_context, input) => {
            expectTypeOf(input).toEqualTypeOf<{}>();
            return { body: input };
        });

        expect(await handler(contextWith({ body: "n'importe quoi" }))).toEqual({ body: {} });
    });

    it("type l'entrée du contrôleur d'après le schéma", () => {
        validated(createJourney, (_context, { body }) => {
            expectTypeOf(body).toEqualTypeOf<{ title: string; visibility: "public" | "private" }>();
            return { body };
        });
    });

    it("laisse remonter une erreur levée par le contrôleur", async () => {
        const controller = validated(createJourney, async () => {
            throw new Error("panne");
        });

        await expect(controller(contextWith({ body: { title: "Lisbonne" } }))).rejects.toThrow("panne");
    });
});

describe("validationErrorResponse", () => {
    it("construit la réponse 422 à partir d'erreurs trouvées par le contrôleur", () => {
        expect(validationErrorResponse([{ field: "body.position", message: "dépasse le nombre d'étapes" }])).toEqual({
            status: 422,
            body: {
                error: {
                    code: "VALIDATION_FAILED",
                    message: "Les données envoyées sont invalides.",
                    details: [{ field: "body.position", message: "dépasse le nombre d'étapes" }],
                },
            },
        });
    });
});

describe("validated derrière le serveur HTTP", () => {
    // Le serveur lit le registre global : chaque test repart d'un registre vide.
    beforeEach(() => {
        routeRegistry.clear();
    });

    afterEach(() => {
        routeRegistry.clear();
    });

    async function post(body: string): Promise<Response> {
        const server = await startServer(0);

        try {
            const address = server.address();

            if (address === null || typeof address === "string") {
                throw new Error("Impossible de récupérer le port");
            }

            return await fetch(`http://127.0.0.1:${address.port}/journeys`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body,
            });
        } finally {
            await stopServer(server);
        }
    }

    it("reçoit le corps JSON lu par le kernel et répond 422 s'il est invalide", async () => {
        routeRegistry.post("/journeys", validated(createJourney, (_context, { body }) => ({ status: 201, body }))).register();

        const created = await post(JSON.stringify({ title: "Porto", role: "admin" }));
        expect(created.status).toBe(201);
        expect(await created.json()).toEqual({ title: "Porto", visibility: "private" });

        const rejected = await post(JSON.stringify({ title: 42 }));
        expect(rejected.status).toBe(422);
        expect(await rejected.json()).toEqual({
            error: {
                code: "VALIDATION_FAILED",
                message: "Les données envoyées sont invalides.",
                details: [{ field: "body.title", message: "doit être une chaîne de caractères" }],
            },
        });
    });
});
