import type { IncomingHttpHeaders } from "node:http";
import { describe, expect, it, vi } from "vitest";
import { createCorsMiddleware } from "../src/security/cors.ts";
import {
    runMiddlewareChain,
    type HttpResponse,
    type RequestContext,
} from "../src/index.ts";

const FRONT = "https://carnet.example.com";
const DEV_FRONT = "http://localhost:5173";

function request(headers: IncomingHttpHeaders, method = "GET"): RequestContext {
    return {
        method,
        url: "/journeys",
        path: "/journeys",
        params: {},
        query: {},
        headers,
        body: undefined,
    };
}

function preflight(origin: string): RequestContext {
    // Ce que le navigateur envoie avant un POST JSON avec jeton depuis une autre origine.
    return request(
        {
            origin,
            "access-control-request-method": "POST",
            "access-control-request-headers": "authorization, content-type",
        },
        "OPTIONS"
    );
}

const enabled = { enabled: true, allowedOrigins: [FRONT, DEV_FRONT] };

describe("CORS", () => {
    describe("création", () => {
        it("refuse une liste d'origines vide quand le CORS est actif", () => {
            expect(() =>
                createCorsMiddleware({ enabled: true, allowedOrigins: [] })
            ).toThrow(
                "Le CORS actif demande au moins une origine autorisée (voir CORS_ORIGINS)"
            );
        });

        it.each([
            "carnet.example.com",
            "https://carnet.example.com/",
            "https://carnet.example.com/api",
            "ftp://carnet.example.com",
            "pas une url",
        ])("refuse l'origine invalide %s", (origin) => {
            expect(() =>
                createCorsMiddleware({ enabled: true, allowedOrigins: [origin] })
            ).toThrow(`Origine CORS invalide : ${origin} (voir CORS_ORIGINS)`);
        });

        it("accepte une liste vide quand le CORS est inactif", () => {
            expect(() =>
                createCorsMiddleware({ enabled: false, allowedOrigins: [] })
            ).not.toThrow();
        });
    });

    it("inactif, laisse passer toute requête sans rien ajouter", async () => {
        const middleware = createCorsMiddleware({
            enabled: false,
            allowedOrigins: [],
        });
        const controller = vi.fn(() => ({ body: { ok: true } }));

        const response = await runMiddlewareChain(
            preflight("https://inconnu.example.com"),
            [middleware],
            controller
        );

        // Le kernel répondra 405 à ce OPTIONS, et le navigateur bloquera l'appel.
        expect(response).toEqual({ body: { ok: true } });
        expect(controller).toHaveBeenCalledOnce();
    });

    it("laisse passer une requête sans Origin et signale que la réponse en dépend", async () => {
        // curl, un autre serveur ou une page de même origine en GET n'envoient pas d'Origin.
        const response = await runMiddlewareChain(
            request({}),
            [createCorsMiddleware(enabled)],
            () => ({ body: { ok: true } })
        );

        expect(response).toEqual({
            headers: { Vary: "Origin" },
            body: { ok: true },
        });
    });

    it("autorise une origine de la liste et conserve les en-têtes de la réponse", async () => {
        const response = await runMiddlewareChain(
            request({ origin: DEV_FRONT }),
            [createCorsMiddleware(enabled)],
            () => ({
                status: 201,
                headers: { "Content-Type": "application/json" },
                body: { id: 1 },
            })
        );

        expect(response).toEqual({
            status: 201,
            headers: {
                "Content-Type": "application/json",
                Vary: "Origin",
                "Access-Control-Allow-Origin": DEV_FRONT,
                "Access-Control-Expose-Headers": "Retry-After",
            },
            body: { id: 1 },
        });
    });

    it("complète un Vary existant et remplace un Access-Control-Allow-Origin posé par la route", async () => {
        const response = await runMiddlewareChain(
            request({ origin: FRONT }),
            [createCorsMiddleware(enabled)],
            () => ({
                headers: {
                    vary: "Accept-Encoding",
                    "access-control-allow-origin": "*",
                },
                body: null,
            })
        );

        expect(response.headers).toEqual({
            vary: "Accept-Encoding, Origin",
            "access-control-allow-origin": FRONT,
            "Access-Control-Expose-Headers": "Retry-After",
        });
    });

    it("laisse intact un Vary: * posé par la route, qui couvre déjà Origin", async () => {
        const response = await runMiddlewareChain(
            request({}),
            [createCorsMiddleware(enabled)],
            () => ({ headers: { Vary: "*" }, body: null })
        );

        expect(response.headers).toEqual({ Vary: "*" });
    });

    it.each([
        ["une origine absente de la liste", request({ origin: "https://pirate.example.com" })],
        ["une origine « null » (fichier local, iframe isolée)", request({ origin: "null" })],
        ["un préflight d'une origine absente de la liste", preflight("https://pirate.example.com")],
    ])("refuse par un 403 %s, sans appeler le contrôleur", async (_cas, context) => {
        const controller = vi.fn(() => ({ body: "jamais appelé" }));

        const response = await runMiddlewareChain(
            context,
            [createCorsMiddleware(enabled)],
            controller
        );

        // Aucun Access-Control-Allow-Origin : le navigateur n'expose même pas ce refus au script.
        expect(response).toEqual({
            status: 403,
            headers: { Vary: "Origin" },
            body: {
                error: {
                    code: "CORS_ORIGIN_NOT_ALLOWED",
                    message: "This origin is not allowed to call the API.",
                },
            },
        });
        expect(controller).not.toHaveBeenCalled();
    });

    it("répond au préflight d'une origine autorisée par un 204, sans appeler le contrôleur", async () => {
        const controller = vi.fn(() => ({ body: "jamais appelé" }));

        const response = await runMiddlewareChain(
            preflight(FRONT),
            [createCorsMiddleware(enabled)],
            controller
        );

        expect(response).toEqual({
            status: 204,
            headers: {
                Vary: "Origin",
                "Access-Control-Allow-Origin": FRONT,
                "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE",
                "Access-Control-Allow-Headers": "Authorization, Content-Type",
                "Access-Control-Max-Age": "600",
            },
            body: null,
        });
        expect(controller).not.toHaveBeenCalled();
    });

    it("traite un OPTIONS sans Access-Control-Request-Method comme une requête ordinaire", async () => {
        const controller = vi.fn((): HttpResponse => ({ status: 405, body: null }));

        const response = await runMiddlewareChain(
            request({ origin: FRONT }, "OPTIONS"),
            [createCorsMiddleware(enabled)],
            controller
        );

        expect(controller).toHaveBeenCalledOnce();
        expect(response.status).toBe(405);
        expect(response.headers?.["Access-Control-Allow-Origin"]).toBe(FRONT);
    });

    it("avec « * », autorise toute origine sans Vary: Origin", async () => {
        const anyOrigin = { enabled: true, allowedOrigins: ["*"] };

        const simple = await runMiddlewareChain(
            request({ origin: "https://nimporte.example.com" }),
            [createCorsMiddleware(anyOrigin)],
            () => ({ body: null })
        );
        const withoutOrigin = await runMiddlewareChain(
            request({}),
            [createCorsMiddleware(anyOrigin)],
            () => ({ body: null })
        );
        const preflightResponse = await runMiddlewareChain(
            preflight("https://nimporte.example.com"),
            [createCorsMiddleware(anyOrigin)],
            () => ({ body: "jamais appelé" })
        );

        expect(simple.headers).toEqual({
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Expose-Headers": "Retry-After",
        });
        expect(withoutOrigin.headers).toEqual({});
        expect(preflightResponse.status).toBe(204);
        expect(preflightResponse.headers?.["Access-Control-Allow-Origin"]).toBe("*");
        expect(preflightResponse.headers?.Vary).toBeUndefined();
    });
});
