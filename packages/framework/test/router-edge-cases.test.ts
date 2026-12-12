import { describe, expect, it } from "vitest";
import {
    extractParams,
    matchPath,
    RouteRegistry,
    type Controller,
    type Middleware,
} from "../src/router.ts";

const handler: Controller = () => ({ body: "ok" });

describe("Registre de routes : cas limites", () => {
    it("déclare PUT, PATCH et DELETE, à la racine comme dans un groupe", () => {
        const registry = new RouteRegistry();

        registry.put("/journeys/{id}", handler).register();
        registry.patch("/journeys/{id}", handler).register();
        registry.delete("/journeys/{id}", handler).register();
        registry.group({ prefix: "/admin" }, (admin) => {
            admin.post("/users", handler).register();
            admin.put("/users/{id}", handler).register();
            admin.patch("/users/{id}", handler).register();
            admin.delete("/users/{id}", handler).register();
        });

        expect(registry.resolve("GET", "/journeys/1")).toEqual({
            status: 405,
            allowedMethods: ["PUT", "PATCH", "DELETE"],
        });
        expect(registry.resolve("POST", "/admin/users").status).toBe(200);
        expect(registry.resolve("GET", "/admin/users/1")).toEqual({
            status: 405,
            allowedMethods: ["PUT", "PATCH", "DELETE"],
        });
    });

    it("accepte des groupes sans option, imbriqués, et un groupe versionné sans préfixe", () => {
        const registry = new RouteRegistry();

        registry.group({}, (root) => {
            root.get("/", handler).name("home");
            root.group({}, (nested) => {
                nested.get("/health", handler).name("health");
            });
        });
        registry.versionedGroup({ version: "v2" }, (v2) => {
            v2.get("/status", handler).name("status");
        });

        // urlFor ajoute la version par défaut aux routes déclarées sans version.
        expect(registry.urlFor("home")).toBe("/v1");
        expect(registry.urlFor("health")).toBe("/v1/health");
        expect(registry.urlFor("status")).toBe("/v2/status");
    });

    it("partage le nœud d'extension entre deux méthodes du même chemin", () => {
        const registry = new RouteRegistry();

        registry.get("/exports/{name}.csv", handler).register();
        registry.post("/exports/{name}.csv", handler).register();

        expect(registry.resolve("POST", "/exports/carnet.csv")).toMatchObject({
            status: 200,
            params: { name: "carnet" },
        });
    });

    it("ignore le réenregistrement d'une même route nommée et refuse un doublon nommé", () => {
        const registry = new RouteRegistry();
        const declaration = registry.get("/journeys", handler).name("journeys.index");

        expect(() => declaration.register()).not.toThrow();
        expect(() =>
            registry.register({ method: "GET", path: "/journeys", handler, name: "journeys.other" })
        ).toThrow("Une route existe déjà pour GET /journeys");
    });

    it("refuse une version par défaut invalide", () => {
        expect(() => new RouteRegistry().setDefaultApiVersion("latest")).toThrow(
            'Version API invalide "latest"'
        );
    });

    it("renomme une route déjà enregistrée et libère son ancien nom", () => {
        const registry = new RouteRegistry();
        const middleware: Middleware = async (_context, next) => next();

        registry
            .get("/journeys/{id}", handler)
            .middleware(middleware)
            .register()
            .name("journeys.show")
            .name("journeys.detail");

        expect(registry.urlFor("journeys.detail", { id: 3 })).toBe("/v1/journeys/3");
        expect(() => registry.urlFor("journeys.show")).toThrow("Route nommée inconnue");
        expect(registry.find("GET", "/journeys/3")?.middleware).toEqual([middleware]);
    });

    it("refuse un nom vide, qu'il vienne de .name() ou d'une route enregistrée directement", () => {
        const registry = new RouteRegistry();

        expect(() => registry.get("/a", handler).name("  ")).toThrow("ne peut pas être vide");
        expect(() => registry.register({ method: "GET", path: "/b", handler, name: " " })).toThrow(
            "ne peut pas être vide"
        );
    });

    it("rattache /v1 seul à la route racine non versionnée", () => {
        const registry = new RouteRegistry();

        registry.get("/", handler).register();
        registry.versionedGroup({ version: "v1" }, (v1) => {
            v1.get("/journeys", handler).register();
        });

        expect(registry.resolve("GET", "/v1").status).toBe(200);
        expect(registry.resolve("GET", "/v1/inconnue").status).toBe(404);
        // Une route déjà versionnée n'est pas rejointe une seconde fois sans son préfixe.
        expect(registry.resolve("GET", "/v1/v1/journeys").status).toBe(404);
    });

    it("revient en arrière quand une branche statique, d'extension ou dynamique ne mène à rien", () => {
        const registry = new RouteRegistry();

        registry.get("/files/{name}.json/meta", handler).register();
        registry.get("/files/{id}/raw", handler).register();
        registry.get("/files/{path...}", handler).register();
        registry.get("/journeys/{id}/steps", handler).register();

        // L'extension puis le paramètre échouent : la capture catch-all prend le relais.
        expect(registry.resolve("GET", "/files/a.json/autre").params).toEqual({ path: "a.json/autre" });
        expect(registry.resolve("GET", "/journeys/1/photos").status).toBe(404);
        // Un chemin qui s'arrête sur un nœud sans route n'est pas trouvé.
        expect(registry.resolve("GET", "/journeys").status).toBe(404);
    });

    it("traite un segment entre accolades vide ou non fermé comme un segment statique", () => {
        const registry = new RouteRegistry();

        registry.get("/raw/{}", handler).register();
        registry.get("/raw/{nom", handler).register();

        expect(registry.resolve("GET", "/raw/{}").status).toBe(200);
        expect(registry.resolve("GET", "/raw/{nom").status).toBe(200);
        expect(registry.resolve("GET", "/raw/autre").status).toBe(404);
    });
});

describe("matchPath et extractParams", () => {
    it("compare le nombre de segments dans les deux sens", () => {
        expect(matchPath("/journeys/{id}", "/journeys/1/steps")).toBe(false);
        expect(matchPath("/journeys/{id}/steps", "/journeys/1")).toBe(false);
    });

    it("vérifie une extension fixe", () => {
        expect(matchPath("/exports/{name}.csv", "/exports/carnet.csv")).toBe(true);
        expect(matchPath("/exports/{name}.csv", "/exports/carnet.pdf")).toBe(false);
        expect(matchPath("/exports/{name}.csv", "/exports/.csv")).toBe(false);
        expect(matchPath("/raw/{}", "/raw/{}")).toBe(true);
    });

    it("n'extrait rien d'un chemin plus court que la route", () => {
        expect(extractParams("/journeys/{id}/steps/{stepId}", "/journeys/1")).toEqual({ id: "1" });
    });
});
