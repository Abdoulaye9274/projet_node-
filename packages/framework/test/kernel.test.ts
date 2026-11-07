import { describe, it, expect } from "vitest";
import { startServer, stopServer } from "../src/kernel.ts";

describe("Kernel HTTP", () => {
    it("doit démarrer un serveur HTTP", async () => {
        const server = await startServer(0);

        try {
            expect(server.listening).toBe(true);
        } finally {
            await stopServer(server);
        }
    });
    it("doit arrêter correctement le serveur HTTP", async () => {
        const server = await startServer(0);

        expect(server.listening).toBe(true);

        await stopServer(server);

        expect(server.listening).toBe(false);
    });
    it("doit rejeter le démarrage si le port est occupé", async () => {
        const server = await startServer(0);

        try {
            const address = server.address();

            if (!address || typeof address === "string") {
                throw new Error("Impossible de récupérer le port");
            }

            const occupiedPort = address.port;

            await expect(startServer(occupiedPort)).rejects.toMatchObject({
                code: "EADDRINUSE",
            });
        } finally {
            await stopServer(server);
        }
    });
});