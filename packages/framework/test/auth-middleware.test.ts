import { randomBytes } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";
import { describe, expect, it, vi } from "vitest";
import {
    createAuthMiddleware,
    createRoleMiddleware,
    createTokenService,
    runMiddlewareChain,
    type RequestContext,
} from "../src/index.ts";

const tokens = createTokenService({
    secret: randomBytes(32).toString("hex"),
    expiresIn: "15m",
});
const userToken = tokens.sign({ userId: "7", role: "user" });
const adminToken = tokens.sign({ userId: "1", role: "admin" });

// Un contexte neuf par test : createAuthMiddleware écrit dans context.auth.
function contextWith(headers: IncomingHttpHeaders = {}): RequestContext {
    return {
        method: "GET",
        url: "/me",
        path: "/me",
        params: {},
        query: {},
        headers,
        body: undefined,
    };
}

// Le contrôleur renvoie ce que le middleware a placé dans le contexte.
function controller() {
    return vi.fn((context: RequestContext) => ({ body: { auth: context.auth } }));
}

describe("Middleware d'authentification", () => {
    it("laisse passer un jeton valide et expose l'utilisateur dans le contexte", async () => {
        const handler = controller();

        const response = await runMiddlewareChain(
            contextWith({ authorization: `Bearer ${userToken}` }),
            [createAuthMiddleware(tokens)],
            handler,
        );

        expect(response).toEqual({ body: { auth: { userId: "7", role: "user" } } });
        expect(handler).toHaveBeenCalledOnce();
    });

    it("accepte le mot Bearer quelle que soit sa casse", async () => {
        const response = await runMiddlewareChain(
            contextWith({ authorization: `bearer ${userToken}` }),
            [createAuthMiddleware(tokens)],
            controller(),
        );

        expect(response.body).toEqual({ auth: { userId: "7", role: "user" } });
    });

    it.each([
        ["sans en-tête Authorization", undefined],
        ["avec un autre schéma", `Basic ${userToken}`],
        ["avec Bearer sans jeton", "Bearer"],
        ["avec deux valeurs après Bearer", `Bearer ${userToken} autre`],
        ["avec un jeton invalide", "Bearer pas-un-jeton"],
    ])("répond 401 %s, sans appeler le contrôleur", async (_description, authorization) => {
        const handler = controller();

        const response = await runMiddlewareChain(
            contextWith(authorization === undefined ? {} : { authorization }),
            [createAuthMiddleware(tokens)],
            handler,
        );

        expect(response).toEqual({
            status: 401,
            headers: { "WWW-Authenticate": "Bearer" },
            body: { error: { code: "UNAUTHORIZED", message: "Unauthorized" } },
        });
        expect(handler).not.toHaveBeenCalled();
    });
});

describe("Middleware de rôle", () => {
    it("répond 403 quand le jeton est valide mais que le rôle ne suffit pas", async () => {
        const handler = controller();

        const response = await runMiddlewareChain(
            contextWith({ authorization: `Bearer ${userToken}` }),
            [createAuthMiddleware(tokens), createRoleMiddleware("admin")],
            handler,
        );

        expect(response).toEqual({
            status: 403,
            body: { error: { code: "FORBIDDEN", message: "Forbidden" } },
        });
        expect(handler).not.toHaveBeenCalled();
    });

    it("laisse passer un utilisateur qui a l'un des rôles demandés", async () => {
        const handler = controller();

        const response = await runMiddlewareChain(
            contextWith({ authorization: `Bearer ${adminToken}` }),
            [createAuthMiddleware(tokens), createRoleMiddleware("moderator", "admin")],
            handler,
        );

        expect(response.body).toEqual({ auth: { userId: "1", role: "admin" } });
        expect(handler).toHaveBeenCalledOnce();
    });

    it("répond 401, et non 403, quand personne n'est authentifié", async () => {
        const response = await runMiddlewareChain(
            contextWith(),
            [createRoleMiddleware("admin")],
            controller(),
        );

        expect(response.status).toBe(401);
    });

    it("refuse d'être créé sans rôle", () => {
        expect(() => createRoleMiddleware()).toThrow("au moins un rôle");
    });
});
