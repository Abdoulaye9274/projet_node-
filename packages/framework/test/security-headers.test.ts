import { describe, expect, it, vi } from "vitest";
import { createSecurityHeadersMiddleware } from "../src/security/security-headers.ts";
import {
    loadConfig,
    runMiddlewareChain,
    type Middleware,
    type RequestContext,
} from "../src/index.ts";

const context: RequestContext = {
    method: "GET",
    url: "/journeys",
    path: "/journeys",
    params: {},
    query: {},
    headers: {},
    body: undefined,
};

describe("En-têtes de sécurité", () => {
    it("ajoute les en-têtes configurés à une réponse qui n'en a pas", async () => {
        const middleware = createSecurityHeadersMiddleware({
            "X-Content-Type-Options": "nosniff",
            "X-Frame-Options": "DENY",
        });

        const response = await runMiddlewareChain(context, [middleware], () => ({
            body: { ok: true },
        }));

        expect(response).toEqual({
            body: { ok: true },
            headers: {
                "X-Content-Type-Options": "nosniff",
                "X-Frame-Options": "DENY",
            },
        });
    });

    it("conserve un en-tête déjà défini par la réponse, quelle que soit sa casse", async () => {
        // La route a choisi sa propre valeur : la configuration ne l'écrase pas, et l'en-tête
        // n'apparaît pas en double sous une autre casse.
        const middleware = createSecurityHeadersMiddleware({
            "X-Content-Type-Options": "nosniff",
            "X-Frame-Options": "DENY",
        });

        const response = await runMiddlewareChain(context, [middleware], () => ({
            status: 201,
            headers: {
                "x-frame-options": "SAMEORIGIN",
                "Content-Type": "text/plain",
            },
            body: "créé",
        }));

        expect(response).toEqual({
            status: 201,
            headers: {
                "x-frame-options": "SAMEORIGIN",
                "Content-Type": "text/plain",
                "X-Content-Type-Options": "nosniff",
            },
            body: "créé",
        });
    });

    it("complète aussi la réponse d'un middleware qui interrompt la chaîne", async () => {
        const controller = vi.fn(() => ({ body: "jamais appelé" }));
        const refuse: Middleware = () => ({
            status: 401,
            body: { error: "Unauthorized" },
        });

        const response = await runMiddlewareChain(
            context,
            [createSecurityHeadersMiddleware({ "X-Frame-Options": "DENY" }), refuse],
            controller
        );

        expect(response).toEqual({
            status: 401,
            headers: { "X-Frame-Options": "DENY" },
            body: { error: "Unauthorized" },
        });
        expect(controller).not.toHaveBeenCalled();
    });

    it("n'ajoute aucun en-tête quand la configuration est vide", async () => {
        // SECURITY_HEADERS={} désactive volontairement tous les en-têtes.
        const response = await runMiddlewareChain(
            context,
            [createSecurityHeadersMiddleware({})],
            () => ({ body: null })
        );

        expect(response).toEqual({ body: null, headers: {} });
    });

    it("ignore une modification de l'objet de configuration après la création", async () => {
        const headers: Record<string, string> = { "X-Frame-Options": "DENY" };
        const middleware = createSecurityHeadersMiddleware(headers);

        headers["X-Frame-Options"] = "SAMEORIGIN";
        headers["X-Injected"] = "oui";

        const response = await runMiddlewareChain(context, [middleware], () => ({
            body: null,
        }));

        expect(response.headers).toEqual({ "X-Frame-Options": "DENY" });
    });

    it("laisse remonter une erreur levée plus loin dans la chaîne", async () => {
        // Le kernel la transforme ensuite en 500, à laquelle il ajoute lui-même les en-têtes.
        const failure = new Error("échec du contrôleur");

        await expect(
            runMiddlewareChain(
                context,
                [createSecurityHeadersMiddleware({ "X-Frame-Options": "DENY" })],
                () => {
                    throw failure;
                }
            )
        ).rejects.toBe(failure);
    });

    it.each([
        ["un nom avec un espace", { "X Frame": "DENY" }, "X Frame"],
        ["un nom avec deux-points", { "X-Frame-Options:": "DENY" }, "X-Frame-Options:"],
        ["un nom vide", { "": "DENY" }, ""],
        ["une valeur avec retour à la ligne", { "X-Test": "a\r\nSet-Cookie: x=1" }, "X-Test"],
        ["une valeur avec saut de ligne", { "X-Test": "a\nb" }, "X-Test"],
    ])("refuse à la création %s", (_cas, headers, name) => {
        expect(() => createSecurityHeadersMiddleware(headers)).toThrow(
            `En-tête de sécurité invalide : ${name} (voir SECURITY_HEADERS)`
        );
    });

    it("fournit par défaut une Content-Security-Policy qui n'autorise rien", () => {
        // Sans SECURITY_HEADERS, loadConfig fournit ces quatre en-têtes.
        expect(loadConfig({}).securityHeaders).toEqual({
            "X-Content-Type-Options": "nosniff",
            "X-Frame-Options": "DENY",
            "Referrer-Policy": "strict-origin-when-cross-origin",
            "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
        });
    });
});
