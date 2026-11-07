import { describe, it, expect } from "vitest";
import { findRoute, type Route, resolveRoute } from "../src/router.ts";

describe("Routeur HTTP", () => {
    it("retrouve une route avec sa méthode et son chemin", () => {
        const routes: Route[] = [
            {
                method: "GET",
                path: "/journeys",
                handler: () => "Liste des carnets",
            },
            {
                method: "POST",
                path: "/journeys",
                handler: () => "Création d'un carnet",
            },
        ];

        const result = findRoute(routes, "POST", "/journeys");

        expect(result?.handler()).toBe("Création d'un carnet");
    });
    it("retourne undefined lorsqu'aucune route ne correspond", () => {
        const routes: Route[] = [
            {
                method: "GET",
                path: "/journeys",
                handler: () => "Liste des carnets",
            },
        ];

        const result = findRoute(routes, "GET", "/inconnue");

        expect(result).toBeUndefined();
    });
    it("retourne 405 lorsque le chemin existe mais pas la méthode", () => {
        const routes: Route[] = [
            { method: "GET", path: "/journeys", handler: () => "Carnets" },
            { method: "POST", path: "/users", handler: () => "Utilisateur" },
        ];

        const result = resolveRoute(routes, "POST", "/journeys");

        expect(result.status).toBe(405);
    });
    it("retourne les méthodes autorisées lorsqu'une méthode est refusée", () => {
        const routes: Route[] = [
            { method: "GET", path: "/journeys", handler: () => "Liste" },
            { method: "POST", path: "/journeys", handler: () => "Création" },
            { method: "DELETE", path: "/users", handler: () => "Suppression" },
        ];

        const result = resolveRoute(routes, "DELETE", "/journeys");

        expect(result.status).toBe(405);
        expect(result.allowedMethods).toEqual(["GET", "POST"]);
    });
    it("retourne 200 lorsqu'une route correspond", () => {
        const routes: Route[] = [
            { method: "GET", path: "/journeys", handler: () => "Liste" },
        ];

        const result = resolveRoute(routes, "GET", "/journeys");

        expect(result.status).toBe(200);
        expect(result.route).toBe(routes[0]);
    });

    it("retourne 404 lorsqu'un chemin n'existe pas", () => {
        const routes: Route[] = [
            { method: "GET", path: "/journeys", handler: () => "Liste" },
        ];

        const result = resolveRoute(routes, "GET", "/inconnue");

        expect(result.status).toBe(404);
    });
    it("ne répète pas les méthodes autorisées", () => {
        const routes: Route[] = [
            { method: "GET", path: "/journeys", handler: () => "Liste 1" },
            { method: "GET", path: "/journeys", handler: () => "Liste 2" },
            { method: "POST", path: "/journeys", handler: () => "Création" },
        ];

        const result = resolveRoute(routes, "DELETE", "/journeys");

        expect(result.allowedMethods).toEqual(["GET", "POST"]);
    });
});