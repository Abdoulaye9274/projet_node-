# API des carnets de voyage

Les commandes ci-dessous s'exécutent depuis `apps/api`, après installation des dépendances du monorepo.
Pour une nouvelle installation, copier `.env.example` en `.env`, puis renseigner le mot de passe PostgreSQL,
le même mot de passe dans `DATABASE_URL` et un `JWT_SECRET` aléatoire. Le mot de passe ne contient
que des lettres et des chiffres : `docker-compose.yml` l'insère tel quel dans l'URL de connexion du conteneur.
Conserver son `.env` s'il existe déjà.

Tout dans Docker (base + API avec `tsx watch`, migrations appliquées au démarrage) :

```bash
docker compose up --build
```

Ou la base seule dans Docker et l'API sur la machine :

```bash
docker compose up -d db
npm run db -- migrate
npm run db -- migrate:status
npm run dev
```

## Liste des endpoints

`http/api.http` liste toutes les routes de l'API, avec un exemple de requête pour chacune et les erreurs à
démontrer (401, 404, 405, 422, chemin forgé). Il s'ouvre avec le client HTTP de PhpStorm/WebStorm, ou avec
l'extension httpyac de VS Code. Choisir l'environnement `local` (http://127.0.0.1:3000) ou `production`
(https://carnet-voyage.theo-gambier.fr), défini dans `http/http-client.env.json`, puis exécuter les requêtes
dans l'ordre. La première crée un compte de démonstration aléatoire ; les suivantes réutilisent le jeton et
les identifiants renvoyés. Les uploads envoient `http/image.png`.

Le déploiement de production (`Dockerfile`, `compose.prod.yml`, `.env.production.example`) est décrit dans
le README à la racine du dépôt, section « Build et déploiement en production ».

## Mise à jour des courriels

Les courriels sont nettoyés et mis en minuscules avant validation, à l'inscription, à la connexion et dans
`npm run user:role -- <email> <user|admin>`. La contrainte `UNIQUE(email)` s'applique ainsi à la forme stockée.

Avant de redémarrer l'API corrigée, arrêter l'ancienne instance et appliquer les migrations.
La nouvelle migration `20261213000000_normalize_user_emails` normalise les courriels existants sans
modifier les identifiants, mots de passe, rôles ou carnets. Si deux comptes aboutissent à la même adresse,
elle échoue sans appliquer de changement : attribuer des adresses distinctes aux comptes concernés avant
de la relancer. Aucune suppression automatique n'est effectuée.

Le fichier de création des utilisateurs a été renommé pour correspondre à son nom déclaré
`20261212000000_create_users`. Ce nom déclaré reste inchangé : une base déjà migrée ne recrée pas la table.

## Journalisation, limitation et compression

Les middlewares globaux sont enregistrés dans cet ordre : journalisation, limitation de débit, compression.
Le journal JSON contient les informations fournies par le framework, notamment le statut, la durée et le
nom de la route. Le logger englobe le limiteur et comptabilise donc aussi ses réponses 429.

| Variable | Valeur par défaut |
| --- | --- |
| `RATE_LIMIT_MAX_REQUESTS` | 100 requêtes par IP dans la fenêtre |
| `RATE_LIMIT_WINDOW_MS` | 60 000 ms, fenêtre glissante |
| `COMPRESSION_ENABLED` | `true` |
| `COMPRESSION_MIN_SIZE_BYTES` | 1 024 octets |

Une modification de `.env` nécessite un redémarrage du serveur.
Pour une démonstration, on peut réduire temporairement la limite de requêtes ou le seuil de compression.
Une réponse gzip suppose aussi que le client l'accepte avec `Accept-Encoding: gzip`.

## État et métriques

`GET /health` renvoie `{"status":"ok"}`. `GET /metrics` expose :

- `uptimeSeconds` : durée de fonctionnement de l'application ;
- `requestsTotal` : nombre de requêtes terminées observées par le logger ;
- `averageDurationMs` : durée moyenne de ces requêtes ;
- `requestsByStatus` : compteurs par statut, notamment 200, 404 et 429.

Les métriques sont en mémoire, sans données personnelles, et repartent à zéro à chaque redémarrage.
La requête `/metrics` elle-même est comptée une fois sa réponse produite, donc à la lecture suivante.
Ces routes suivent aussi la version par défaut du framework : `/v1/health` et `/v1/metrics`.
Elles passent par les mêmes middlewares globaux, y compris la limitation de débit.

```bash
BASE_URL="http://127.0.0.1:3000"
curl -i "$BASE_URL/health"
curl -i "$BASE_URL/metrics"
curl -i "$BASE_URL/v1/metrics" -H "Accept-Encoding: gzip"
```

Avec le seuil par défaut, une réponse de métriques courte peut rester non compressée.
Pour observer la compression sur les données métier, demander un détail v2 suffisamment volumineux
avec `Accept-Encoding: gzip`, en fournissant un jeton si le carnet est privé.

## Détail métier v2

`GET /v2/journeys/{id}` fournit le carnet, son auteur, ses tags, ses compteurs, ses étapes et ses commentaires
dans une seule réponse HTTP. Le client effectue donc un seul aller-retour pour obtenir ces éléments.
Les étapes et commentaires sont paginés séparément ; les pages suivantes demandent un nouvel appel.

Le contrôleur exécute plusieurs requêtes SQL via le Query Builder, dont certaines en parallèle, pour garder
les contrôles de visibilité, les totaux et les paginations indépendants. « Un seul aller-retour » est ici
interprété comme un seul appel HTTP du client, pas comme une unique requête SQL.
