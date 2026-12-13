import { fileURLToPath } from "node:url";
import { loadConfig, runMigrationCli } from "@projet/framework";
import { migrations } from "./migrations/index.ts";

process.exitCode = await runMigrationCli(process.argv.slice(2), {
    migrations,
    directory: fileURLToPath(new URL("./migrations/", import.meta.url)),
    database: loadConfig().database,
});
