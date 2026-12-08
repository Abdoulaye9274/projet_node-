import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
    routeRegistry,
    type Middleware,
} from "../src/index.ts";

const handler = () => ({ body: { ok: true } });
const passthrough: Middleware = (_context, next) => next();

describe("Groupes et routes nommées", () => {
    // Le registre est partagé par l'application: chaque test repart donc d'un état vide.
    beforeEach(() => {
        routeRegistry.clear();
        routeRegistry.setDefaultApiVersion("v1");
    });

    afterEach(() => {
        routeRegistry.clear();
        routeRegistry.setDefaultApiVersion("v1");
    });

    it("cumule les préfixes et les middlewares des groupes imbriqués", () => {
        const outer: Middleware = (_context, next) => next();
        const inner: Middleware = (_context, next) => next();
        const routeMiddleware: Middleware = (_context, next) => next();

        // Chaque niveau ajoute son préfixe et son middleware aux routes descendantes.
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
        ).toBe("/v1/journeys/a%20b%26c");
    });

    it("rend les routes simples accessibles sous la version API par défaut", () => {
        routeRegistry.get("/users", handler).name("users.index");

        expect(routeRegistry.resolve("GET", "/v1/users")).toMatchObject({
            status: 200,
            apiVersion: "v1",
        });
        expect(routeRegistry.urlFor("users.index")).toBe("/v1/users");
    });

    it("crée des versions API distinctes et les inclut dans les URL nommées", () => {
        // Les noms différencient les versions; les chemins peuvent garder la même forme métier.
        routeRegistry.versionedGroup(
            { prefix: "/api", version: "v1", namePrefix: "v1." },
            (v1) => {
                v1.get("/journeys/{id}", handler).name("journeys.show");
            }
        );
        routeRegistry.versionedGroup(
            { prefix: "/api", version: "v2", namePrefix: "v2." },
            (v2) => {
                v2.get("/journeys/{id}", handler).name("journeys.show");
            }
        );

        expect(routeRegistry.resolve("GET", "/api/v1/journeys/12").route)
            .toMatchObject({ apiVersion: "v1" });
        expect(routeRegistry.resolve("GET", "/api/v2/journeys/12").route)
            .toMatchObject({ apiVersion: "v2" });
        expect(
            routeRegistry.urlFor("v1.journeys.show", { id: 12 })
        ).toBe("/api/v1/journeys/12");
        expect(
            routeRegistry.urlFor("v2.journeys.show", { id: 12 })
        ).toBe("/api/v2/journeys/12");
    });

    it("utilise la version configurée par défaut si elle n'est pas précisée", () => {
        // On restaure l'environnement après le test pour ne pas influencer les autres tests.
        routeRegistry.setDefaultApiVersion("v2");
        routeRegistry.versionedGroup(
            { prefix: "/api", namePrefix: "api." },
            (api) => {
                api.get("/journeys", handler).name("journeys.index");
            }
        );

        expect(routeRegistry.resolve("GET", "/api/v2/journeys").route)
            .toMatchObject({ apiVersion: "v2" });
        expect(routeRegistry.urlFor("api.journeys.index")).toBe(
            "/api/v2/journeys"
        );
    });

    it("rejette un identifiant de version invalide", () => {
        expect(() => {
            routeRegistry.versionedGroup(
                { version: "latest" },
                () => undefined
            );
        }).toThrow("Version API invalide");
    });

    it("conserve les séparateurs d'une capture catch-all et encode chaque segment", () => {
        routeRegistry
            .get("/files/{path...}", handler)
            .name("files.show");

        expect(
            routeRegistry.urlFor("files.show", { path: "my files/photo 1.png" })
        ).toBe("/v1/files/my%20files/photo%201.png");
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
        // clear() doit réinitialiser toutes les données du registre, pas seulement les routes.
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
