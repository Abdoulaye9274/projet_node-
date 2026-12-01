import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
    routeRegistry,
    type Middleware,
} from "../src/index.ts";

const handler = () => ({ body: { ok: true } });
const passthrough: Middleware = (_context, next) => next();

describe("Groupes et routes nommées", () => {
    beforeEach(() => {
        routeRegistry.clear();
    });

    afterEach(() => {
        routeRegistry.clear();
    });

    it("cumule les préfixes et les middlewares des groupes imbriqués", () => {
        const outer: Middleware = (_context, next) => next();
        const inner: Middleware = (_context, next) => next();
        const routeMiddleware: Middleware = (_context, next) => next();

        routeRegistry.group(
            {
                prefix: "/api",
                namePrefix: "api.",
                middleware: [outer],
            },
            (api) => {
                api.group(
                    {
                        prefix: "v1/",
                        namePrefix: "v1.",
                        middleware: [inner],
                    },
                    (version) => {
                        version
                            .get("/journeys/{id}", handler)
                            .middleware(routeMiddleware)
                            .name("journey.show");
                    }
                );
            }
        );

        const result = routeRegistry.resolve(
            "GET",
            "/api/v1/journeys/12"
        );

        expect(result.status).toBe(200);
        expect(result.route?.name).toBe("api.v1.journey.show");
        expect(result.route?.middleware).toEqual([
            outer,
            inner,
            routeMiddleware,
        ]);
    });

    it("génère une URL en encodant les paramètres", () => {
        routeRegistry
            .get("/journeys/{id}", handler)
            .name("journeys.show");

        expect(
            routeRegistry.urlFor("journeys.show", { id: "a b&c" })
        ).toBe("/journeys/a%20b%26c");
    });

    it("conserve les séparateurs d'une capture catch-all et encode chaque segment", () => {
        routeRegistry
            .get("/files/{path...}", handler)
            .name("files.show");

        expect(
            routeRegistry.urlFor("files.show", { path: "my files/photo 1.png" })
        ).toBe("/files/my%20files/photo%201.png");
    });

    it("rejette un nom dupliqué sans enregistrer la seconde route", () => {
        routeRegistry.get("/first", handler).name("shared");

        expect(() => {
            routeRegistry.get("/second", handler).name("shared");
        }).toThrow('Le nom de route "shared" est déjà utilisé');

        expect(routeRegistry.resolve("GET", "/second").status).toBe(404);
    });

    it("signale une route nommée inconnue et un paramètre absent", () => {
        routeRegistry
            .get("/journeys/{id}", handler)
            .name("journeys.show");

        expect(() => routeRegistry.urlFor("missing")).toThrow(
            "Route nommée inconnue : missing"
        );
        expect(() => routeRegistry.urlFor("journeys.show")).toThrow(
            'Paramètre manquant "id" pour la route "journeys.show"'
        );
    });

    it("vide aussi les noms et middlewares globaux", () => {
        routeRegistry.use(passthrough);
        routeRegistry.get("/journeys", handler).name("journeys.index");

        routeRegistry.clear();

        expect(routeRegistry.resolve("GET", "/journeys").status).toBe(404);
        expect(() => routeRegistry.urlFor("journeys.index")).toThrow(
            "Route nommée inconnue"
        );
        expect(routeRegistry.getGlobalMiddlewares()).toEqual([]);
    });

    it("permet d'enregistrer explicitement une route sans nom", () => {
        routeRegistry.get("/health", handler).register();

        expect(routeRegistry.resolve("GET", "/health").status).toBe(200);
    });
});
