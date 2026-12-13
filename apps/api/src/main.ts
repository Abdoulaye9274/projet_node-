import { join } from "node:path";
import {
    createFileService,
    createKernel,
    createPasswordHasher,
    createTokenService,
    loadConfig,
    routeRegistry,
} from "@projet/framework";
import { registerRoutes as registerApplicationRoutes } from "./routes.ts";

const config = loadConfig();
const passwords = createPasswordHasher(config.passwordHash);
const tokens = createTokenService(config.jwt);
const files = createFileService(config.uploads);
const avatarDirectory = join(config.uploads.directory, "avatars");
const coverDirectory = join(config.uploads.directory, "covers");
const stepPhotoDirectory = join(config.uploads.directory, "steps");

export const kernel = createKernel({
    config,
    registerRoutes(database) {
        if (database === undefined) {
            throw new Error("DATABASE_URL doit être défini pour démarrer l'API.");
        }

        routeRegistry
            .get("/health", () => ({
                body: { status: "ok" },
            }))
            .name("health");

        registerApplicationRoutes(
            database,
            passwords,
            tokens,
            files,
            avatarDirectory,
            coverDirectory,
            stepPhotoDirectory,
        );
    },
});

await kernel.start();

const { host, port } = kernel.config.server;
console.log(`API démarrée sur http://${host}:${port}`);
