# syntax=docker/dockerfile:1
#
# Image de l'API, construite depuis la RACINE du monorepo (l'API importe packages/framework) :
#   docker build -f apps/api/Dockerfile --target production .
# Les compose de ce dossier fixent déjà ce contexte. Le fichier Dockerfile.dockerignore, à côté,
# n'envoie au build que les manifestes npm et les sources : jamais .env, uploads/, node_modules ni dist/.
#
# Étapes :
#   deps        dépendances npm du monorepo, outils de développement compris
#   dev         développement local : tsx watch sur les sources montées par docker-compose.yml
#   build       vérification des types, puis build rolldown vers apps/api/dist
#   production  Alpine nue + binaire node + dist/, utilisateur non-root

# Les deux versions vont ensemble : le binaire node est copié de l'image node vers l'Alpine de même version.
ARG NODE_VERSION=26.15.0
ARG ALPINE_VERSION=3.24

FROM node:${NODE_VERSION}-alpine${ALPINE_VERSION} AS deps
WORKDIR /app
# Les manifestes seuls d'abord : la couche `npm ci` reste en cache tant qu'aucune dépendance ne change.
COPY package.json package-lock.json ./
COPY packages/framework/package.json packages/framework/
COPY apps/api/package.json apps/api/
RUN npm ci --no-audit --no-fund

FROM deps AS dev
ENV NODE_ENV=development NPM_CONFIG_UPDATE_NOTIFIER=false
WORKDIR /app/apps/api
# Les sources ne sont pas copiées : docker-compose.yml monte le dépôt, et tsx relance l'API à chaque modification.
USER node
EXPOSE 3000
CMD ["npx", "tsx", "watch", "src/main.ts"]

FROM deps AS build
COPY tsconfig.json ./
COPY packages/framework/src packages/framework/src
COPY apps/api/rolldown.config.ts apps/api/
COPY apps/api/src apps/api/src
# Le bundler ne vérifie pas les types (§2.11) : un code mal typé ne produit pas d'image.
RUN npx tsc --noEmit
RUN npm run build -w @projet/api

# Image finale : pas l'image node (npm, corepack, yarn, en-têtes de compilation…), mais une Alpine
# nue avec le seul binaire node et ses bibliothèques. Ni npm, ni node_modules, ni sources TypeScript.
FROM alpine:${ALPINE_VERSION} AS production
# Bibliothèques dont dépend le binaire node (`ldd /usr/local/bin/node` dans l'image node) :
# libstdc++ et libgcc partout, libatomic en plus sur amd64. Une bibliothèque manquante fait échouer
# node au lancement avec le code 127.
RUN apk add --no-cache libstdc++ libgcc libatomic \
    && addgroup -g 1000 node \
    && adduser -u 1000 -G node -s /sbin/nologin -D node
COPY --from=deps /usr/local/bin/node /usr/local/bin/node
ENV NODE_ENV=production
WORKDIR /app
# Le dossier des fichiers téléversés appartient à `node` : le volume nommé monté ici en hérite à sa création.
RUN mkdir uploads && chown node:node uploads
# dist/ reste la propriété de root : le processus peut le lire, pas le modifier.
COPY --from=build /app/apps/api/dist ./dist
# Utilisateur non-root créé plus haut (uid 1000) : le processus de l'API ne tourne jamais en root.
USER node
EXPOSE 3000
# /health répond {"status":"ok"} ; Traefik n'envoie du trafic qu'à un conteneur sain,
# et `docker compose up --wait` échoue si l'API ne le devient pas.
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=3 \
    CMD ["node", "-e", "fetch('http://127.0.0.1:3000/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
# Forme exec : node reçoit directement SIGTERM, et le kernel termine les requêtes puis ferme la base.
CMD ["node", "dist/main.js"]
