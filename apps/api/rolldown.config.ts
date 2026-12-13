import { defineConfig } from "rolldown";

// Build de production (§2.11) : rolldown regroupe l'API, le framework et les dépendances de production
// (pg, bcryptjs, jsonwebtoken) dans dist/. L'image Docker ne copie que ce dossier : ni sources TypeScript,
// ni node_modules. Rolldown ne vérifie pas les types : `npm run typecheck` reste une étape distincte.
export default defineConfig({
    input: {
        // Le serveur HTTP.
        main: "src/main.ts",
        // La CLI des migrations, lancée par le service `migrate` avant le démarrage de l'API.
        cli: "src/cli.ts",
        // Le changement de rôle d'un compte (npm run user:role en développement).
        "user-role": "src/user-role.ts",
    },
    platform: "node",
    // pg tente de charger ce module natif facultatif seulement si on le lui demande : on ne l'embarque pas.
    external: ["pg-native"],
    output: {
        dir: "dist",
        format: "esm",
        // Le code partagé par main.js et cli.js (framework, pg…) : un fichier commun, rangé à part.
        chunkFileNames: "chunks/[name]-[hash].js",
        // Pas de source map : elle contiendrait le code TypeScript d'origine.
        sourcemap: false,
        cleanDir: true,
    },
});
