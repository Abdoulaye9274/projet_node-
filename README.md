# Projet Node.js

Framework HTTP développé en TypeScript 

## Organisation

- packages/framework : framework HTTP réutilisable
- apps/api : application de carnet de voyage

## Base de données et Query Builder

Le framework gère lui-même la connexion à PostgreSQL (module `pg`) et fournit un Query Builder
pour écrire les requêtes. Toutes les requêtes passent par lui : l'application ne peut pas envoyer
de SQL écrit à la main. Le code est dans `packages/framework/src/orm/`.

### Connexion

```ts
// Dans le module de configuration de l'application, seul endroit qui lit process.env :
const database = await openDatabase(parseDatabaseConfig(process.env));

// À l'arrêt de l'application :
await closeDatabase(database);
```

| Variable | Rôle | Par défaut |
|---|---|---|
| `DATABASE_URL` | chaîne de connexion `postgres://…` | obligatoire |
| `DATABASE_POOL_MAX` | nombre maximal de connexions ouvertes | 10 |
| `DATABASE_CONNECTION_TIMEOUT_MS` | délai pour obtenir une connexion | 5000 |

`openDatabase` vérifie que la base répond dès le démarrage. Une configuration invalide lève une
`DatabaseConfigError` qui nomme la variable fautive, sans afficher sa valeur.

### Déclarer les tables

Chaque table est déclarée une fois, avec le type de ses colonnes :

```ts
const journeys = defineTable("journeys", {
    id: withDefault(integer()),
    author_id: integer(),
    title: text(),
    summary: nullable(text()),
    visibility: text(),
    created_at: withDefault(timestamp()),
});
```

Cette déclaration sert deux fois : elle donne la liste des colonnes qu'une requête a le droit
d'utiliser, et chaque ligne renvoyée par la base est vérifiée d'après elle avant d'arriver dans le code.

- `integer()`, `text()`, `boolean()`, `timestamp()` (lu en `Date`) : les types de colonnes ;
- `nullable(type)` : la colonne accepte null ;
- `withDefault(type)` : la base remplit la colonne quand une insertion ne la donne pas (`serial`, `DEFAULT now()`).

Les identifiants doivent être des `integer` ou des `serial` : `pg` renvoie un `bigint` sous forme de
texte, que `integer()` refuse.

### Lire

```ts
const list = from(journeys)
    .select({
        id: journeys.columns.id,
        title: journeys.columns.title,
        stepsCount: countDistinct(steps.columns.id),
    })
    .leftJoin(steps, eqColumn(steps.columns.journey_id, journeys.columns.id))
    .where(eq(journeys.columns.visibility, "public"))
    .where(contains(journeys.columns.title, search))
    .groupBy(journeys.columns.id)
    .orderBy(countDistinct(steps.columns.id), "desc");

// { id: number; title: string; stepsCount: number }[]
const rows = await fetchAll(database, list.limit(20).offset(40));
// Nombre total de lignes, sans tenir compte de limit ni d'offset : pour la pagination.
const total = await fetchTotal(database, list);
// La première ligne, ou undefined.
const journey = await fetchFirst(database, from(journeys).where(eq(journeys.columns.id, 4)));
```

Une requête est immuable : chaque méthode renvoie une nouvelle requête. On peut donc partir d'une
requête commune et lui ajouter des filtres selon les paramètres reçus.

| Besoin | Fonctions |
|---|---|
| Conditions | `eq`, `ne`, `lt`, `lte`, `gt`, `gte`, `like`, `ilike`, `contains`, `isNull`, `isNotNull`, `inList`, `and`, `or` |
| Jointures | `innerJoin`, `leftJoin`, et `eqColumn` pour comparer deux colonnes |
| Agrégats | `countAll`, `count`, `countDistinct`, `sum`, `avg`, `min`, `max`, avec `groupBy` |
| Tri et pagination | `orderBy(colonne ou agrégat, "asc" ou "desc")`, `limit`, `offset`, `fetchTotal` |

- Plusieurs appels à `where` se combinent avec AND.
- `contains` cherche un texte sans tenir compte de la casse ; `%` et `_` y sont cherchés tels quels.
- Après un `leftJoin`, les colonnes de la table jointe peuvent valoir null : on les sélectionne
  avec `orNull(colonne)`. Sans `orNull`, la lecture échoue avec une `QueryResultError`.
- Avec plusieurs jointures, on compte avec `countDistinct` : joindre les étapes puis les commentaires
  multiplie les lignes, et `count` compterait chaque étape une fois par commentaire.

Le critère de tri demandé par le client n'entre jamais tel quel dans la requête : on le traduit
avec une table fixe, et une valeur inconnue donne le tri par défaut.

```ts
const sorts = new Map<string, Expression<unknown>>([
    ["created", journeys.columns.created_at],
    ["steps", countDistinct(steps.columns.id)],
]);
const sort = sorts.get(requestedSort) ?? journeys.columns.created_at;
```

### Écrire

```ts
// Inscription : si le courriel est déjà pris, aucune ligne n'est renvoyée, sans erreur.
const [created] = await fetchAll(
    database,
    insertInto(users, { email, password_hash, display_name })
        .onConflictDoNothing()
        .returning({ id: users.columns.id }),
);

// Modification réservée à l'autrice : 0 ligne modifiée si le carnet n'existe pas ou n'est pas à elle.
const changed = await run(
    database,
    update(journeys, { title: body.title, summary: body.summary })
        .where(eq(journeys.columns.id, journeyId))
        .where(eq(journeys.columns.author_id, userId)),
);

// Suppression logique, puis suppression définitive.
await run(database, update(comments, { deleted_at: new Date() }).where(eq(comments.columns.id, commentId)));
await run(database, deleteFrom(steps).where(eq(steps.columns.id, stepId)));
```

- `run` renvoie le nombre de lignes touchées. `returning` renvoie les colonnes demandées, à lire avec `fetchAll`.
- Une colonne absente ou `undefined` n'est pas écrite. `null` écrit NULL, seulement dans une colonne `nullable`.
- Les colonnes obligatoires d'un `insertInto` sont vérifiées à la compilation.
- À l'exécution, une colonne non déclarée ou une valeur du mauvais type (`NaN` pour un entier, par
  exemple) lève une `QueryBuilderError`. Une colonne déclarée reste acceptée : c'est à la validation
  de l'application de choisir les champs écrits (l'auteur vient du jeton, jamais du corps de la requête).
- `update` et `deleteFrom` sans `where` refusent de s'exécuter, car ils toucheraient toutes les lignes.
  `where(and())` les vise toutes volontairement.

### Transactions

```ts
await database.transaction(async (transaction) => {
    for (const [index, stepId] of orderedStepIds.entries()) {
        await run(transaction, update(steps, { position: index + 1 }).where(eq(steps.columns.id, stepId)));
    }
});
```

Les requêtes passées à `transaction` s'exécutent sur une même connexion : COMMIT si la fonction
réussit, ROLLBACK si elle lève une erreur, qui est ensuite relancée. Pour ce réordonnancement, une
contrainte d'unicité sur `(journey_id, position)` doit être déclarée `DEFERRABLE INITIALLY DEFERRED` :
sinon deux étapes ont brièvement la même position, et PostgreSQL refuse.

### Sécurité

- Chaque valeur devient un paramètre lié (`$1`, `$2`…), y compris celles de `limit` et `offset` :
  aucune valeur n'est collée dans le texte SQL.
- Les noms de tables et de colonnes ne viennent que des déclarations `defineTable`. Ils sont vérifiés
  (lettres, chiffres et `_`) et entourés de guillemets. Le sens du tri, les opérateurs et les fonctions
  viennent de listes fixes du Query Builder.
- Aucune requête brute : la fonction qui fabrique une requête exécutable (`compileQuery`) n'est pas
  exportée, et `database.execute` n'accepte que ce type de requête.
- Trois erreurs, dont aucun message ne recopie une valeur :
  - `QueryBuilderError` : requête mal construite, détectée avant tout envoi à la base ;
  - `QueryResultError` : une ligne renvoyée ne correspond pas au schéma déclaré ;
  - `DatabaseError` : échec de PostgreSQL, avec un message générique. L'erreur du pilote est gardée
    dans `cause`, pour les journaux uniquement.

### Limites

Non pris en charge, faute de besoin dans l'application : `HAVING`, les jointures `RIGHT` et `FULL`,
l'insertion de plusieurs lignes en une requête, les calculs dans `SET` (`position = position + 1`)
et les sous-requêtes (en dehors du total).
## Contrat HTTP

Le framework expose `createKernel`, `routeRegistry`, `RequestContext`, `Controller`,
`HttpResponse` et `HttpError` depuis `@projet/framework`. Le kernel charge la
configuration une fois, ouvre la base si `DATABASE_URL` est définie, enregistre les
routes puis démarre le serveur. Son arrêt attend la fin des requêtes en cours avant de
fermer la base.

Une route reçoit un `RequestContext` et retourne une `HttpResponse`, avec statut 200
par défaut. Les réponses sont sérialisées en JSON par défaut; un `Content-Type`
explicite permet d'envoyer du texte, des octets ou un flux `Readable`. Les erreurs
HTTP partagent la forme `{ error: { code, message, details? } }`; un contrôleur peut
lever `new HttpError(status, code, message, details)`.

Les routes simples déclarées sur `/users` sont aussi accessibles sur
`/<API_DEFAULT_VERSION>/users`, et `urlFor` génère ce chemin versionné. Les corps de
requête JSON sont analysés avant l'appel du contrôleur et un JSON invalide produit une
réponse 400.

## Routes nommées et groupes

Les routes peuvent être déclarées dans des groupes imbriqués. Le préfixe de chemin,
le préfixe de nom et les middlewares du groupe sont cumulés :

```ts
routeRegistry.group(
    { prefix: "/api/v1", namePrefix: "api.v1.", middleware: [authMiddleware] },
    (api) => {
        api.get("/journeys/{id}", showJourney).name("journeys.show");
    }
);

const url = routeRegistry.urlFor("api.v1.journeys.show", { id: 12 });
```

Une déclaration sans nom doit appeler `.register()`. `routeRegistry.clear()` vide
les routes, leurs noms et les middlewares globaux, notamment entre les tests.

## Configuration et middlewares

`loadConfig()` lit et valide la configuration centralisée. Les secrets PostgreSQL
et JWT restent absents tant qu'ils ne sont pas fournis dans l'environnement; aucune
valeur secrète de remplacement n'est utilisée.

Les middlewares globaux s'ajoutent avec `routeRegistry.use(...)`. Le framework fournit
`createRateLimiter`, `createLoggerMiddleware` et `createCompressionMiddleware`.
Le rate limiter expose `.clear()` pour arrêter ses timers et isoler les tests.

La taille du corps HTTP entrant peut être limitée avec `HTTP_MAX_BODY_SIZE_BYTES`.
Cette limite est distincte de la taille maximale des fichiers téléversés.

## Validation

Le framework fournit sa propre bibliothèque de validation (code dans `packages/framework/src/validation/`).
On décrit le type attendu avec les validateurs regroupés sous `v`, et `validated(schema, controller)`
construit un contrôleur qui vérifie la requête avant d'appeler le sien. Ce contrôleur reçoit les valeurs
déjà vérifiées, avec leur type : aucune conversion à écrire.

```ts
import { HttpError, routeRegistry, v, validated, type Infer } from "@projet/framework";

const journeyInput = v.object({
    title: v.string({ minLength: 1, maxLength: 120 }),
    summary: v.optional(v.string({ maxLength: 2000 })),
    visibility: v.withDefault(v.oneOf(["public", "private"]), "private"),
    tags: v.withDefault(v.array(v.string({ minLength: 1, maxLength: 30 }), { maxLength: 10 }), []),
});

// { title: string; visibility: "public" | "private"; tags: string[]; summary?: string }
type JourneyInput = Infer<typeof journeyInput>;

routeRegistry.post(
    "/journeys",
    validated({ body: journeyInput }, (context, { body }) => {
        // body est vérifié et typé ; un champ non déclaré (authorId, role…) en a été retiré.
        return { status: 201, body };
    })
).name("journeys.store");

// Les paramètres de route et la query string arrivent en texte : fromString les convertit en nombres.
routeRegistry.get(
    "/journeys/{id}/steps",
    validated(
        {
            params: v.object({ id: v.integer({ min: 1, fromString: true }) }),
            query: v.object({
                limit: v.withDefault(v.integer({ min: 1, fromString: true }), 20),
                offset: v.withDefault(v.integer({ min: 0, fromString: true }), 0),
            }),
        },
        (context, { params, query }) => ({ body: { journeyId: params.id, ...query } })
    )
).name("journeys.steps");
```

| Validateur | Options |
|---|---|
| `v.string()` | `minLength`, `maxLength` (en caractères), `pattern` |
| `v.integer()`, `v.number()` | `min`, `max` (inclus), `sign: "positive"` ou `"negative"` (strict), `fromString` |
| `v.boolean()` | `fromString` (`"true"` et `"false"`) |
| `v.oneOf([...])` | les valeurs autorisées ; le type produit est leur union |
| `v.array(élément)` | `minLength`, `maxLength` (en éléments) |
| `v.object({ ... })` | les champs, obligatoires par défaut |
| `v.optional(x)`, `v.withDefault(x, valeur)`, `v.nullable(x)` | champ facultatif, valeur par défaut, `null` accepté |

`v.validate(schéma, valeur)` vérifie une valeur hors d'une requête et renvoie `{ ok: true, value }` ou
`{ ok: false, issues }`.

Une requête invalide reçoit une réponse 422, et le contrôleur n'est pas appelé. Toutes les erreurs
sont renvoyées ensemble, et chacune nomme son champ, préfixé par la partie de la requête :

```json
{
    "error": {
        "code": "VALIDATION_FAILED",
        "message": "Les données envoyées sont invalides.",
        "details": [
            { "field": "body.title", "message": "doit contenir au moins 1 caractère" },
            { "field": "body.tags[2]", "message": "doit être une chaîne de caractères" }
        ]
    }
}
```

### Règles

- **Nettoyage** : `v.object` renvoie un nouvel objet qui ne contient que les clés déclarées, à chaque
  niveau. Un client ne peut donc pas glisser un rôle ou un identifiant d'auteur dans le corps.
- Pour un même champ, seule la première règle non respectée est signalée. Les messages ne recopient
  jamais la valeur reçue, qui peut être un mot de passe.
- `null` n'est pas une absence : un champ `optional` qui vaut `null` est refusé, sauf avec
  `v.optional(v.nullable(...))`.
- Les longueurs se comptent en caractères, comme `varchar(n)` dans PostgreSQL (un emoji compte pour un).
  La longueur est vérifiée avant `pattern`, qui ne s'exécute donc jamais sur une chaîne trop longue.
- `fromString` n'accepte que l'écriture exacte d'un nombre (`"20"`, `"-1.5"`) : `" 20"`, `"1e3"` ou
  `"0x10"` sont refusés.
- Une option incohérente (`min` supérieur à `max`, liste vide, valeur par défaut invalide, `pattern` avec
  le drapeau `g` ou `y`) lève une erreur dès la déclaration du schéma, donc au démarrage.

### Limites

- Une taille de page trop grande doit être ramenée au maximum, et non refusée (§ 3.4 du sujet) : ne pas
  mettre de `max` sur `limit`, mais écrire `Math.min(query.limit, MAX)` dans le contrôleur.
- Les règles qui demandent la base (courriel déjà pris, position au-delà du nombre d'étapes) restent dans
  le contrôleur. `validationErrorResponse(issues)` y produit la même réponse 422.
- Le corps 422, les erreurs du kernel et celles des middlewares d'authentification suivent le même
  format `{ error: { code, message, details? } }`.

## Authentification et mots de passe

Le framework fournit le hachage des mots de passe (`bcryptjs`), les jetons signés (`jsonwebtoken`) et
deux middlewares de contrôle d'accès. Le code est dans `packages/framework/src/auth/`. L'authentification
par jeton est facultative : une application qui ne crée pas de service de jetons n'a pas besoin de
`JWT_SECRET`.

Comme `createRateLimiter(config.rateLimit)`, chaque fabrique reçoit son bloc de la configuration chargée
par `loadConfig()`, et revérifie ses options dès sa création :

```ts
const config = loadConfig();

const passwords = createPasswordHasher(config.passwordHash);
const tokens = createTokenService(config.jwt); // lève une erreur qui nomme JWT_SECRET s'il manque

// Inscription : seule l'empreinte est enregistrée.
const passwordHash = await passwords.hash(password);

// Connexion : findUserByEmail (code de l'application) renvoie undefined pour un courriel inconnu.
const loginInput = v.object({ email: v.string({ maxLength: 254 }), password: v.string() });

const login = validated({ body: loginInput }, async (_context, { body: { email, password } }) => {
    const user = await findUserByEmail(email);

    // Même réponse, et même durée, pour un compte inexistant et pour un mauvais mot de passe.
    if (!(await passwords.verify(password, user?.passwordHash)) || user === undefined) {
        throw new HttpError(401, "UNAUTHORIZED", "Unauthorized");
    }

    return { body: { token: tokens.sign({ userId: String(user.id), role: user.role }) } };
});

// Routes protégées : 401 sans jeton valide, 403 si le rôle ne suffit pas.
const auth = createAuthMiddleware(tokens);

routeRegistry.group(
    { prefix: "/admin", namePrefix: "admin.", middleware: [auth, createRoleMiddleware("admin")] },
    (admin) => {
        admin.get("/users", listUsers).name("users");
    }
);

// Derrière `auth`, le contrôleur lit l'utilisateur dans le contexte.
const me: Controller = ({ auth }) => ({ body: { userId: auth?.userId, role: auth?.role } });
```

| Variable | Rôle | Par défaut |
|---|---|---|
| `JWT_SECRET` | secret de signature des jetons, 32 octets minimum | aucun, exigé seulement par `createTokenService` |
| `JWT_EXPIRES_IN` | durée de vie d'un jeton : `30s`, `15m`, `1h`, `7d`… | `1h` |
| `BCRYPT_SALT_ROUNDS` | coût du hachage, de 4 à 31 | 10 |

### Sécurité

- Le jeton est signé en HS256, le seul algorithme accepté à la vérification : un jeton qui annonce un
  autre algorithme, ou `none` (sans signature), est refusé. La signature puis l'expiration sont
  vérifiées à chaque requête ; le jeton n'est jamais simplement décodé.
- Le contenu du jeton est relu comme une donnée inconnue : `sub` (identifiant), `role` et `exp`
  doivent être présents et du bon type, sinon le jeton est refusé.
- `createAuthMiddleware` lit l'en-tête `Authorization: Bearer <jeton>`. Jeton absent, invalide ou
  expiré : 401 avec `WWW-Authenticate: Bearer`. Sinon, `context.auth` reçoit `{ userId, role }`.
  `createRoleMiddleware(...rôles)` répond ensuite 403 si le rôle ne fait pas partie de la liste.
- Chaque hachage tire un sel aléatoire. Le sel et le coût sont rangés dans l'empreinte : changer
  `BCRYPT_SALT_ROUNDS` n'empêche pas de vérifier les anciennes empreintes.
- bcrypt ne lit que les 72 premiers octets d'un mot de passe. Au-delà, `hash` lève une
  `PasswordTooLongError` et `verify` renvoie `false`, au lieu de tronquer en silence.
- `verify(motDePasse, undefined)` compare quand même le mot de passe à une empreinte factice, au
  même coût : un compte inexistant ne répond pas plus vite qu'un mauvais mot de passe.

### Limites

- `context.auth` est facultatif dans le type `RequestContext` : TypeScript ne sait pas quels
  middlewares précèdent un contrôleur, qui doit donc traiter le cas `undefined`.
- Aucune liste de révocation : se déconnecter consiste à oublier le jeton côté client, et
  l'expiration reste la protection (§ 3.1 du sujet).

## En-têtes de sécurité et CORS

Le kernel applique les deux automatiquement à partir de `loadConfig()` : l'application n'a rien à
enregistrer. Il place deux middlewares (`packages/framework/src/security/`) en tête de la chaîne,
avant les middlewares globaux de l'application, dans cet ordre :

1. `createSecurityHeadersMiddleware(config.securityHeaders)` ajoute les en-têtes de sécurité à la
   réponse. Il est le plus externe : les réponses 403 et 204 du CORS, les 404, 405, 413 et 429 les
   reçoivent aussi. La réponse 500 de secours, envoyée hors de la chaîne après une exception, les
   reçoit directement du kernel.
2. `createCorsMiddleware(config.cors)` traite l'en-tête `Origin` envoyé par le navigateur.

| Variable | Rôle | Par défaut |
|---|---|---|
| `CORS_ENABLED` | active le CORS (`true` ou `false`) | `false` |
| `CORS_ORIGINS` | origines autorisées, séparées par des virgules, ou `*` | aucune, exigée si `CORS_ENABLED=true` |
| `SECURITY_HEADERS` | objet JSON qui remplace la liste par défaut ; `{}` n'en ajoute aucun | voir ci-dessous |

En-têtes de sécurité par défaut :

| En-tête | Valeur | Effet |
|---|---|---|
| `X-Content-Type-Options` | `nosniff` | le navigateur respecte le `Content-Type` sans deviner le format |
| `X-Frame-Options` | `DENY` | aucune page ne peut afficher l'API dans un cadre |
| `Referrer-Policy` | `strict-origin-when-cross-origin` | une autre origine ne reçoit pas le chemin complet de la page d'origine |
| `Content-Security-Policy` | `default-src 'none'; frame-ancestors 'none'` | une réponse ouverte directement, par exemple un SVG téléversé, n'exécute aucun script et ne charge rien |

Un en-tête que la réponse définit déjà, quelle que soit sa casse, est conservé : une route peut
choisir sa propre valeur.

### Comportement du CORS

- CORS inactif : aucun en-tête CORS n'est ajouté, et le navigateur bloque les appels venant d'une
  autre origine. Un préflight reçoit le 405 du routeur.
- Requête sans `Origin` (curl, autre serveur, `GET` de même origine) : rien n'est vérifié.
- `Origin` hors de la liste : réponse 403 `{ "error": "Forbidden" }`, sans appeler la suite de la
  chaîne. C'est vrai aussi pour un `POST` de même origine, que le navigateur envoie avec `Origin` :
  l'origine du front doit figurer dans la liste.
- Préflight d'une origine autorisée (`OPTIONS` avec `Access-Control-Request-Method`) : 204 avec
  `Access-Control-Allow-Origin`, `Access-Control-Allow-Methods: GET, POST, PUT, PATCH, DELETE`,
  `Access-Control-Allow-Headers: Authorization, Content-Type` et `Access-Control-Max-Age: 600`.
  Le préflight est traité avant le routeur, qui répondrait sinon 405.
- Autre requête d'une origine autorisée : la réponse reçoit `Access-Control-Allow-Origin` et
  `Access-Control-Expose-Headers: Retry-After`, pour que le front puisse lire le délai d'un 429.
- `Vary: Origin` est ajouté à chaque réponse, sauf avec `*` où la réponse ne dépend pas de l'origine.
- Aucun `Access-Control-Allow-Credentials` : le jeton passe dans l'en-tête `Authorization`, pas
  dans un cookie.

### Limites

- Le préflight et le refus d'une origine sont produits avant les middlewares de l'application :
  ils ne sont ni journalisés par `createLoggerMiddleware`, ni comptés par le rate limiter.
- La réponse 500 de secours ne reçoit pas d'en-têtes CORS : le navigateur la signale comme une
  erreur CORS. Une gestion centralisée des erreurs placée dans la chaîne lèverait cette limite.
- Méthodes, en-têtes autorisés et durée du préflight sont des constantes du framework, pas des
  variables d'environnement.
