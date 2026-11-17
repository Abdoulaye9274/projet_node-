export type Route = {
    method: string;
    path: string;
    handler: () => string;
}
export type RouteResult = {
    status: number;
    route?: Route;
    params?: Record<string, string>;
    allowedMethods?: string[];
}
export function findRoute(
    routes: Route[],
    method: string,
    path: string
): Route | undefined {
    // Priorité aux routes statiques
    const staticRoute = routes.find(
        (route) => route.method === method && route.path === path
    );

    if (staticRoute) {
        return staticRoute;
    }

    // Recherche parmi les routes dynamiques
    return routes.find(
        (route) =>
            route.method === method &&
            route.path.includes("{") &&
            matchPath(route.path, path)
    );
}
export function resolveRoute(
    routes: Route[],
    method: string,
    path: string
): RouteResult {
    const found = findRoute(routes, method, path);
    if (found) {
        return {
            status: 200,
            route: found,
            params: extractParams(found.path, path),
        };
    }

    const matchingPaths = routes.filter((route) =>
        matchPath(route.path, path)
    );
    if (matchingPaths.length > 0) {
        const allowedMethods = [
            ...new Set(matchingPaths.map((route) => route.method)),
        ];
        return {
            status: 405,
            allowedMethods,
        };
    }

    return { status: 404 };
}
function isDynamicSegment(segment: string): boolean {
    return (
        segment.startsWith("{") &&
        segment.endsWith("}") &&
        segment.length > 2
    );
}

function isCatchAllSegment(segment: string): boolean {
    return (
        segment.startsWith("{") &&
        segment.endsWith("...}") &&
        segment.length > 5
    );
}

export function matchPath(
    routePath: string,
    requestedPath: string
): boolean {
    const routeSegments = routePath.split("/");
    const pathSegments = requestedPath.split("/");
    const lastSegment = routeSegments[routeSegments.length - 1];

    if (lastSegment && isCatchAllSegment(lastSegment)) {
        const prefix = routeSegments.slice(0, -1);
        const requestedPrefix = pathSegments.slice(0, prefix.length);

        const prefixMatches = matchPath(
            prefix.join("/"),
            requestedPrefix.join("/")
        );

        const remainingSegments = pathSegments.slice(prefix.length);

        return (
            prefixMatches &&
            remainingSegments.length > 0 &&
            remainingSegments.every((segment) => segment !== "")
        );
    }
    if (routeSegments.length !== pathSegments.length) {
        return false;
    }

    for (let i = 0; i < routeSegments.length; i++) {
        const routeSegment = routeSegments[i]!;
        const pathSegment = pathSegments[i]!;

        if (isDynamicSegment(routeSegment)) {
            if (pathSegment === "") {
                return false;
            }

            continue;
        }
        if (
            routeSegment.startsWith("{") &&
            routeSegment.includes("}") &&
            routeSegment.endsWith(".json")
        ) {
            if (!matchExtension(routeSegment, pathSegment)) {
                return false;
            }

            continue;
        }
        if (routeSegment !== pathSegment) {
            return false;
        }
    }

    return true;
}
export function extractParams(
    routePath: string,
    requestedPath: string
): Record<string, string> {
    const params: Record<string, string> = {};

    const routeSegments = routePath.split("/");
    const pathSegments = requestedPath.split("/");

    for (let i = 0; i < routeSegments.length; i++) {
        const routeSegment = routeSegments[i]!;
        const pathSegment = pathSegments[i]!;

        if (isCatchAllSegment(routeSegment)) {
            const name = routeSegment.slice(1, -4);
            const value = pathSegments.slice(i).join("/");

            params[name] = value;
            break;
        }
        if (isDynamicSegment(routeSegment)) {
            const name = routeSegment.slice(1, -1);
            params[name] = pathSegment;
            continue;
        }

        // Paramètre suivi d'une extension fixe
        const closingIndex = routeSegment.indexOf("}");

        if (routeSegment.startsWith("{") && closingIndex > 1) {
            const name = routeSegment.slice(1, closingIndex);
            const extension = routeSegment.slice(closingIndex + 1);

            if (extension && pathSegment.endsWith(extension)) {
                params[name] = pathSegment.slice(0, -extension.length);
            }
        }
    }

    return params;
}
function matchExtension(
    routeSegment: string,
    pathSegment: string
): boolean {
    const closingIndex = routeSegment.indexOf("}");

    if (!routeSegment.startsWith("{") || closingIndex <= 1) {
        return false;
    }

    const extension = routeSegment.slice(closingIndex + 1);

    if (!extension || !pathSegment.endsWith(extension)) {
        return false;
    }

    const value = pathSegment.slice(0, -extension.length);

    return value.length > 0;
}