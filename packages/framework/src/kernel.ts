import { createServer, type Server } from "node:http";

export function startServer(port: number): Promise<Server> {
    return new Promise((resolve, reject) => {
        const server = createServer((req, res) => {
            res.end("Serveur démarré");
        });

        function onListening() {
            server.removeListener("error", onError);
            resolve(server);
        }

        function onError(error: Error) {
            server.removeListener("listening", onListening);
            reject(error);
        }

        server.once("listening", onListening);
        server.once("error", onError);

        server.listen(port);
    });
}   
export function stopServer(server: Server): Promise<void> {
    return new Promise((resolve, reject) => {
        server.close((error) => {
            if (error) {
                reject(error);
            } else {
                resolve();
            }
        });
    });
}

