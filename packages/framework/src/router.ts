export type Route = {
    method: string;
    path: string;
    handler: () => string;
}
export type RouteResult = {
    status: number;
    route?: Route;
    allowedMethods?: string[];
}
export function findRoute(
    routes: Route[],
    method: string,
    path: string
): Route | undefined {
    return routes.find((route) => {
        return route.method === method && route.path === path;
    })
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
        };
    }

    const pathExists = routes.some((route) => route.path === path);
    if (pathExists) {
        const allowedMethods = [
            ...new Set(
                routes
                    .filter((route) => route.path === path)
                    .map((route) => route.method)
            )
        ];
        return {
            status: 405,
            allowedMethods: allowedMethods,

        };
    }

    return { status: 404 };


}