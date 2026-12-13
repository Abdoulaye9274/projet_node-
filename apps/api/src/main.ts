import { join } from "node:path";
import {
    createCompressionMiddleware,
    createFileService,
    createKernel,
    createLoggerMiddleware,
    createPasswordHasher,
    createRateLimiter,
    createTokenService,
    loadConfig,
    routeRegistry,
} from "@projet/framework";
import { createRequestMetrics } from "./metrics.ts";
import { registerRoutes as registerApplicationRoutes } from "./routes.ts";

const config = loadConfig();
const passwords = createPasswordHasher(config.passwordHash);
const tokens = createTokenService(config.jwt);
const files = createFileService(config.uploads);
const avatarDirectory = join(config.uploads.directory, "avatars");
const coverDirectory = join(config.uploads.directory, "covers");
const stepPhotoDirectory = join(config.uploads.directory, "steps");
const metrics = createRequestMetrics();

export const kernel = createKernel({
    config,
    registerRoutes(database) {
        if (database === undefined) {
            throw new Error("DATABASE_URL doit être défini pour démarrer l'API.");
        }

        // Le logger englobe le limiteur : les refus 429 sont eux aussi mesurés et journalisés.
        routeRegistry.use(createLoggerMiddleware((record) => {
            metrics.record(record);
            console.info(JSON.stringify(record));
        }));
        routeRegistry.use(createRateLimiter(config.rateLimit));
        routeRegistry.use(createCompressionMiddleware(config.compression));

        routeRegistry
            .get("/health", () => ({
                body: { status: "ok" },
            }))
            .name("health");

        routeRegistry
            .get("/metrics", () => ({
                body: metrics.snapshot(),
            }))
            .name("metrics");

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
