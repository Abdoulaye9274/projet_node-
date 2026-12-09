import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.ts";

describe("Configuration du framework", () => {
    // On passe un environnement contrôlé plutôt que de dépendre de la machine du développeur.
    it("charge les paramètres fournis et les valeurs non secrètes par défaut", () => {
        const config = loadConfig({
            SERVER_HOST: "0.0.0.0",
            SERVER_PORT: "8080",
            DATABASE_URL: "postgresql://user:pass@localhost:5432/travel",
            JWT_SECRET: "a-test-secret",
            JWT_EXPIRES_IN: "2h",
            BCRYPT_SALT_ROUNDS: "12",
            CORS_ENABLED: "true",
            CORS_ORIGINS: "http://localhost:5173,https://example.com",
            UPLOAD_DIRECTORY: "var/uploads",
            UPLOAD_MAX_SIZE_BYTES: "4096",
            UPLOAD_ALLOWED_TYPES: "image/png,application/pdf",
            SECURITY_HEADERS: JSON.stringify({
                "X-Frame-Options": "DENY",
            }),
            RATE_LIMIT_MAX_REQUESTS: "25",
            RATE_LIMIT_WINDOW_MS: "5000",
            COMPRESSION_ENABLED: "false",
            COMPRESSION_MIN_SIZE_BYTES: "512",
            HTTP_MAX_BODY_SIZE_BYTES: "8192",
            API_DEFAULT_VERSION: "v2",
        });

        expect(config).toEqual({
            server: { host: "0.0.0.0", port: 8080 },
            database: {
                connectionString:
                    "postgresql://user:pass@localhost:5432/travel",
                poolMax: 10,
                connectionTimeoutMs: 5000,
            },
            jwt: { secret: "a-test-secret", expiresIn: "2h" },
            passwordHash: { saltRounds: 12 },
            cors: {
                enabled: true,
                allowedOrigins: [
                    "http://localhost:5173",
                    "https://example.com",
                ],
            },
            uploads: {
                directory: "var/uploads",
                maxSizeBytes: 4096,
                allowedTypes: ["image/png", "application/pdf"],
            },
            securityHeaders: { "X-Frame-Options": "DENY" },
            rateLimit: { maxRequests: 25, windowMs: 5000 },
            compression: { enabled: false, minimumSizeBytes: 512 },
            http: { maxBodyBytes: 8192 },
            api: { defaultVersion: "v2" },
        });
    });

    it("ne fournit aucun secret ou URL de base de données par défaut", () => {
        const config = loadConfig({});

        expect(config.jwt.secret).toBeUndefined();
        expect(config.database).toBeUndefined();
        expect(config.http.maxBodyBytes).toBeUndefined();
        expect(config.server.port).toBe(3000);
    });

    it.each([
        [{ SERVER_PORT: "70000" }, "SERVER_PORT"],
        [{ BCRYPT_SALT_ROUNDS: "3" }, "BCRYPT_SALT_ROUNDS"],
        [{ JWT_EXPIRES_IN: "forever" }, "JWT_EXPIRES_IN"],
        [{ DATABASE_URL: "http://localhost/db" }, "DATABASE_URL"],
        [{ SECURITY_HEADERS: "[]" }, "SECURITY_HEADERS"],
        [{ API_DEFAULT_VERSION: "latest" }, "API_DEFAULT_VERSION"],
        [{ CORS_ENABLED: "true" }, "CORS_ORIGINS"],
        [{ HTTP_MAX_BODY_SIZE_BYTES: "0" }, "HTTP_MAX_BODY_SIZE_BYTES"],
        [{ RATE_LIMIT_WINDOW_MS: "2147483648" }, "RATE_LIMIT_WINDOW_MS"],
        [{ UPLOAD_ALLOWED_TYPES: "not-a-mime-type" }, "UPLOAD_ALLOWED_TYPES"],
    // Chaque cas vérifie que l'erreur désigne la variable à corriger.
    ])("rejette une configuration invalide en nommant le paramètre", (env, name) => {
        expect(() => loadConfig(env)).toThrow(name);
    });
});
