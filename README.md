# Projet Node.js

Framework HTTP développé en TypeScript 

## Organisation

- packages/framework : framework HTTP réutilisable
- apps/api : application de carnet de voyage

## Contrat HTTP

Le framework expose `routeRegistry`, `RequestContext`, `Controller` et `HttpResponse`
depuis `@projet/framework`. Une route reçoit un `RequestContext` et retourne une
`HttpResponse` contenant un corps, avec statut 200 par défaut. Les réponses sont
sérialisées en JSON par défaut; un `Content-Type` explicite permet d'envoyer du texte
ou des octets. Les corps de requête JSON sont analysés avant l'appel du contrôleur et
un JSON invalide produit une réponse 400.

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

La limite de taille du corps HTTP entrant reste à implémenter; elle est distincte de
la taille maximale des fichiers téléversés configurée par `loadConfig()`.