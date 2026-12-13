import { describe, it, expect } from "vitest";
import {
    findRoute,
    type RequestContext,
    type Route,
    resolveRoute,
    matchPath,
    extractParams,
} from "../src/router.ts";

function makeHandler(body: string): Route["handler"] {
    return () => ({ body });
}

const testContext: RequestContext = {
    method: "GET",
    url: "/",
    path: "/",
    params: {},
    query: {},
    headers: {},
    body: undefined,
};

// Ces tests vérifient les fonctions de compatibilité qui acceptent un tableau de routes.
describe("Routeur HTTP", () => {
    it("retrouve une route avec sa méthode et son chemin", async () => {
        const routes: Route[] = [
            {
                method: "GET",
                path: "/journeys",
                handler: makeHandler("Liste des carnets"),
            },
            {
                method: "POST",
                path: "/journeys",
                handler: makeHandler("Création d'un carnet"),
            },
        ];

        const result = findRoute(routes, "POST", "/journeys");

        expect(await result?.handler(testContext)).toEqual({
            body: "Création d'un carnet",
        });
    });
    it("retourne undefined lorsqu'aucune route ne correspond", () => {
        const routes: Route[] = [
            {
                method: "GET",
                path: "/journeys",
                handler: makeHandler("Liste des carnets"),
            },
        ];

        const result = findRoute(routes, "GET", "/inconnue");

        expect(result).toBeUndefined();
    });
    it("retourne 405 lorsque le chemin existe mais pas la méthode", () => {
        const routes: Route[] = [
            { method: "GET", path: "/journeys", handler: makeHandler("Carnets") },
            { method: "POST", path: "/users", handler: makeHandler("Utilisateur") },
        ];

        const result = resolveRoute(routes, "POST", "/journeys");

        expect(result.status).toBe(405);
    });
    it("retourne les méthodes autorisées lorsqu'une méthode est refusée", () => {
        const routes: Route[] = [
            { method: "GET", path: "/journeys", handler: makeHandler("Liste") },
            { method: "POST", path: "/journeys", handler: makeHandler("Création") },
            { method: "DELETE", path: "/users", handler: makeHandler("Suppression") },
        ];

        const result = resolveRoute(routes, "DELETE", "/journeys");

        expect(result.status).toBe(405);
        expect(result.allowedMethods).toEqual(["GET", "POST"]);
    });
    it("retourne 200 lorsqu'une route correspond", () => {
        const routes: Route[] = [
            { method: "GET", path: "/journeys", handler: makeHandler("Liste") },
        ];

        const result = resolveRoute(routes, "GET", "/journeys");

        expect(result.status).toBe(200);
        expect(result.route).toBe(routes[0]);
    });

    it("retourne 404 lorsqu'un chemin n'existe pas", () => {
        const routes: Route[] = [
            { method: "GET", path: "/journeys", handler: makeHandler("Liste") },
        ];

        const result = resolveRoute(routes, "GET", "/inconnue");

        expect(result.status).toBe(404);
    });
    it("ne répète pas les méthodes autorisées", () => {
        const routes: Route[] = [
            { method: "GET", path: "/journeys", handler: makeHandler("Liste 1") },
            { method: "GET", path: "/journeys", handler: makeHandler("Liste 2") },
            { method: "POST", path: "/journeys", handler: makeHandler("Création") },
        ];

        const result = resolveRoute(routes, "DELETE", "/journeys");

        expect(result.allowedMethods).toEqual(["GET", "POST"]);
    });
});

// Les cas dynamiques vérifient les segments variables et les règles de priorité.
describe("Routes dynamiques", () => {
    it("accepte un paramètre dynamique", () => {
        expect(
            matchPath("/journeys/{id}", "/journeys/12")
        ).toBe(true);
    });

    it("refuse un paramètre vide", () => {
        expect(
            matchPath("/journeys/{id}", "/journeys/")
        ).toBe(false);
    });

    it("refuse un chemin différent", () => {
        expect(
            matchPath("/journeys/{id}", "/users/12")
        ).toBe(false);
    });

    it("accepte plusieurs paramètres dynamiques", () => {
        expect(
            matchPath(
                "/journeys/{id}/steps/{stepId}",
                "/journeys/12/steps/3"
            )
        ).toBe(true);
    });
    it("donne la priorité à une route statique", async () => {
        // Même si la route variable vient d'abord, "/latest" doit rester statique.
        const routes: Route[] = [
            {
                method: "GET",
                path: "/journeys/{id}",
                handler: makeHandler("Carnet dynamique"),
            },
            {
                method: "GET",
                path: "/journeys/latest",
                handler: makeHandler("Dernier carnet"),
            },
        ];

        const result = findRoute(routes, "GET", "/journeys/latest");

        expect(await result?.handler(testContext)).toEqual({
            body: "Dernier carnet",
        });
    });
    it("retrouve une route dynamique", async () => {
        const routes: Route[] = [
            {
                method: "GET",
                path: "/journeys/{id}",
                handler: makeHandler("Détail du carnet"),
            },
        ];

        const result = findRoute(routes, "GET", "/journeys/12");

        expect(await result?.handler(testContext)).toEqual({
            body: "Détail du carnet",
        });
    });
    it("retourne 405 pour une méthode refusée sur une route dynamique", () => {
        const routes: Route[] = [
            {
                method: "GET",
                path: "/journeys/{id}",
                handler: makeHandler("Détail du carnet"),
            },
        ];

        const result = resolveRoute(routes, "DELETE", "/journeys/12");

        expect(result.status).toBe(405);
        expect(result.allowedMethods).toEqual(["GET"]);
    });
    it("retourne 404 si aucun chemin dynamique ne correspond", () => {
        const routes: Route[] = [
            {
                method: "GET",
                path: "/journeys/{id}",
                handler: makeHandler("Détail du carnet"),
            },
        ];

        const result = resolveRoute(routes, "GET", "/users/12");

        expect(result.status).toBe(404);
    });
    it("extrait les paramètres d'une route dynamique", () => {
        const params = extractParams(
            "/journeys/{journeyId}/steps/{stepId}",
            "/journeys/12/steps/3"
        );

        expect(params).toEqual({
            journeyId: "12",
            stepId: "3",
        });
    });
    it("décode les paramètres encodés dans l'URL", () => {
        expect(extractParams("/journeys/{slug}", "/journeys/a%20b%26c")).toEqual({ slug: "a b&c" });
        expect(extractParams("/exports/{name}.csv", "/exports/mes%20carnets.csv")).toEqual({
            name: "mes carnets",
        });
        expect(extractParams("/files/{path...}", "/files/my%20files/photo%201.png")).toEqual({
            path: "my files/photo 1.png",
        });
    });
    it("répond 400 quand un paramètre contient un encodage invalide", () => {
        const routes: Route[] = [
            {
                method: "GET",
                path: "/journeys/{id}",
                handler: makeHandler("Détail du carnet"),
            },
        ];

        expect(resolveRoute(routes, "GET", "/journeys/%E0%A4%A")).toEqual({ status: 400 });
    });
    it("transmet les paramètres extraits dans le résultat", () => {
        const routes: Route[] = [
            {
                method: "GET",
                path: "/journeys/{id}",
                handler: makeHandler("Détail du carnet"),
            },
        ];

        const result = resolveRoute(routes, "GET", "/journeys/12");

        expect(result.status).toBe(200);
        expect(result.params).toEqual({ id: "12" });
    });
    it("reconnaît un paramètre suivi de .json", () => {
        expect(matchPath("/files/{nom}.json", "/files/rapport.json")).toBe(true);

        expect(matchPath("/files/{nom}.json", "/files/.json")).toBe(false);

        expect(matchPath("/files/{nom}.json", "/files/rapport.pdf")).toBe(false);
    });
    it("extrait la valeur d'un paramètre suivi de .json", () => {
        const routes: Route[] = [
            {
                method: "GET",
                path: "/files/{nom}.json",
                handler: makeHandler("Fichier JSON"),
            },
        ];

        const result = resolveRoute(
            routes,
            "GET",
            "/files/rapport.json"
        );

        expect(result.status).toBe(200);
        expect(result.params).toEqual({
            nom: "rapport",
        });
    });
    it("reconnaît une capture de plusieurs segments", () => {
        // Le suffixe "..." capture le reste du chemin, mais pas une valeur vide.
        expect(
            matchPath(
                "/files/{chemin...}",
                "/files/images/voyages/photo.jpg"
            )
        ).toBe(true);

        expect(
            matchPath("/files/{chemin...}", "/files/")
        ).toBe(false);

        expect(
            matchPath("/files/{chemin...}", "/users/photo.jpg")
        ).toBe(false);
    });
    it("extrait une capture de plusieurs segments", () => {
        const routes: Route[] = [
            {
                method: "GET",
                path: "/files/{chemin...}",
                handler: makeHandler("Fichier"),
            },
        ];

        const result = resolveRoute(
            routes,
            "GET",
            "/files/images/voyages/photo.jpg"
        );

        expect(result.status).toBe(200);
        expect(result.params).toEqual({
            chemin: "images/voyages/photo.jpg",
        });
    });
});