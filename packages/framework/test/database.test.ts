import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { compileQuery } from "../src/orm/compiled-query.ts";
import type { DatabaseConfig } from "../src/orm/database-config.ts";
import { closeDatabase, openDatabase } from "../src/orm/database.ts";
import { DatabaseError } from "../src/orm/errors.ts";

// Le module `pg` est remplacé par un faux : les tests ne dépendent d'aucune base démarrée.
const pg = vi.hoisted(() => ({ Pool: vi.fn() }));
vi.mock("pg", () => pg);

type FakeResult = { rows: unknown[]; rowCount: number | null };

const EMPTY_RESULT: FakeResult = { rows: [], rowCount: 0 };

const CONFIG: DatabaseConfig = {
    connectionString: "postgres://carnet:secret@localhost:5432/carnet_voyage",
    poolMax: 4,
    connectionTimeoutMs: 1000,
};

// Fabrique un faux pool (et la connexion qu'il prête) que `new Pool(...)` renverra.
function createFakePool() {
    const client = {
        query: vi.fn<(text: string, values?: unknown[]) => Promise<FakeResult>>().mockResolvedValue(EMPTY_RESULT),
        release: vi.fn<(destroy?: boolean) => void>(),
    };
    const pool = {
        query: vi.fn<(text: string, values?: unknown[]) => Promise<FakeResult>>().mockResolvedValue(EMPTY_RESULT),
        connect: vi.fn<() => Promise<typeof client>>().mockResolvedValue(client),
        end: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
        on: vi.fn<(event: string, listener: (error: Error) => void) => void>(),
    };

    // `function` et non une fonction fléchée : `Pool` est appelé avec `new`.
    pg.Pool.mockImplementation(function () {
        return pool;
    });

    return { pool, client };
}

beforeEach(() => {
    pg.Pool.mockReset();
});

afterEach(() => {
    vi.restoreAllMocks();
});

describe("openDatabase", () => {
    it("crée le pool à partir de la configuration et vérifie que la base répond", async () => {
        const { pool } = createFakePool();

        await openDatabase(CONFIG);

        expect(pg.Pool).toHaveBeenCalledWith({
            connectionString: CONFIG.connectionString,
            max: 4,
            connectionTimeoutMillis: 1000,
        });
        expect(pool.query).toHaveBeenCalledWith("SELECT 1");
        expect(pool.on).toHaveBeenCalledWith("error", expect.any(Function));
    });

    it("échoue avec une DatabaseError et ferme le pool si la base est injoignable", async () => {
        const { pool } = createFakePool();
        const cause = new Error("connect ECONNREFUSED 127.0.0.1:5432");
        pool.query.mockRejectedValueOnce(cause);

        const error = await openDatabase(CONFIG).catch((reason: unknown) => reason);

        expect(error).toBeInstanceOf(DatabaseError);
        expect(error).toMatchObject({ name: "DatabaseError", cause });
        expect(pool.end).toHaveBeenCalledOnce();
    });

    it("signale une connexion inactive perdue sans faire planter le processus", async () => {
        const { pool } = createFakePool();
        const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
        await openDatabase(CONFIG);

        const listener = pool.on.mock.calls[0]?.[1];

        expect(listener).toBeDefined();
        expect(() => listener?.(new Error("terminating connection"))).not.toThrow();
        expect(consoleError).toHaveBeenCalledWith(
            "[database] Une connexion inactive a été perdue :",
            "terminating connection",
        );
    });
});

describe("execute", () => {
    it("envoie le SQL et ses valeurs liées séparément, et renvoie les lignes", async () => {
        const { pool } = createFakePool();
        const database = await openDatabase(CONFIG);
        pool.query.mockResolvedValueOnce({ rows: [{ id: 1, title: "Islande" }], rowCount: 1 });

        const result = await database.execute(compileQuery("SELECT id, title FROM journeys WHERE id = $1", [1]));

        expect(pool.query).toHaveBeenLastCalledWith("SELECT id, title FROM journeys WHERE id = $1", [1]);
        expect(result).toEqual({ rows: [{ id: 1, title: "Islande" }], rowCount: 1 });
    });

    it("renvoie 0 ligne affectée quand pg ne compte pas les lignes", async () => {
        const { pool } = createFakePool();
        const database = await openDatabase(CONFIG);
        pool.query.mockResolvedValueOnce({ rows: [], rowCount: null });

        const result = await database.execute(compileQuery("LISTEN activity", []));

        expect(result.rowCount).toBe(0);
    });

    it("enveloppe l'erreur du pilote dans une DatabaseError", async () => {
        const { pool } = createFakePool();
        const database = await openDatabase(CONFIG);
        const cause = new Error('relation "journeys" does not exist');
        pool.query.mockRejectedValueOnce(cause);

        const error = await database.execute(compileQuery("SELECT * FROM journeys", [])).catch((reason: unknown) => reason);

        expect(error).toBeInstanceOf(DatabaseError);
        expect(error).toMatchObject({ message: "La requête SQL a échoué.", cause });
    });
});

describe("compileQuery", () => {
    it("copie les valeurs : modifier le tableau d'origine ne change pas la requête", () => {
        const values: unknown[] = [1];

        const query = compileQuery("SELECT $1", values);
        values.push(2);

        expect(query.text).toBe("SELECT $1");
        expect(query.values).toEqual([1]);
    });
});

describe("transaction", () => {
    it("exécute le travail entre BEGIN et COMMIT puis rend la connexion au pool", async () => {
        const { client } = createFakePool();
        const database = await openDatabase(CONFIG);
        const insert = compileQuery("INSERT INTO journeys (title) VALUES ($1)", ["Islande"]);

        const result = await database.transaction(async (transaction) => {
            await transaction.execute(insert);
            return "terminé";
        });

        expect(result).toBe("terminé");
        expect(client.query.mock.calls).toEqual([
            ["BEGIN", []],
            [insert.text, ["Islande"]],
            ["COMMIT", []],
        ]);
        expect(client.release).toHaveBeenCalledOnce();
        expect(client.release).toHaveBeenCalledWith(false);
    });

    it("annule avec ROLLBACK et relance l'erreur d'origine si le travail échoue", async () => {
        const { client } = createFakePool();
        const database = await openDatabase(CONFIG);
        const failure = new Error("règle métier non respectée");

        await expect(
            database.transaction(async () => {
                throw failure;
            }),
        ).rejects.toBe(failure);

        expect(client.query.mock.calls).toEqual([["BEGIN", []], ["ROLLBACK"]]);
        expect(client.release).toHaveBeenCalledWith(false);
    });

    it("détruit la connexion au lieu de la rendre au pool si le ROLLBACK échoue", async () => {
        const { client } = createFakePool();
        const database = await openDatabase(CONFIG);
        const failure = new Error("règle métier non respectée");
        client.query.mockImplementation(async (text) => {
            if (text === "ROLLBACK") {
                throw new Error("connexion coupée");
            }
            return EMPTY_RESULT;
        });

        await expect(
            database.transaction(async () => {
                throw failure;
            }),
        ).rejects.toBe(failure);

        expect(client.release).toHaveBeenCalledWith(true);
    });

    it("lève une DatabaseError sans lancer le travail si aucune connexion n'est disponible", async () => {
        const { pool } = createFakePool();
        const database = await openDatabase(CONFIG);
        const cause = new Error("timeout exceeded when trying to connect");
        pool.connect.mockRejectedValueOnce(cause);
        const work = vi.fn(async () => "jamais exécuté");

        const error = await database.transaction(work).catch((reason: unknown) => reason);

        expect(error).toBeInstanceOf(DatabaseError);
        expect(error).toMatchObject({ cause });
        expect(work).not.toHaveBeenCalled();
    });
});

describe("closeDatabase", () => {
    it("ferme le pool, et ne fait rien si on l'appelle une seconde fois", async () => {
        const { pool } = createFakePool();
        const database = await openDatabase(CONFIG);

        await closeDatabase(database);
        await closeDatabase(database);

        expect(pool.end).toHaveBeenCalledOnce();
    });
});
