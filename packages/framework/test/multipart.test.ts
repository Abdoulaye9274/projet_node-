import { describe, expect, it } from "vitest";
import {
    createMultipartParser,
    isMultipartFormData,
    MalformedMultipartError,
    MAX_PART_HEADERS_BYTES,
    parseHeaderParameters,
    readBoundary,
    type MultipartEvent,
} from "../src/files/multipart.ts";

const BOUNDARY = "----limite42";

/** Assemble des lignes avec CRLF, comme les écrit un navigateur. */
function lines(...parts: string[]): Buffer {
    return Buffer.from(parts.join("\r\n"), "utf8");
}

type ParsedPart = { name: string; filename?: string; content: string };

/**
 * Regroupe les événements par partie, pour comparer le résultat d'un coup d'œil. Les octets sont
 * assemblés avant d'être décodés : un caractère accentué peut être coupé entre deux morceaux.
 */
function toParts(events: readonly MultipartEvent[]): ParsedPart[] {
    const parts: { headers: { name: string; filename?: string }; chunks: Buffer[] }[] = [];
    let ended = true;

    for (const event of events) {
        if (event.kind === "part") {
            expect(ended).toBe(true);
            parts.push({ headers: event.headers, chunks: [] });
            ended = false;
        } else {
            const last = parts.at(-1);
            expect(last).toBeDefined();
            expect(ended).toBe(false);

            if (last !== undefined && event.kind === "data") {
                last.chunks.push(event.bytes);
            } else {
                ended = true;
            }
        }
    }

    expect(ended).toBe(true);
    return parts.map(({ headers, chunks }) => ({
        ...headers,
        content: Buffer.concat(chunks).toString("utf8"),
    }));
}

/** Envoie `input` au parseur par morceaux de `chunkSize` octets. */
function parse(input: Buffer, chunkSize = input.length): ParsedPart[] {
    const parser = createMultipartParser(BOUNDARY);
    const events: MultipartEvent[] = [];

    for (let start = 0; start < input.length; start += chunkSize) {
        events.push(...parser.push(input.subarray(start, start + chunkSize)));
    }

    parser.end();
    return toParts(events);
}

function expectMalformed(input: Buffer, message: string): void {
    const parser = createMultipartParser(BOUNDARY);
    expect(() => {
        parser.push(input);
        parser.end();
    }).toThrow(new MalformedMultipartError(message));
}

const FORM = lines(
    `--${BOUNDARY}`,
    'Content-Disposition: form-data; name="title"',
    "",
    "Mon carnet",
    `--${BOUNDARY}`,
    'Content-Disposition: form-data; name="cover"; filename="plage.jpg"',
    "Content-Type: image/jpeg",
    "",
    "octets\r\n--presque\r\n-- un séparateur",
    `--${BOUNDARY}`,
    'content-disposition: form-data; name="empty"',
    "",
    "",
    `--${BOUNDARY}--`,
    ""
);

const EXPECTED: ParsedPart[] = [
    { name: "title", content: "Mon carnet" },
    { name: "cover", filename: "plage.jpg", content: "octets\r\n--presque\r\n-- un séparateur" },
    { name: "empty", content: "" },
];

describe("Content-Type multipart/form-data", () => {
    it("reconnaît multipart/form-data, sans tenir compte de la casse", () => {
        expect(isMultipartFormData(`multipart/form-data; boundary=${BOUNDARY}`)).toBe(true);
        expect(isMultipartFormData("Multipart/Form-Data")).toBe(true);
        expect(isMultipartFormData("application/json")).toBe(false);
        expect(isMultipartFormData("multipart/mixed; boundary=x")).toBe(false);
        expect(isMultipartFormData(undefined)).toBe(false);
    });

    it("lit la limite, entre guillemets ou non", () => {
        expect(readBoundary(`multipart/form-data; boundary=${BOUNDARY}`)).toBe(BOUNDARY);
        expect(readBoundary('multipart/form-data; BOUNDARY="avec espace"; charset=utf-8')).toBe(
            "avec espace"
        );
    });

    it("refuse une limite absente, invalide ou trop longue", () => {
        expect(readBoundary("multipart/form-data")).toBeUndefined();
        expect(readBoundary("multipart/form-data; charset=utf-8")).toBeUndefined();
        expect(readBoundary('multipart/form-data; boundary="fin en espace "')).toBeUndefined();
        expect(readBoundary('multipart/form-data; boundary="a<b>"')).toBeUndefined();
        expect(readBoundary(`multipart/form-data; boundary=${"a".repeat(71)}`)).toBeUndefined();
        expect(readBoundary(`multipart/form-data; boundary=${"a".repeat(70)}`)).toBe("a".repeat(70));
    });

    it("ne lit pas de limite hors de multipart/form-data", () => {
        expect(readBoundary("application/json; boundary=abc")).toBeUndefined();
        expect(readBoundary(undefined)).toBeUndefined();
    });

    it("lit les paramètres d'un en-tête, avec un point-virgule entre guillemets", () => {
        const parameters = parseHeaderParameters(
            'form-data; NAME="cover" ; filename="plage;%22nuit%22.jpg"; size=12'
        );

        expect(Object.fromEntries(parameters)).toEqual({
            name: "cover",
            filename: "plage;%22nuit%22.jpg",
            size: "12",
        });
    });

    it("garde les barres obliques inverses, comme les envoient les navigateurs", () => {
        expect(
            parseHeaderParameters('form-data; name="a"; filename="C:\\Users\\moi\\plage.jpg"').get("filename")
        ).toBe("C:\\Users\\moi\\plage.jpg");
    });

    it("ne plante pas sur une chaîne entre guillemets non fermée", () => {
        expect(parseHeaderParameters('form-data; name="cover').get("name")).toBe("");
    });
});

describe("Parseur multipart en flux", () => {
    it("rend les champs, les fichiers et un champ vide", () => {
        expect(parse(FORM)).toEqual(EXPECTED);
    });

    it("donne le même résultat quelle que soit la découpe du corps en morceaux", () => {
        // Chaque taille place les coupures ailleurs : au milieu d'un séparateur, d'un CRLF, des en-têtes…
        for (let chunkSize = 1; chunkSize <= FORM.length; chunkSize += 1) {
            expect(parse(FORM, chunkSize)).toEqual(EXPECTED);
        }
    });

    it("ignore le préambule et l'épilogue", () => {
        const input = Buffer.concat([
            lines("Texte avant le formulaire, ignoré", ""),
            FORM,
            lines("Texte après, ignoré lui aussi"),
        ]);

        for (const chunkSize of [1, 7, input.length]) {
            expect(parse(input, chunkSize)).toEqual(EXPECTED);
        }
    });

    it("ne renvoie plus rien après le séparateur final", () => {
        const parser = createMultipartParser(BOUNDARY);
        parser.push(FORM);

        expect(parser.push(Buffer.from("épilogue"))).toEqual([]);
        expect(() => parser.end()).not.toThrow();
    });

    it("rend le contenu d'un gros fichier au fil de l'eau, sans attendre la fin de la partie", () => {
        const parser = createMultipartParser(BOUNDARY);
        const start = parser.push(
            lines(`--${BOUNDARY}`, 'Content-Disposition: form-data; name="f"; filename="a.bin"', "", "")
        );
        const middle = parser.push(Buffer.alloc(64 * 1024, 0x61));

        expect(start).toEqual([{ kind: "part", headers: { name: "f", filename: "a.bin" } }]);
        // Seuls les derniers octets, qui pourraient commencer un séparateur, restent en attente.
        const sent = middle.reduce(
            (total, event) => total + (event.kind === "data" ? event.bytes.length : 0),
            0
        );
        expect(sent).toBe(64 * 1024 - (`\r\n--${BOUNDARY}`.length - 1));
    });

    it("refuse un séparateur suivi d'autre chose qu'un retour à la ligne ou de « -- »", () => {
        expectMalformed(
            lines(`--${BOUNDARY}X`, ""),
            "Un séparateur n'est suivi ni d'un retour à la ligne ni de « -- »."
        );
    });

    it("refuse une partie sans en-têtes ou avec un en-tête mal formé", () => {
        expectMalformed(lines(`--${BOUNDARY}`, "", "contenu"), "Un en-tête de partie est mal formé.");
        expectMalformed(
            lines(`--${BOUNDARY}`, "Content-Disposition form-data", "", ""),
            "Un en-tête de partie est mal formé."
        );
    });

    it("refuse une partie sans Content-Disposition: form-data", () => {
        const message = "Une partie n'a pas d'en-tête Content-Disposition: form-data.";

        expectMalformed(lines(`--${BOUNDARY}`, "Content-Type: text/plain", "", ""), message);
        expectMalformed(
            lines(`--${BOUNDARY}`, 'Content-Disposition: attachment; name="a"', "", ""),
            message
        );
    });

    it("refuse une partie sans nom ou avec un nom vide", () => {
        expectMalformed(
            lines(`--${BOUNDARY}`, 'Content-Disposition: form-data; filename="a.png"', "", ""),
            "Une partie n'a pas de nom."
        );
        expectMalformed(
            lines(`--${BOUNDARY}`, 'Content-Disposition: form-data; name=""', "", ""),
            "Une partie n'a pas de nom."
        );
    });

    it("refuse un bloc d'en-têtes trop long, reçu d'un coup ou par morceaux", () => {
        const message = "Les en-têtes d'une partie sont trop longs.";
        const longHeader = `X-Remplissage: ${"a".repeat(MAX_PART_HEADERS_BYTES)}`;

        // La fin des en-têtes est présente, mais au-delà de la limite.
        expectMalformed(
            lines(`--${BOUNDARY}`, 'Content-Disposition: form-data; name="a"', longHeader, "", ""),
            message
        );

        // La fin n'est pas encore arrivée, et le bloc dépasse déjà la limite.
        const parser = createMultipartParser(BOUNDARY);
        parser.push(lines(`--${BOUNDARY}`, ""));
        expect(() => parser.push(Buffer.from(longHeader))).toThrow(new MalformedMultipartError(message));
    });

    it("attend la suite d'un bloc d'en-têtes encore court", () => {
        const parser = createMultipartParser(BOUNDARY);

        expect(parser.push(lines(`--${BOUNDARY}`, 'Content-Disposition: form-data; name="a"'))).toEqual([]);
        expect(parser.push(lines("", "", "x", `--${BOUNDARY}--`))).toEqual([
            { kind: "part", headers: { name: "a" } },
            { kind: "data", bytes: Buffer.from("x") },
            { kind: "end" },
        ]);
    });

    it("refuse un corps qui s'arrête avant le séparateur final", () => {
        const message = "Le corps s'arrête avant le séparateur final.";

        expectMalformed(FORM.subarray(0, FORM.length - 6), message);
        expectMalformed(Buffer.alloc(0), message);
        expectMalformed(Buffer.from("aucun séparateur"), message);
    });
});
