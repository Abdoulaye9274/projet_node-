# Projet Node.js

Framework HTTP développé en TypeScript 

## Lancer le serveur en local

Prérequis : Docker et Docker Compose. Les commandes s'exécutent depuis `apps/api`.

1. Créer la configuration locale, si `apps/api/.env` n'existe pas encore (ne jamais le versionner) :

   ```bash
   cp .env.example .env
   ```

   Puis y renseigner `POSTGRES_PASSWORD` (lettres et chiffres, par exemple `openssl rand -hex 24`),
   le même mot de passe dans `DATABASE_URL`, et un `JWT_SECRET` (par exemple `openssl rand -hex 32`).

2. Démarrer la base et l'API :

   ```bash
   docker compose up --build
   ```

   Le conteneur `api` applique les migrations en attente, puis lance l'API avec `tsx watch` sur
   http://127.0.0.1:3000 (le port suit `SERVER_PORT` de `.env`). Le dépôt est monté dans le conteneur :
   une modification de `apps/api/src` ou de `packages/framework/src` relance l'API, sans rebuild.

3. Vérifier :

   ```bash
   curl -i http://127.0.0.1:3000/health
   ```

Commandes utiles :

| Action | Commande |
| --- | --- |
| Démarrer en arrière-plan | `docker compose up -d --build` |
| Suivre les journaux de l'API | `docker compose logs -f api` |
| État des migrations | `docker compose exec api npm run db -- migrate:status` |
| Changer le rôle d'un compte | `docker compose exec api npm run user:role -- <email> <user\|admin>` |
| Arrêter (les données restent) | `docker compose down` |
| Après un changement de dépendances npm | `docker compose up --build --renew-anon-volumes` |

La base reste publiée sur `127.0.0.1:5432` : `npm run dev` hors Docker fonctionne toujours, avec
`DATABASE_URL` pointant sur `127.0.0.1`. Dans le conteneur, `docker-compose.yml` remplace l'hôte par `db`.

## Organisation

- packages/framework : framework HTTP réutilisable
- apps/api : application de carnet de voyage

## Tests

```bash
npm test
```

Lance les tests vitest du framework avec la mesure de couverture (`@vitest/coverage-v8`). La
commande échoue si une ligne, une branche, une fonction ou une instruction de
`packages/framework/src` n'est pas couverte : le seuil est de 100 % (`packages/framework/vitest.config.ts`).
Le rapport détaillé est écrit dans `packages/framework/coverage/index.html`. `npm run test:watch -w
@projet/framework` relance les tests à chaque modification.

Aucune exclusion de couverture n'est utilisée : une branche que les tests ne peuvent pas atteindre
est retirée du code plutôt qu'ignorée.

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

## Migrations

Les tables ne sont pas créées à partir des déclarations `defineTable` : celles-ci décrivent des tables
qui existent déjà. Le schéma de la base est construit par des **migrations**, appliquées dans l'ordre
et notées dans la table `schema_migrations`. Le principe est celui de Symfony, en plus simple : pas de
comparaison automatique entre le code et la base, chaque migration est écrite à la main.

### Commandes

Le framework fournit `runMigrationCli(arguments, options)`. L'application l'appelle depuis son propre
point d'entrée, en lui donnant sa liste de migrations, le dossier où elles sont rangées et sa
configuration de base. Par exemple :

```ts
import { fileURLToPath } from "node:url";
import { loadConfig, runMigrationCli } from "@projet/framework";
import { migrations } from "./migrations/index.ts";

process.exitCode = await runMigrationCli(process.argv.slice(2), {
    migrations,
    directory: fileURLToPath(new URL("./migrations/", import.meta.url)),
    database: loadConfig().database,
});
```

Les arguments reconnus (`DATABASE_URL` est obligatoire, sauf pour `migrate:generate`) :

```text
migrate                         applique les migrations en attente
migrate:status                  [x] appliquée, [ ] en attente, [?] absente de la liste
migrate:rollback [--steps N]    annule la dernière migration (ou les N dernières)
migrate:generate <description>  crée <dossier>/<date>_<description>.ts et réécrit index.ts
help                            affiche l'aide
```

La fonction renvoie le code de sortie (1 en cas d'erreur) sans appeler `process.exit`, et affiche
chaque cause d'une erreur, y compris le message de PostgreSQL.

### Écrire une migration

```ts
import { column, defineMigration, defineTable, eq, integer, run, text, update } from "@projet/framework";

// La table telle qu'elle est à ce moment de l'historique, pour modifier ses données.
const journeys = defineTable("journeys", { id: integer(), visibility: text(), status: text() });

export default defineMigration({
    name: "20261215090000_add_status",
    async up(m) {
        await m.addColumn("journeys", "status", column.text().default("draft").oneOf(["draft", "published"]));
        await run(m.db, update(journeys, { status: "published" }).where(eq(journeys.columns.visibility, "public")));
    },
    async down(m) {
        await m.dropColumn("journeys", "status");
    },
});
```

- **Colonnes** : `column.serial()`, `integer()`, `text()`, `varchar(n)`, `boolean()`, `timestamp()`
  (`timestamptz`). Une colonne est `NOT NULL` par défaut, comme dans `defineTable`. On ajoute
  `.nullable()`, `.primaryKey()`, `.unique()`, `.default(valeur)`, `.defaultNow()`, `.oneOf([...])`
  (`CHECK … IN`) et `.references("table", { onDelete: "cascade" })`.
- **Opérations** (`m`) : `createTable`, `dropTable`, `renameTable`, `addColumn`, `dropColumn`,
  `renameColumn`, `changeColumnType`, `setNotNull`, `dropNotNull`, `setDefault`, `setDefaultNow`,
  `dropDefault`, `addUnique` (option `deferrable`), `dropConstraint`, `createIndex`, `dropIndex`.
- **Données** : `m.db` est la transaction de la migration. Les données se modifient avec le Query
  Builder (`run`, `fetchAll`…), sur une table déclarée dans le fichier de la migration. On ne réutilise
  pas la déclaration de l'application : elle décrit le schéma d'aujourd'hui, pas celui du moment
  de la migration.
- **Liste** : le fichier `index.ts` du dossier des migrations importe les migrations dans l'ordre.
  `migrate:generate` le réécrit à partir des fichiers du dossier, et une liste importée est embarquée
  par le build de production, alors qu'un dossier parcouru au démarrage ne le serait pas.

### Garanties

- Chaque migration s'exécute dans sa propre transaction (PostgreSQL annule aussi les `CREATE` et les
  `ALTER`). Si elle échoue, rien n'est appliqué pour elle, et les migrations précédentes restent appliquées.
- Un verrou consultatif (`pg_advisory_xact_lock`) fait passer l'une après l'autre deux commandes lancées
  en même temps, par exemple deux conteneurs qui démarrent : une migration n'est jamais jouée deux fois.
- Aucune opération n'accepte de SQL écrit par l'appelant. Les noms passent par la même vérification
  que le Query Builder. PostgreSQL n'accepte pas de paramètre `$n` dans un `DEFAULT` ou un `CHECK` :
  ces valeurs sont donc écrites dans le texte SQL par `literalSql`, avec des apostrophes doublées.
  Elles viennent du code des migrations, jamais d'une requête HTTP.

### Limites

Pas de comparaison automatique entre `defineTable` et la base. Pas de types `bigint`, `numeric`, `jsonb`
ni tableau, et pas de `CHECK` libre. `migrate:generate` est une commande de développement : elle écrit
dans le dossier des sources, qui n'existe pas dans l'image de production.

## Contrat HTTP

Le framework expose `createKernel`, `routeRegistry`, `RequestContext`, `Controller`,
`HttpResponse` et `HttpError` depuis `@projet/framework`. Le kernel charge la
configuration une fois, ouvre la base si `DATABASE_URL` est définie, enregistre les
routes puis démarre le serveur. Son arrêt attend la fin des requêtes en cours, au plus
`SHUTDOWN_TIMEOUT_MS` (5 secondes par défaut, sous les 10 secondes que Docker laisse avant `SIGKILL`), avant de couper les connexions restantes et de
fermer la base.

Une route reçoit un `RequestContext` et retourne une `HttpResponse`, avec statut 200
par défaut. Les réponses sont sérialisées en JSON par défaut; un `Content-Type`
explicite permet d'envoyer du texte, des octets ou un flux `Readable`. Une réponse sans `body`,
ou de statut 204 ou 304, part sans corps ni `Content-Type` : `{ status: 204 }` suffit après une
suppression. Un `null` explicite reste envoyé comme le JSON `null`. Les erreurs
HTTP partagent la forme `{ error: { code, message, details? } }`; un contrôleur peut
lever `new HttpError(status, code, message, details)`.

Les routes simples déclarées sur `/users` sont aussi accessibles sur
`/<API_DEFAULT_VERSION>/users`, et `urlFor` génère ce chemin versionné. Les corps de
requête JSON sont analysés avant l'appel du contrôleur et un JSON invalide produit une
réponse 400.

Les paramètres de route arrivent décodés dans `context.params` : `/journeys/a%20b` donne
`{ id: "a b" }`, la valeur que `urlFor` avait encodée. Le routeur décode une seule fois ; un
contrôleur ne doit pas décoder à nouveau. Un encodage invalide (`%E0%A4%A`) produit une réponse
400 `INVALID_PATH`.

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

Le rate limiter et le logger identifient le client par `context.ip`. Par défaut, c'est l'adresse
de la connexion. Derrière un proxy HTTPS, cette adresse est celle du proxy pour tout le monde : avec
`TRUST_PROXY=true`, le framework lit plutôt la dernière adresse de `X-Forwarded-For`, celle que le
proxy ajoute. Les adresses placées avant viennent du client et ne sont jamais lues. Une seule couche
de proxy est prise en compte, et l'option ne doit pas être activée si l'API est joignable directement.

`HTTP_MAX_BODY_SIZE_BYTES` limite la taille des corps lus en mémoire (réponse 413), à 1 Mio
par défaut. Un
formulaire `multipart/form-data` n'y est pas soumis : il est lu en flux, avec les limites des
fichiers téléversés (voir « Téléversement et service de fichiers »).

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
- `Origin` hors de la liste : réponse 403 au format d'erreur commun, code
  `CORS_ORIGIN_NOT_ALLOWED`, sans appeler la suite de la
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

## Téléversement et service de fichiers

Le framework reçoit des fichiers envoyés en `multipart/form-data` et les rend ensuite par une de ses
routes. Le code est dans `packages/framework/src/files/`. `createFileService(config.uploads)` renvoie
trois outils :

- `files.upload(règles, contrôleur)` enveloppe le contrôleur d'une route qui reçoit des fichiers ;
- `files.serve(options)` est le contrôleur d'une route `{path...}` qui envoie un fichier en flux ;
- `files.remove(nom, répertoire?)` supprime un fichier, par exemple l'ancien avatar.

```ts
import { createFileService, loadConfig, routeRegistry, v, validated } from "@projet/framework";

const config = loadConfig();
const files = createFileService(config.uploads);
const AVATARS = "/var/lib/carnet/avatars";

// Profil : nouveau nom affiché, et nouvel avatar facultatif.
routeRegistry
    .put(
        "/me",
        files.upload(
            {
                avatar: {
                    directory: AVATARS,
                    maxSize: "2M",
                    types: ["image/jpeg", "image/png"],
                    optional: true,
                },
            },
            validated(
                { body: v.object({ displayName: v.string({ minLength: 1, maxLength: 80 }) }) },
                async (context, { body }) => {
                    const avatar = context.files?.avatar; // UploadedFile | undefined

                    // … enregistrer body.displayName et avatar?.name en base, puis retirer l'ancien
                    // avatar : await files.remove(ancienNom, AVATARS);

                    return {
                        body: {
                            displayName: body.displayName,
                            avatarUrl:
                                avatar === undefined
                                    ? null
                                    : routeRegistry.urlFor("avatars.show", { path: avatar.name }),
                        },
                    };
                }
            )
        )
    )
    .name("me.update");

// Les avatars sont rendus par une route du framework, en flux.
routeRegistry.get("/avatars/{path...}", files.serve({ directory: AVATARS })).name("avatars.show");
```

### Configuration et règles d'une route

La configuration donne les valeurs par défaut, et aussi les plafonds : une route peut resserrer la
taille et les types, jamais les élargir. `createFileService` revérifie ces valeurs à sa création.

| Variable | Rôle | Par défaut |
|---|---|---|
| `UPLOAD_DIRECTORY` | répertoire des fichiers, absolu ou relatif au dossier de lancement | `uploads` |
| `UPLOAD_MAX_SIZE_BYTES` | taille maximale d'un fichier, en octets | `10485760` (10 Mio) |
| `UPLOAD_ALLOWED_TYPES` | types MIME acceptés, séparés par des virgules | `image/jpeg,image/png` |

Types que le framework sait reconnaître à leur contenu, seuls possibles dans `UPLOAD_ALLOWED_TYPES` :
`image/jpeg` (`.jpg`, `.jpeg`), `image/png`, `image/gif`, `image/webp` et `application/pdf`.

Chaque champ de fichier d'une route se décrit par une règle, dont toutes les options sont facultatives :

| Option | Rôle | Par défaut |
|---|---|---|
| `directory` | répertoire où écrire le fichier, n'importe où sur le disque ; créé au besoin | `UPLOAD_DIRECTORY` |
| `maxSize` | taille maximale, au plus `UPLOAD_MAX_SIZE_BYTES` (voir ci-dessous) | `UPLOAD_MAX_SIZE_BYTES` |
| `types` | types acceptés, choisis parmi `UPLOAD_ALLOWED_TYPES` | `UPLOAD_ALLOWED_TYPES` |
| `optional` | le fichier peut manquer | `false` |

`maxSize` s'écrit en octets (`2048` ou `"2048"`) ou avec une unité : `K`, `M` ou `G`, suivie ou non
de `o` (`"500K"`, `"2M"`, `"2Mo"`, `"1 Go"`), sans tenir compte de la casse. Les unités valent 1024,
1024² et 1024³ octets. Une décimale s'écrit avec un point (`"1.5M"`), et le résultat est arrondi à
l'octet inférieur. Une unité inconnue comme `"2Mb"` est refusée dès la compilation (type `Size`), une
écriture que le type laisse passer mais qui reste invalide (`"1e3"`) l'est au démarrage. Les messages
d'erreur affichent les tailles de la même façon : « dépasse la taille maximale de 2 Mo ».

Une règle incohérente (taille au-delà du plafond, type absent de la configuration, liste vide,
répertoire vide) lève une erreur dès la déclaration de la route, donc au démarrage.

### Ce que reçoit le contrôleur

- `context.files` : les fichiers reçus, par nom de champ. Chacun donne `name` (le nom généré sur le
  disque, à enregistrer en base), `path` (chemin absolu), `type` (reconnu d'après le contenu),
  `size` et `originalName` (le nom donné par le client, à titre indicatif seulement).
- `context.body` : les champs texte du formulaire, en chaînes. `validated` les vérifie comme un corps
  JSON ; un nombre ou un booléen se lit avec `fromString`.

Le contrôleur n'est appelé que si tout le corps a été reçu sans erreur. S'il lève une exception ou
répond avec un statut 400 ou plus (un 422 de `validated`, un conflit…), les fichiers reçus sont
supprimés : aucune entité ne les référence.

### Réponses d'erreur

Elles suivent le format `{ error: { code, message, details } }` de la validation, et `details` nomme
le champ en cause (`files.avatar`, `body.title`, `body`).

| Statut | `code` | Cas |
|---|---|---|
| 400 | `MALFORMED_MULTIPART` | corps mal formé ou tronqué, `boundary` absente ou invalide |
| 413 | `PAYLOAD_TOO_LARGE` | fichier trop gros, plus de 100 parties, plus de 1 Mio de champs texte |
| 415 | `UNSUPPORTED_MEDIA_TYPE` | corps qui n'est pas en `multipart/form-data`, contenu d'un type refusé, extension qui ne correspond pas au contenu |
| 422 | `VALIDATION_FAILED` | fichier obligatoire absent, fichier dans un champ non déclaré, texte dans un champ de fichier, champ envoyé deux fois |

### Sécurité

- **Nom généré** : le fichier est écrit sous `randomUUID()` suivi de l'extension de son type. Le nom
  envoyé par le client n'entre jamais dans le chemin : `../../etc/passwd.png` est écrit comme les
  autres, dans le répertoire de la règle. L'ouverture en mode `wx` refuse d'écraser un fichier.
- **Type lu dans le contenu** : le `Content-Type` et le nom annoncés par le client sont ignorés. Le
  type est reconnu à la signature des premiers octets (12 au plus), et l'extension du nom d'origine
  doit lui correspondre : un script renommé en `.png` est refusé.
- **Taille vérifiée avant l'écriture** : le disque ne reçoit jamais plus que la taille autorisée.
- **En flux** : le kernel ne lit pas en mémoire un corps `multipart/form-data`. Il le laisse au
  contrôleur dans `context.bodyStream`, et `files.upload` écrit chaque fichier au fil de sa réception.
  Seuls les champs texte (1 Mio au plus) et un bloc d'en-têtes (8 Kio au plus) sont gardés en mémoire.
  `HTTP_MAX_BODY_SIZE_BYTES` ne s'applique donc pas à ces corps : leurs limites sont celles ci-dessus.
- **Réponse lisible** : après un refus, la suite du corps est lue sans être gardée, pour que le client
  reçoive le 413 ou le 415 au lieu d'une connexion coupée.
- **Rien ne reste après un échec** : fichier refusé, corps mal formé, connexion coupée, contrôleur en
  erreur… les fichiers déjà écrits pour la requête sont supprimés.

### Service de fichiers

`files.serve({ directory?, parameter? })` lit le chemin dans le paramètre `{path...}` de la route
(`parameter`, `path` par défaut) et sert le fichier du répertoire (`directory`, `UPLOAD_DIRECTORY`
par défaut). La réponse annonce `Content-Type` (d'après l'extension) et `Content-Length`, et son corps
est un flux : le kernel l'envoie morceau par morceau avec `pipeline`, sans jamais charger le fichier
en entier, et le ferme si le client part en cours de route.

Le service refuse de sortir du répertoire :

- **400 `INVALID_PATH`** pour un chemin forgé, avant tout accès au disque : un segment vide ou qui
  commence par un point (`..`, `.env`), une barre oblique inverse, un octet nul, un encodage invalide.
  Le chemin est décodé avant d'être vérifié : `..%2F` est refusé comme `../`.
- **404 `NOT_FOUND`** pour un fichier absent, un dossier, ou un lien symbolique qui mène hors du
  répertoire : le chemin réel du fichier (`realpath`) doit être dans le chemin réel du répertoire.

Un contrôleur peut lui aussi renvoyer un flux : `body` accepte un `Readable` de Node.js, envoyé en
`application/octet-stream` sans `Content-Type` explicite. Le middleware de compression laisse ces
corps tels quels.

### Limites

- Un seul fichier par champ. Plusieurs photos se déclarent en plusieurs champs.
- Pas de requêtes partielles (`Range`) : un téléchargement interrompu repart du début.
- Le contrôle d'accès aux fichiers servis revient à l'application : un groupe de routes avec
  `createAuthMiddleware`, ou un contrôleur qui vérifie les droits avant d'appeler `files.serve`.
- La signature ne vérifie que le début du fichier : un fichier peut être une image valide et contenir
  autre chose après. `X-Content-Type-Options: nosniff` et la CSP par défaut empêchent le navigateur
  d'en exécuter le contenu.
- Si le processus s'arrête brutalement pendant une réception, le fichier partiel reste sur le disque.

## Build et déploiement en production

### Build

```bash
npm run typecheck   # vérification des types par tsc, sans émission : étape distincte et obligatoire
npm run build       # rolldown : apps/api/dist (main.js, cli.js, user-role.js)
```

`apps/api/rolldown.config.ts` regroupe l'API, le framework et les dépendances de production (`pg`,
`bcryptjs`, `jsonwebtoken`) dans `apps/api/dist`, sans source map (elle contiendrait le TypeScript).
`dist/` s'exécute donc sans `node_modules`. rolldown est fixé à la version déjà utilisée par vitest,
pour n'en installer qu'un exemplaire.

### Image Docker

`apps/api/Dockerfile` se construit depuis la racine du monorepo, en plusieurs étapes :

| Étape | Rôle |
| --- | --- |
| `deps` | `npm ci` du monorepo |
| `dev` | image de développement (`tsx watch`), utilisée par `docker-compose.yml` |
| `build` | `tsc --noEmit` puis `npm run build` : une erreur de type empêche l'image d'exister |
| `production` | Alpine + binaire `node` + `dist/`, rien d'autre |

L'image de production ne contient ni sources TypeScript, ni `node_modules`, ni npm. Elle tourne sous
l'utilisateur `node` (uid 1000, non-root), et `dist/` appartient à root : le processus ne peut pas le
modifier. `apps/api/Dockerfile.dockerignore` n'envoie au build qu'une liste blanche (manifestes npm,
`tsconfig.json`, sources) : `.env`, `uploads/` et `node_modules` n'y entrent jamais.

### Déploiement derrière Traefik, par contexte Docker

`apps/api/compose.prod.yml` suppose un Traefik déjà en place sur le serveur, avec un point d'entrée
HTTPS et un résolveur de certificats (Let's Encrypt). Le déploiement se lance **depuis le poste** d'un
membre du groupe, à travers un contexte Docker qui pilote par SSH le démon Docker du serveur :

| Élément | Où |
| --- | --- |
| `compose.prod.yml`, `.env.production`, lecture des variables | sur le poste, dans `apps/api` |
| Contexte de build (liste blanche de `Dockerfile.dockerignore`) | envoyé du poste au serveur |
| Build de l'image, conteneurs, données (`DATA_DIR`) | sur le serveur |

Le serveur n'a besoin ni du dépôt ni de `.env.production`. L'image est construite sur le serveur, donc
pour son processeur, même depuis un Mac ARM. Ce qui est déployé est le dossier de travail du poste,
modifications non commitées comprises : déployer depuis un `main` à jour et propre.

#### Préparer le serveur (une fois)

1. Installer Docker Engine et le plugin Compose, et activer Docker au démarrage de la machine :

   ```bash
   sudo systemctl enable --now docker
   ```

2. Créer un utilisateur de déploiement, membre du groupe `docker` (ce groupe équivaut à un accès root :
   le réserver à ce compte), puis y installer la clé SSH publique de chaque membre qui déploie :

   ```bash
   sudo adduser deploy
   sudo usermod -aG docker deploy
   ```

   Ne jamais exposer le démon Docker sur le réseau (ports 2375/2376) : tout passe par SSH.

3. Relever le nom du réseau Docker de Traefik (`docker network ls`), de son point d'entrée HTTPS et de
   son résolveur de certificats : ils vont dans `TRAEFIK_NETWORK`, `TRAEFIK_ENTRYPOINT` et
   `TRAEFIK_CERT_RESOLVER`.

4. Créer les dossiers de données. `DATA_DIR` est un chemin **du serveur** : `postgres/` reçoit la base,
   `uploads/` les fichiers téléversés. Docker ne les crée pas (exemple avec `DATA_DIR=/srv/carnet`) :

   ```bash
   sudo mkdir -p /srv/carnet/postgres /srv/carnet/uploads
   sudo chown 70:70 /srv/carnet/postgres     # utilisateur postgres de l'image postgres:17-alpine
   sudo chown 1000:1000 /srv/carnet/uploads  # utilisateur node de l'image de l'API
   ```

5. Faire pointer le DNS de `API_DOMAIN` (enregistrement A) vers l'adresse IP du serveur.

#### Préparer le poste (une fois)

1. Vérifier que la connexion SSH fonctionne par clé, sans mot de passe, et que Docker répond :

   ```bash
   ssh deploy@IP_DU_SERVEUR docker info
   ```

   Facultatif, un alias dans `~/.ssh/config` ; `ControlMaster` réutilise la connexion et accélère
   nettement les commandes Docker :

   ```
   Host vps
       HostName IP_DU_SERVEUR
       User deploy
       ControlMaster auto
       ControlPath ~/.ssh/cm-%r@%h:%p
       ControlPersist 10m
   ```

2. Créer le contexte Docker, puis le tester :

   ```bash
   docker context create vps --docker "host=ssh://vps"
   docker --context vps ps
   ```

3. Créer la configuration de production, depuis `apps/api` :

   ```bash
   cp .env.production.example .env.production
   ```

   Renseigner au minimum `API_DOMAIN`, `DATA_DIR`, `POSTGRES_PASSWORD` (`openssl rand -hex 24`) et
   `JWT_SECRET` (`openssl rand -hex 32`), et les trois variables `TRAEFIK_*`. Ce fichier n'est jamais
   versionné : le garder dans un coffre partagé par le groupe. Un autre `POSTGRES_PASSWORD` ferait échouer
   la connexion à une base déjà créée, et un autre `JWT_SECRET` invaliderait tous les jetons.

#### Déployer

Depuis `apps/api`, au premier déploiement comme à chaque mise à jour :

```bash
docker --context vps compose -f compose.prod.yml --env-file .env.production up -d --build --wait
```

Passer `--context` à chaque commande plutôt que `docker context use` : un contexte actif oublié ferait
s'exécuter une commande de développement (`docker compose down -v`…) sur la production.

Commandes utiles, toujours depuis `apps/api` :

| Action | Commande |
| --- | --- |
| État des services | `docker --context vps compose -f compose.prod.yml --env-file .env.production ps` |
| Journaux de l'API | `docker --context vps compose -f compose.prod.yml --env-file .env.production logs -f api` |
| Passer un compte admin | `docker --context vps compose -f compose.prod.yml --env-file .env.production exec api node dist/user-role.js <email> admin` |
| Arrêter (les données restent) | `docker --context vps compose -f compose.prod.yml --env-file .env.production down` |

Ce que fait la pile :

- **HTTPS sur un nom de domaine** : Traefik route `Host(API_DOMAIN)` vers le port 3000 de l'API et
  gère le certificat. L'API ne publie aucun port sur la machine.
- **Base non exposée** : PostgreSQL n'est que sur le réseau interne `internal`, sans port publié.
  Le mot de passe n'a pas de valeur par défaut : compose refuse de démarrer s'il manque.
- **Migrations** : le service `migrate` exécute `node dist/cli.js migrate`, puis s'arrête. L'API ne
  démarre que s'il a réussi.
- **Santé au démarrage** : l'image interroge `/health` toutes les 10 secondes. Traefik n'envoie du
  trafic qu'à un conteneur sain, et `--wait` fait échouer le déploiement si la migration échoue ou si
  l'API n'est pas saine.
- **Persistance** : volumes nommés `db-data` (base) et `uploads` (fichiers téléversés), stockés dans
  `DATA_DIR/postgres` et `DATA_DIR/uploads`. Les données survivent à `down`, aux redéploiements et même à
  `down -v`, qui ne retire que la déclaration des volumes. Sauvegarder `DATA_DIR` suffit. Docker ne modifie
  pas un volume existant : pour changer `DATA_DIR`, arrêter la pile, déplacer les données, puis relancer
  avec `down -v` suivi de `up`.
- **Secrets** : `JWT_SECRET` et le mot de passe ne sont que dans `.env.production`, sur le poste qui
  déploie, exclu de git par `.gitignore`. Le serveur ne les reçoit que dans la configuration des conteneurs.
- **Arrêt gracieux** : `node` reçoit `SIGTERM` directement (forme exec du `CMD`), le kernel termine
  les requêtes en cours (`SHUTDOWN_TIMEOUT_MS`), ferme la base, et le processus sort avec le code 0.
  `stop_grace_period` laisse 15 secondes avant `SIGKILL`.
- **Redémarrage de la machine** : `restart: unless-stopped` relance la base et l'API au démarrage
  de Docker (le service Docker doit être activé au boot, par exemple `systemctl enable docker`).
- **IP des clients** : `TRUST_PROXY=true`, l'IP utilisée par le limiteur de débit et le journal est
  lue dans `X-Forwarded-For` ajouté par Traefik.
