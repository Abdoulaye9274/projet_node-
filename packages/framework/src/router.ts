import type { IncomingHttpHeaders } from "node:http";
import type { TokenClaims } from "./auth/tokens.ts";
import type { UploadedFile } from "./files/upload.ts";

export type HttpResponse = {
    // Le kernel lit ces trois champs et ne demande jamais au contrôleur
    // de manipuler ServerResponse; un corps Readable est aussi envoyé en flux.
    status?: number;
    headers?: Record<string, string>;
    // Absent (ou statut 204 / 304) : la réponse part sans corps ni Content-Type.
    body?: unknown;
};

export type RequestContext = {
    // Ce contexte rassemble tout ce qu'un contrôleur peut lire sans
    // analyser lui-même la requête HTTP ou les classes internes de Node.js.
    method: string;
    url: string;
    path: string;
    params: Record<string, string>;
    query: Record<string, string>;
    headers: IncomingHttpHeaders;
    body: unknown;
    // Absente si la connexion est déjà fermée quand la requête est traitée.
    ip?: string | undefined;
    routeName?: string;
    apiVersion?: string;
    // Rempli par createAuthMiddleware quand le jeton est valide : qui appelle, et avec quel rôle.
    auth?: TokenClaims;
    // Corps d'une requête multipart/form-data, que le kernel ne lit pas en mémoire : files.upload()
    // le lit en flux et écrit les fichiers sur le disque au fil de l'eau. `body` reste alors vide.
    bodyStream?: AsyncIterable<Uint8Array>;
    // Rempli par files.upload() : les fichiers reçus, par nom de champ du formulaire.
    files?: Readonly<Record<string, UploadedFile>>;
};

export type Controller = (
    context: RequestContext
) => HttpResponse | Promise<HttpResponse>;

// next() appelle l'élément suivant de la chaîne. L'await permet au
// middleware de modifier la réponse après le passage du contrôleur.
export type Next = () => Promise<HttpResponse>;

export type Middleware = ((
    context: RequestContext,
    next: Next
) => HttpResponse | Promise<HttpResponse>) & {
    clear?: () => void;
};

export type RouteParameters = Record<string, string | number>;

export type Route = {
    method: string;
    path: string;
    handler: Controller;
    // Ces champs sont ajoutés par l'API de déclaration; ils restent
    // optionnels pour conserver la compatibilité avec les routes simples.
    name?: string;
    middleware?: Middleware[];
    apiVersion?: string;
}
/**
 * Issue d'une résolution. Le statut dit quels champs sont présents : une route et ses
 * paramètres pour 200, la liste des méthodes du chemin pour 405, rien d'autre pour 400 et 404.
 * `apiVersion` est renseignée quand le chemin a été trouvé via la version par défaut.
 */
export type RouteResult =
    | {
          status: 200;
          route: Route;
          params: Record<string, string>;
          allowedMethods?: undefined;
          apiVersion?: string;
      }
    | {
          status: 405;
          allowedMethods: string[];
          route?: undefined;
          params?: undefined;
          apiVersion?: string;
      }
    | {
          status: 400 | 404;
          route?: undefined;
          params?: undefined;
          allowedMethods?: undefined;
          apiVersion?: string;
      };

/**
 * Chaque nœud représente une étape du chemin d'une route.
 *
 * Exemple :
 * /journeys/{id}
 *
 * - staticChildren : segments fixes comme "journeys"
 * - dynamicChild : segment variable comme "{id}"
 * - extensionChildren : paramètres avec extension comme "{name}.json"
 * - catchAllChild : capture de plusieurs segments comme "{path...}"
 * - routes : routes enregistrées à la fin du chemin
 */
type TrieNode = {
    staticChildren: Map<string, TrieNode>;
    dynamicChild?: TrieNode;
    extensionChildren: Map<string, TrieNode>;
    catchAllChild?: TrieNode;
    routes: Map<string, Route>;
};

function createNode(): TrieNode {
    return {
        staticChildren: new Map(),
        extensionChildren: new Map(),
        routes: new Map(),
    };
}

function splitPath(path: string): string[] {
    return path.split("/");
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

/**
 * Retourne l'extension d'un paramètre dynamique.
 *
 * Exemple :
 * "{name}.json" retourne ".json".
 */
function getDynamicExtension(segment: string): string | undefined {
    if (!segment.startsWith("{")) {
        return undefined;
    }

    const closingIndex = segment.indexOf("}");

    if (
        closingIndex <= 1 ||
        closingIndex === segment.length - 1
    ) {
        return undefined;
    }

    return segment.slice(closingIndex + 1);
}

/**
 * Registre central des routes.
 *
 * Les routes sont organisées dans un arbre afin d'éviter
 * de parcourir toute la liste à chaque résolution.
 */
export class RouteRegistry {
    private root: TrieNode = createNode();
    private namedRoutes = new Map<string, Route>();
    private globalMiddlewares: Middleware[] = [];
    private registeredRoutes = new Set<Route>();
    private defaultApiVersion = "v1";

    constructor(routes: Route[] = []) {
        // La construction conserve aussi l'ancien usage: créer un registre
        // local à partir d'un tableau de routes reste possible.
        for (const route of routes) {
            this.register(route);
        }
    }

    /**
     * Enregistre une route dans le registre.
     */
    register(route: Route): this {
        if (route.name !== undefined) {
            this.assertNameAvailable(route.name, route);
        }

        const segments = splitPath(route.path);
        let currentNode = this.root;

        for (const [index, segment] of segments.entries()) {
            // Une route catch-all doit obligatoirement
            // être le dernier segment du chemin.
            if (isCatchAllSegment(segment)) {
                if (index !== segments.length - 1) {
                    throw new Error(
                        `Le segment catch-all doit être le dernier : ${route.path}`
                    );
                }

                currentNode.catchAllChild ??= createNode();
                currentNode = currentNode.catchAllChild;
                continue;
            }

            // Paramètre dynamique classique : {id}
            if (isDynamicSegment(segment)) {
                currentNode.dynamicChild ??= createNode();
                currentNode = currentNode.dynamicChild;
                continue;
            }

            // Paramètre dynamique avec extension : {name}.json
            const extension = getDynamicExtension(segment);

            if (extension !== undefined) {
                let extensionNode =
                    currentNode.extensionChildren.get(extension);

                if (extensionNode === undefined) {
                    extensionNode = createNode();

                    currentNode.extensionChildren.set(
                        extension,
                        extensionNode
                    );
                }

                currentNode = extensionNode;
                continue;
            }

            // Segment statique : journeys, users, steps...
            let staticNode = currentNode.staticChildren.get(segment);

            if (staticNode === undefined) {
                staticNode = createNode();

                currentNode.staticChildren.set(segment, staticNode);
            }

            currentNode = staticNode;
        }

        const method = route.method.toUpperCase();
        const existingRoute = currentNode.routes.get(method);

        if (existingRoute !== undefined) {
            if (route.name !== undefined && existingRoute !== route) {
                throw new Error(
                    `Une route existe déjà pour ${method} ${route.path}`
                );
            }

            return this;
        }

        currentNode.routes.set(method, route);
        this.registeredRoutes.add(route);

        if (route.name !== undefined) {
            this.namedRoutes.set(route.name, route);
        }

        return this;
    }

    route(
        method: string,
        path: string,
        handler: Controller
    ): RouteDeclaration {
        // RouteDeclaration conserve l'objet temporaire jusqu'à son nom,
        // ses middlewares ou son enregistrement explicite avec register().
        return new RouteDeclaration(this, {
            method,
            path,
            handler,
        });
    }

    get(path: string, handler: Controller): RouteDeclaration {
        return this.route("GET", path, handler);
    }

    post(path: string, handler: Controller): RouteDeclaration {
        return this.route("POST", path, handler);
    }

    put(path: string, handler: Controller): RouteDeclaration {
        return this.route("PUT", path, handler);
    }

    patch(path: string, handler: Controller): RouteDeclaration {
        return this.route("PATCH", path, handler);
    }

    delete(path: string, handler: Controller): RouteDeclaration {
        return this.route("DELETE", path, handler);
    }

    group(
        options: RouteGroupOptions,
        callback: (group: RouteGroup) => void
    ): this {
        const group = new RouteGroup(
            this,
            normalizePath(options.prefix ?? "/"),
            options.namePrefix ?? "",
            options.middleware ?? []
        );

        callback(group);
        return this;
    }

    versionedGroup(
        options: VersionedRouteGroupOptions,
        callback: (group: RouteGroup) => void
    ): this {
        const apiVersion = options.version ?? this.defaultApiVersion;

        if (!/^v[1-9]\d*$/.test(apiVersion)) {
            throw new Error(
                `Version API invalide "${apiVersion}" : le format attendu est v1, v2, etc.`
            );
        }

        const group = new RouteGroup(
            this,
            joinPaths(options.prefix ?? "/", apiVersion),
            options.namePrefix ?? "",
            options.middleware ?? [],
            apiVersion
        );

        callback(group);
        return this;
    }

    setDefaultApiVersion(version: string): void {
        if (!/^v[1-9]\d*$/.test(version)) {
            throw new Error(`Version API invalide "${version}"`);
        }

        this.defaultApiVersion = version;
    }

    use(middleware: Middleware): this {
        // L'ordre d'ajout représente l'ordre d'entrée dans la chaîne.
        this.globalMiddlewares.push(middleware);
        return this;
    }

    getGlobalMiddlewares(): Middleware[] {
        return [...this.globalMiddlewares];
    }

    middlewareFor(route: Route): Middleware[] {
        return [
            ...this.globalMiddlewares,
            ...(route.middleware ?? []),
        ];
    }

    setRouteName(route: Route, name: string): void {
        this.assertNameAvailable(name, route);

        if (route.name !== undefined) {
            this.namedRoutes.delete(route.name);
        }

        route.name = name;
        this.namedRoutes.set(name, route);
    }

    urlFor(name: string, params: RouteParameters = {}): string {
        // La recherche passe par le nom, puis le chemin de modèle est
        // remplacé segment par segment. Cela évite de dupliquer les URL.
        const route = this.namedRoutes.get(name);

        if (route === undefined) {
            throw new Error(`Route nommée inconnue : ${name}`);
        }

        const path = route.path.replace(/\{([^}]+)\}/g, (_match, rawName: string) => {
            const isCatchAll = rawName.endsWith("...");
            const parameterName = isCatchAll
                ? rawName.slice(0, -3)
                : rawName;
            const value = params[parameterName];

            if (value === undefined) {
                throw new Error(
                    `Paramètre manquant "${parameterName}" pour la route "${name}"`
                );
            }

            const textValue = String(value);

            return isCatchAll
                ? textValue.split("/").map(encodeURIComponent).join("/")
                : encodeURIComponent(textValue);
        });

        // Un chemin avec un segment vN explicite garde son préfixe existant.
        const alreadyVersioned = route.path
            .split("/")
            .some((segment) => /^v[1-9]\d*$/.test(segment));

        return route.apiVersion === undefined && !alreadyVersioned
            ? joinPaths(`/${this.defaultApiVersion}`, path)
            : path;
    }

    /**
     * Recherche une route correspondant à une méthode et un chemin.
     */
    find(method: string, path: string): Route | undefined {
        return this.resolve(method, path).route;
    }

    /**
     * Résout une requête HTTP.
     *
     * Priorité :
     * 1. Route statique
     * 2. Paramètre avec extension
     * 3. Paramètre dynamique
     * 4. Capture catch-all
     */
    resolve(method: string, path: string): RouteResult {
        const result = this.resolvePath(method, path);

        if (result.status !== 404) {
            return result;
        }

        const versionPrefix = `/${this.defaultApiVersion}`;

        if (path !== versionPrefix && !path.startsWith(`${versionPrefix}/`)) {
            return result;
        }

        // Les routes simples sont stockées sans préfixe; la version par défaut leur est ajoutée à l'accès.
        const unversionedPath = path.slice(versionPrefix.length) || "/";
        const defaultRoute = this.resolvePath(method, unversionedPath);

        if (defaultRoute.status === 404 || defaultRoute.route?.apiVersion !== undefined) {
            return result;
        }

        return { ...defaultRoute, apiVersion: this.defaultApiVersion };
    }

    private resolvePath(method: string, path: string): RouteResult {
        const segments = splitPath(path);

        const matchingNode = findBestMatch(
            this.root,
            segments,
            0
        );

        if (matchingNode === undefined) {
            return { status: 404 };
        }

        const normalizedMethod = method.toUpperCase();
        const route = matchingNode.routes.get(normalizedMethod);

        if (route !== undefined) {
            try {
                return {
                    status: 200,
                    route,
                    params: extractParams(route.path, path),
                };
            } catch {
                // Seul decodeURIComponent peut échouer ici : « %E0%A4%A » n'est pas un
                // encodage valide, la requête est mal formée (400), ce n'est ni une route
                // absente ni une erreur du serveur.
                return { status: 400 };
            }
        }

        return {
            status: 405,
            allowedMethods: [...matchingNode.routes.keys()],
        };
    }

    /**
     * Vide le registre.
     * Utile notamment pour isoler les tests.
     */
    clear(): void {
        // Avant de vider les structures, on demande aux middlewares de
        // libérer leurs timers ou autres ressources locales.
        const registeredMiddlewares = new Set<Middleware>(
            this.globalMiddlewares
        );

        for (const route of this.registeredRoutes) {
            for (const middleware of route.middleware ?? []) {
                registeredMiddlewares.add(middleware);
            }
        }

        for (const middleware of registeredMiddlewares) {
            middleware.clear?.();
        }

        this.root = createNode();
        this.namedRoutes.clear();
        this.globalMiddlewares = [];
        this.registeredRoutes.clear();
    }

    private assertNameAvailable(name: string, route: Route): void {
        if (name.trim().length === 0) {
            throw new Error("Le nom d'une route ne peut pas être vide");
        }

        const existingRoute = this.namedRoutes.get(name);

        if (existingRoute !== undefined && existingRoute !== route) {
            throw new Error(`Le nom de route "${name}" est déjà utilisé`);
        }
    }
}

export const routeRegistry = new RouteRegistry();

export type RouteGroupOptions = {
    prefix?: string;
    namePrefix?: string;
    middleware?: Middleware[];
};

export type VersionedRouteGroupOptions = RouteGroupOptions & {
    version?: string;
};

export class RouteDeclaration {
    private registered = false;

    constructor(
        private readonly registry: RouteRegistry,
        private readonly routeDefinition: Route,
        private readonly namePrefix = ""
    ) { }

    name(name: string): this {
        if (name.trim().length === 0) {
            throw new Error("Le nom d'une route ne peut pas être vide");
        }

        const fullName = `${this.namePrefix}${name}`;

        if (this.registered) {
            // Cas utile après: route(...).middleware(...).name(...).
            this.registry.setRouteName(this.routeDefinition, fullName);
        } else {
            // .name() termine la déclaration chaînée et enregistre la route.
            this.routeDefinition.name = fullName;
            this.registry.register(this.routeDefinition);
            this.registered = true;
        }

        return this;
    }

    middleware(...middlewares: Middleware[]): this {
        this.routeDefinition.middleware = [
            ...(this.routeDefinition.middleware ?? []),
            ...middlewares,
        ];
        return this;
    }

    register(): this {
        this.registry.register(this.routeDefinition);
        this.registered = true;
        return this;
    }
}

export class RouteGroup {
    constructor(
        private readonly registry: RouteRegistry,
        private readonly prefix: string,
        private readonly namePrefix: string,
        private readonly middlewares: Middleware[],
        private readonly apiVersion?: string
    ) { }

    route(
        method: string,
        path: string,
        handler: Controller
    ): RouteDeclaration {
        // On copie les middlewares du groupe dans la déclaration afin qu'une
        // modification ultérieure ne modifie pas les routes déjà créées.
        return new RouteDeclaration(
            this.registry,
            {
                method,
                path: joinPaths(this.prefix, path),
                handler,
                middleware: [...this.middlewares],
                ...(this.apiVersion === undefined
                    ? {}
                    : { apiVersion: this.apiVersion }),
            },
            this.namePrefix
        );
    }

    get(path: string, handler: Controller): RouteDeclaration {
        return this.route("GET", path, handler);
    }

    post(path: string, handler: Controller): RouteDeclaration {
        return this.route("POST", path, handler);
    }

    put(path: string, handler: Controller): RouteDeclaration {
        return this.route("PUT", path, handler);
    }

    patch(path: string, handler: Controller): RouteDeclaration {
        return this.route("PATCH", path, handler);
    }

    delete(path: string, handler: Controller): RouteDeclaration {
        return this.route("DELETE", path, handler);
    }

    group(
        options: RouteGroupOptions,
        callback: (group: RouteGroup) => void
    ): this {
        // Un groupe imbriqué reçoit à la fois les chemins déjà accumulés
        // (prefix) et les middlewares déjà accumulés (middlewares).
        const nestedGroup = new RouteGroup(
            this.registry,
            joinPaths(this.prefix, options.prefix ?? "/"),
            `${this.namePrefix}${options.namePrefix ?? ""}`,
            [...this.middlewares, ...(options.middleware ?? [])],
            this.apiVersion
        );

        callback(nestedGroup);
        return this;
    }
}

function normalizePath(path: string): string {
    const segments = path.split("/").filter((segment) => segment.length > 0);

    return segments.length === 0 ? "/" : `/${segments.join("/")}`;
}

function joinPaths(prefix: string, path: string): string {
    return normalizePath(`${prefix}/${path}`);
}

/**
 * Recherche récursive dans l'arbre.
 *
 * L'ordre des recherches garantit la priorité
 * des routes statiques sur les routes dynamiques.
 */
function findBestMatch(
    node: TrieNode,
    segments: string[],
    index: number
): TrieNode | undefined {
    const segment = segments[index];

    // Tous les segments ont été parcourus.
    if (segment === undefined) {
        return node.routes.size > 0 ? node : undefined;
    }

    // 1. Priorité au segment statique.
    const staticChild = node.staticChildren.get(segment);

    if (staticChild !== undefined) {
        const result = findBestMatch(
            staticChild,
            segments,
            index + 1
        );

        if (result !== undefined) {
            return result;
        }
    }

    // 2. Recherche des paramètres avec extension.
    // On teste les suffixes du plus long au plus court.
    for (
        let start = 1;
        start < segment.length;
        start += 1
    ) {
        const extension = segment.slice(start);
        const extensionChild =
            node.extensionChildren.get(extension);

        if (extensionChild !== undefined) {
            const result = findBestMatch(
                extensionChild,
                segments,
                index + 1
            );

            if (result !== undefined) {
                return result;
            }
        }
    }

    // 3. Recherche d'un paramètre dynamique classique.
    if (segment !== "" && node.dynamicChild !== undefined) {
        const result = findBestMatch(
            node.dynamicChild,
            segments,
            index + 1
        );

        if (result !== undefined) {
            return result;
        }
    }

    // 4. Recherche d'une capture de plusieurs segments.
    const catchAllChild = node.catchAllChild;

    if (catchAllChild !== undefined) {
        const remainingSegments = segments.slice(index);

        const hasValidSegments =
            remainingSegments.length > 0 &&
            remainingSegments.every(
                (remainingSegment) => remainingSegment !== ""
            );

        if (
            hasValidSegments &&
            catchAllChild.routes.size > 0
        ) {
            return catchAllChild;
        }
    }

    return undefined;
}

/**
 * Fonctions conservées pour assurer la compatibilité
 * avec les anciens tests et les anciens appels.
 *
 * Pour une utilisation régulière, il vaut mieux créer
 * un RouteRegistry une seule fois et le réutiliser.
 */
export function findRoute(
    routes: Route[],
    method: string,
    path: string
): Route | undefined {
    const registry = new RouteRegistry(routes);

    return registry.find(method, path);
}

export function resolveRoute(
    routes: Route[],
    method: string,
    path: string
): RouteResult {
    const registry = new RouteRegistry(routes);

    return registry.resolve(method, path);
}

/**
 * Vérifie si un chemin demandé correspond à un modèle de route.
 */
export function matchPath(
    routePath: string,
    requestedPath: string
): boolean {
    const routeSegments = splitPath(routePath);
    const pathSegments = splitPath(requestedPath);

    const lastSegment = routeSegments[routeSegments.length - 1];

    // Cas d'une capture de plusieurs segments.
    if (
        lastSegment !== undefined &&
        isCatchAllSegment(lastSegment)
    ) {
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

    for (const [index, routeSegment] of routeSegments.entries()) {
        const pathSegment = pathSegments[index];

        // Le chemin demandé a moins de segments que la route.
        if (pathSegment === undefined) {
            return false;
        }

        // Paramètre dynamique classique.
        if (isDynamicSegment(routeSegment)) {
            if (pathSegment === "") {
                return false;
            }

            continue;
        }
        // Paramètre dynamique avec extension.
        const extension = getDynamicExtension(routeSegment);

        if (extension !== undefined) {
            if (!matchExtension(extension, pathSegment)) {
                return false;
            }

            continue;
        }

        // Segment statique.
        if (routeSegment !== pathSegment) {
            return false;
        }
    }

    // Le chemin demandé ne doit pas avoir plus de segments que la route.
    return routeSegments.length === pathSegments.length;
}

/**
 * Extrait les paramètres d'une route, décodés (« a%20b » devient « a b »), pour que le
 * contrôleur reçoive la valeur que `urlFor` a encodée. Le décodage se fait ici une seule
 * fois : un contrôleur ne doit pas décoder à nouveau (« %252e » deviendrait « . »).
 * Lève une `URIError` si un paramètre contient un encodage invalide.
 */
export function extractParams(
    routePath: string,
    requestedPath: string
): Record<string, string> {
    const params: Record<string, string> = {};

    const routeSegments = splitPath(routePath);
    const pathSegments = splitPath(requestedPath);

    for (const [index, routeSegment] of routeSegments.entries()) {
        const pathSegment = pathSegments[index];

        // Chemin plus court que la route : il n'y a rien à extraire pour ce segment.
        if (pathSegment === undefined) {
            continue;
        }

        // Capture de plusieurs segments.
        if (isCatchAllSegment(routeSegment)) {
            const name = routeSegment.slice(1, -4);
            const value = pathSegments.slice(index).join("/");

            params[name] = decodeURIComponent(value);
            break;
        }

        // Paramètre dynamique classique.
        if (isDynamicSegment(routeSegment)) {
            const name = routeSegment.slice(1, -1);

            params[name] = decodeURIComponent(pathSegment);
            continue;
        }

        // Paramètre suivi d'une extension fixe.
        const extension = getDynamicExtension(routeSegment);

        if (
            extension !== undefined &&
            pathSegment.endsWith(extension) &&
            pathSegment.length > extension.length
        ) {
            const closingIndex = routeSegment.indexOf("}");
            const name = routeSegment.slice(1, closingIndex);

            params[name] = decodeURIComponent(pathSegment.slice(0, -extension.length));
        }
    }

    return params;
}

/**
 * Vérifie qu'un segment correspond à un paramètre
 * suivi d'une extension.
 */
function matchExtension(
    extension: string,
    pathSegment: string
): boolean {
    if (!pathSegment.endsWith(extension)) {
        return false;
    }

    const value = pathSegment.slice(0, -extension.length);

    return value.length > 0;
}