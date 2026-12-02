
import { afterEach, beforeEach, describe, it, expect } from "vitest";

import {
    RouteRegistry,
    type RequestContext,
    type Route,
} from "../src/router.ts";
import { routeRegistry } from "../src/index.ts";

const testContext: RequestContext = {
    method: "GET",
    url: "/",
    path: "/",
    params: {},
    query: {},
    headers: {},
    body: undefined,
};

// Petite fabrique de routes: chaque test peut se concentrer sur le chemin testé.
function makeRoute(
    method: string,
    path: string,
    label: string
): Route {
    return {
        method,
        path,
        handler: () => ({ body: label }),
    };
}

describe("RouteRegistry", () => {
    // Les registres locaux permettent de tester l'algorithme sans partager d'état.
    it("enregistre et retrouve une route statique", async () => {
        const registry = new RouteRegistry();

        registry.register(
            makeRoute("GET", "/journeys", "Liste des carnets")
        );

        const result = registry.resolve("GET", "/journeys");

        expect(result.status).toBe(200);
        expect(await result.route?.handler(testContext)).toEqual({
            body: "Liste des carnets",
        });
    });

    it("donne la priorité à une route statique même si la route dynamique est enregistrée avant", async () => {
        const registry = new RouteRegistry();

        registry.register(
            makeRoute("GET", "/journeys/{id}", "Carnet dynamique")
        );

        registry.register(
            makeRoute("GET", "/journeys/latest", "Dernier carnet")
        );

        const result = registry.resolve("GET", "/journeys/latest");

        expect(result.status).toBe(200);
        expect(await result.route?.handler(testContext)).toEqual({
            body: "Dernier carnet",
        });
    });

    it("extrait les paramètres d'une route dynamique", () => {
        const registry = new RouteRegistry();

        registry.register(
            makeRoute(
                "GET",
                "/journeys/{journeyId}/steps/{stepId}",
                "Étape du carnet"
            )
        );

        const result = registry.resolve(
            "GET",
            "/journeys/12/steps/3"
        );

        expect(result.status).toBe(200);
        expect(result.params).toEqual({
            journeyId: "12",
            stepId: "3",
        });
    });

    describe("registre central", () => {
        // Cette instance publique est globale au module et doit être nettoyée entre les tests.
        beforeEach(() => {
            routeRegistry.clear();
        });

        afterEach(() => {
            routeRegistry.clear();
        });

        it("enregistre et résout une route depuis l'API publique", async () => {
            routeRegistry.register(
                makeRoute("GET", "/journeys", "Liste des carnets")
            );

            const result = routeRegistry.resolve("GET", "/journeys");

            expect(result.status).toBe(200);
            expect(await result.route?.handler(testContext)).toEqual({
                body: "Liste des carnets",
            });
        });

        it("vide les routes enregistrées dans le registre central", () => {
            routeRegistry.register(
                makeRoute("GET", "/journeys", "Liste des carnets")
            );

            routeRegistry.clear();

            expect(routeRegistry.resolve("GET", "/journeys")).toEqual({
                status: 404,
            });
        });
    });

    it("retourne 405 avec les méthodes autorisées", () => {
        const registry = new RouteRegistry();

        registry.register(
            makeRoute("GET", "/journeys/{id}", "Détail")
        );

        registry.register(
            makeRoute("POST", "/journeys/{id}", "Modification")
        );

        const result = registry.resolve(
            "DELETE",
            "/journeys/12"
        );

        expect(result.status).toBe(405);
        expect(result.allowedMethods).toEqual(["GET", "POST"]);
    });

    it("ne répète pas les méthodes autorisées", () => {
        const registry = new RouteRegistry();

        registry.register(
            makeRoute("GET", "/journeys/{id}", "Détail")
        );

        registry.register(
            makeRoute("GET", "/journeys/{slug}", "Autre détail")
        );

        registry.register(
            makeRoute("POST", "/journeys/{id}", "Création")
        );

        const result = registry.resolve(
            "DELETE",
            "/journeys/12"
        );

        expect(result.status).toBe(405);
        expect(result.allowedMethods).toEqual(["GET", "POST"]);
    });

    it("donne la priorité au chemin statique avant de vérifier la méthode", () => {
        // Le chemin statique détermine Allow même si une route dynamique accepte la méthode.
        const registry = new RouteRegistry();

        registry.register(
            makeRoute("POST", "/journeys/{id}", "Route dynamique")
        );

        registry.register(
            makeRoute("GET", "/journeys/latest", "Route statique")
        );

        const result = registry.resolve(
            "POST",
            "/journeys/latest"
        );

        expect(result.status).toBe(405);
        expect(result.allowedMethods).toEqual(["GET"]);
    });

    it("retourne 404 lorsqu'aucune route ne correspond", () => {
        const registry = new RouteRegistry();

        registry.register(
            makeRoute("GET", "/journeys/{id}", "Détail")
        );

        const result = registry.resolve("GET", "/users/12");

        expect(result.status).toBe(404);
    });

    it("reconnaît les paramètres suivis d'une extension", () => {
        const registry = new RouteRegistry();

        registry.register(
            makeRoute("GET", "/files/{name}.json", "Fichier JSON")
        );

        const result = registry.resolve(
            "GET",
            "/files/rapport.json"
        );

        expect(result.status).toBe(200);
        expect(result.params).toEqual({
            name: "rapport",
        });
    });

    it("privilégie une route avec extension sur un paramètre générique", async () => {
        const registry = new RouteRegistry();

        registry.register(
            makeRoute("GET", "/files/{name}", "Fichier générique")
        );

        registry.register(
            makeRoute("GET", "/files/{name}.json", "Fichier JSON")
        );

        const result = registry.resolve(
            "GET",
            "/files/rapport.json"
        );

        expect(result.status).toBe(200);
        expect(await result.route?.handler(testContext)).toEqual({
            body: "Fichier JSON",
        });
    });

    it("reconnaît une capture de plusieurs segments", () => {
        const registry = new RouteRegistry();

        registry.register(
            makeRoute("GET", "/files/{chemin...}", "Fichier")
        );

        const result = registry.resolve(
            "GET",
            "/files/images/voyages/photo.jpg"
        );

        expect(result.status).toBe(200);
        expect(result.params).toEqual({
            chemin: "images/voyages/photo.jpg",
        });
    });

    it("refuse une capture catch-all vide", () => {
        const registry = new RouteRegistry();

        registry.register(
            makeRoute("GET", "/files/{chemin...}", "Fichier")
        );

        const result = registry.resolve("GET", "/files/");

        expect(result.status).toBe(404);
    });

    it("vide le registre avec clear", () => {
        const registry = new RouteRegistry();

        registry.register(
            makeRoute("GET", "/journeys", "Liste")
        );

        expect(registry.resolve("GET", "/journeys").status).toBe(200);

        registry.clear();

        expect(registry.resolve("GET", "/journeys").status).toBe(404);
    });

    it("permet d'enchaîner les enregistrements", () => {
        const registry = new RouteRegistry()
            .register(makeRoute("GET", "/journeys", "Liste"))
            .register(makeRoute("GET", "/users", "Utilisateurs"));

        expect(registry.resolve("GET", "/journeys").status).toBe(200);
        expect(registry.resolve("GET", "/users").status).toBe(200);
    });

    it("refuse une route catch-all qui n'est pas le dernier segment", () => {
        const registry = new RouteRegistry();

        expect(() => {
            registry.register(
                makeRoute(
                    "GET",
                    "/files/{chemin...}/download",
                    "Téléchargement"
                )
            );
        }).toThrow();
    });
});
