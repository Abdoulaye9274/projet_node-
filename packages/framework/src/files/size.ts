/**
 * Tailles écrites avec une unité : `"500K"`, `"2M"`, `"2Mo"`, `"1 G"`.
 *
 * K, M et G valent 1024, 1024² et 1024³ octets, comme les tailles affichées par la plupart des
 * systèmes. Le « o » final (Ko, Mo, Go) est facultatif, et la casse est ignorée. Sans unité, la
 * taille est en octets : `2048` ou `"2048"`.
 */

type SizeUnit = "o" | "K" | "Ko" | "M" | "Mo" | "G" | "Go";
type SizeUnitSpelling = SizeUnit | Lowercase<SizeUnit>;

/**
 * Une taille : un nombre d'octets, ou un texte avec unité. Le type refuse dès la compilation
 * une unité inconnue comme `"2Mb"`.
 */
export type Size = number | `${number}` | `${number}${SizeUnitSpelling}` | `${number} ${SizeUnitSpelling}`;

const MULTIPLIERS = new Map([
    ["k", 1024],
    ["m", 1024 ** 2],
    ["g", 1024 ** 3],
]);

/** La taille en octets, arrondie à l'octet inférieur (`"1.5K"` donne 1536), ou `undefined` si elle est mal écrite. */
export function parseSize(size: Size): number | undefined {
    if (typeof size === "number") {
        return Number.isSafeInteger(size) ? size : undefined;
    }

    // « 2 Mo » devient « 2 m » : le « o » des octets ne change pas la valeur.
    const text = size.trim().toLowerCase().replace(/o$/, "");
    const multiplier = MULTIPLIERS.get(text.slice(-1));
    const amount = (multiplier === undefined ? text : text.slice(0, -1)).trim();

    // Seule l'écriture simple d'un nombre est acceptée : ni « 1e3 », ni « 0x10 », ni nombre négatif.
    if (!/^\d+(\.\d+)?$/.test(amount)) {
        return undefined;
    }

    const bytes = Math.floor(Number(amount) * (multiplier ?? 1));
    return Number.isSafeInteger(bytes) ? bytes : undefined;
}

/** Une taille lisible pour un message : « 2 Mo », « 1536 Ko », « 1 octet », « 100 octets ». */
export function formatSize(bytes: number): string {
    const units = [
        ["Go", 1024 ** 3],
        ["Mo", 1024 ** 2],
        ["Ko", 1024],
    ] as const;

    for (const [unit, multiplier] of units) {
        if (bytes >= multiplier && bytes % multiplier === 0) {
            return `${bytes / multiplier} ${unit}`;
        }
    }

    return bytes === 1 ? "1 octet" : `${bytes} octets`;
}
