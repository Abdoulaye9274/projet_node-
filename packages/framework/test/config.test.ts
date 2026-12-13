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
            SHUTDOWN_TIMEOUT_MS: "2500",
            TRUST_PROXY: "true",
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
            http: { maxBodyBytes: 8192, trustProxy: true },
            shutdown: { timeoutMs: 2500 },
            api: { defaultVersion: "v2" },
        });
    });

    it("ne fournit aucun secret ou URL de base de données par défaut", () => {
        const config = loadConfig({});

        expect(config.jwt.secret).toBeUndefined();
        expect(config.database).toBeUndefined();
        // Limite et délai sûrs par défaut : 1 Mio de corps JSON, 5 secondes pour s'arrêter.
        expect(config.http.maxBodyBytes).toBe(1024 * 1024);
        expect(config.shutdown.timeoutMs).toBe(5_000);
        // Sans proxy déclaré, l'IP vient toujours de la connexion : X-Forwarded-For est ignoré.
        expect(config.http.trustProxy).toBe(false);
        expect(config.server.port).toBe(3000);
    });

    it("accepte « * » dans CORS_ORIGINS pour autoriser toutes les origines", () => {
        const config = loadConfig({ CORS_ENABLED: "true", CORS_ORIGINS: "*, ,https://example.com" });

        expect(config.cors).toEqual({ enabled: true, allowedOrigins: ["*", "https://example.com"] });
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
        [{ SHUTDOWN_TIMEOUT_MS: "-1" }, "SHUTDOWN_TIMEOUT_MS"],
        [{ RATE_LIMIT_WINDOW_MS: "2147483648" }, "RATE_LIMIT_WINDOW_MS"],
        [{ UPLOAD_ALLOWED_TYPES: "not-a-mime-type" }, "UPLOAD_ALLOWED_TYPES"],
        [{ SERVER_HOST: "   " }, "SERVER_HOST"],
        [{ COMPRESSION_ENABLED: "yes" }, "COMPRESSION_ENABLED"],
        [{ CORS_ORIGINS: "ftp://files.example.com" }, "CORS_ORIGINS"],
        [{ CORS_ORIGINS: "https://example.com/app" }, "CORS_ORIGINS"],
        [{ CORS_ORIGINS: "pas une url" }, "CORS_ORIGINS"],
        [{ SECURITY_HEADERS: "{pas du json" }, "SECURITY_HEADERS"],
        [{ SECURITY_HEADERS: JSON.stringify({ "Mauvais Nom": "x" }) }, "SECURITY_HEADERS"],
        [{ SECURITY_HEADERS: JSON.stringify({ "X-Test": 1 }) }, "SECURITY_HEADERS"],
        [{ SECURITY_HEADERS: JSON.stringify({ "X-Test": "a\r\nSet-Cookie: x" }) }, "SECURITY_HEADERS"],
    // Chaque cas vérifie que l'erreur désigne la variable à corriger.
    ])("rejette une configuration invalide en nommant le paramètre", (env, name) => {
        expect(() => loadConfig(env)).toThrow(name);
    });
});
