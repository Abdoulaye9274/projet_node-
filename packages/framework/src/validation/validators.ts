/**
 * Bibliothèque de validation (§2.6 du sujet).
 *
 * Un validateur vérifie qu'une valeur reçue comme `unknown` (corps de requête, paramètres d'URL) correspond à un
 * type décidé à l'avance, et renvoie une valeur de ce type. `Infer<typeof schéma>` donne ce type : le contrôleur
 * le reçoit tel quel, sans conversion manuelle.
 *
 * Ce module ne connaît pas HTTP : la réponse 422 est construite dans `request.ts`.
 */

/**
 * Un problème trouvé dans la donnée : où (`body.steps[0].title`) et pourquoi.
 * Le message ne recopie jamais la valeur reçue, qui peut être un mot de passe ou une donnée personnelle.
 */
export type ValidationIssue = {
    readonly field: string;
    readonly message: string;
};

export type ValidationResult<T> =
    | { readonly ok: true; readonly value: T }
    | { readonly ok: false; readonly issues: readonly ValidationIssue[] };

export type Validator<T> = {
    /** Vérifie `value`. `path` nomme son emplacement dans les messages d'erreur ; `""` pour la racine. */
    readonly check: (value: unknown, path: string) => ValidationResult<T>;
    /** Posé par `optional` : dans un objet, la clé peut manquer, et elle manque alors aussi dans le résultat. */
    readonly optional?: true;
};

/** Le type produit par un validateur : `Infer<typeof schéma>`. */
export type Infer<V> = V extends Validator<infer T> ? T : never;

/** Vérifie une valeur avec un validateur. */
export function validate<T>(validator: Validator<T>, value: unknown): ValidationResult<T> {
    return validator.check(value, "");
}

// --- Chaînes, nombres, booléens, listes de valeurs ---

export type StringOptions = {
    /** Nombre minimal de caractères. */
    readonly minLength?: number;
    /** Nombre maximal de caractères. */
    readonly maxLength?: number;
    /** Expression que la chaîne doit respecter : penser à `^` et `$` pour viser la chaîne entière. */
    readonly pattern?: RegExp;
};

export function string(options: StringOptions = {}): Validator<string> {
    assertLengthOptions("v.string", options);
    const { minLength, maxLength, pattern } = options;

    // Avec `g` ou `y`, test() repart de la position laissée par l'appel précédent (lastIndex) :
    // la même chaîne serait tantôt acceptée, tantôt refusée.
    if (pattern !== undefined && (pattern.global || pattern.sticky)) {
        throw new Error("v.string : pattern ne doit avoir ni le drapeau g ni le drapeau y.");
    }

    return required((value, path) => {
        if (typeof value !== "string") {
            return invalid(path, "doit être une chaîne de caractères");
        }

        // On compte les caractères comme PostgreSQL le fait pour varchar(n) : un emoji compte pour 1,
        // alors que `value.length` compte des unités UTF-16 et lui donne 2.
        const length = [...value].length;

        if (minLength !== undefined && length < minLength) {
            return invalid(path, `doit contenir au moins ${plural(minLength, "caractère")}`);
        }
        if (maxLength !== undefined && length > maxLength) {
            return invalid(path, `doit contenir au plus ${plural(maxLength, "caractère")}`);
        }
        // La longueur est vérifiée d'abord : l'expression ne s'exécute jamais sur une chaîne trop longue.
        if (pattern !== undefined && !pattern.test(value)) {
            return invalid(path, "n'a pas le format attendu");
        }

        return valid(value);
    });
}

export type NumberOptions = {
    /** Valeur minimale, incluse. */
    readonly min?: number;
    /** Valeur maximale, incluse. */
    readonly max?: number;
    /** `"positive"` : strictement supérieur à 0 ; `"negative"` : strictement inférieur à 0. Pour « 0 ou plus », `min: 0`. */
    readonly sign?: "positive" | "negative";
    /** Accepte aussi le nombre écrit en texte, comme dans l'URL (`?limit=20`). Le résultat reste un nombre. */
    readonly fromString?: boolean;
};

/** Un entier, sans perte de précision (`Number.isSafeInteger`). */
export function integer(options: NumberOptions = {}): Validator<number> {
    return numberValidator("v.integer", "un entier", /^-?\d+$/, Number.isSafeInteger, options);
}

/** Un nombre décimal fini. */
export function number(options: NumberOptions = {}): Validator<number> {
    return numberValidator("v.number", "un nombre", /^-?\d+(\.\d+)?$/, Number.isFinite, options);
}

function numberValidator(
    builder: string,
    description: string,
    textFormat: RegExp,
    isAccepted: (value: number) => boolean,
    options: NumberOptions,
): Validator<number> {
    const { min, max, sign, fromString = false } = options;

    for (const [name, limit] of [["min", min], ["max", max]] as const) {
        if (limit !== undefined && !Number.isFinite(limit)) {
            throw new Error(`${builder} : ${name} doit être un nombre fini.`);
        }
    }
    if (min !== undefined && max !== undefined && min > max) {
        throw new Error(`${builder} : min ne peut pas dépasser max.`);
    }

    return required((value, path) => {
        // Le texte n'est converti que s'il a exactement la forme d'un nombre : " 12", "1e3" ou "0x10" restent refusés.
        const candidate = fromString && typeof value === "string" && textFormat.test(value) ? Number(value) : value;

        if (typeof candidate !== "number" || !isAccepted(candidate)) {
            return invalid(path, `doit être ${description}`);
        }
        if (sign === "positive" && candidate <= 0) {
            return invalid(path, "doit être strictement positif");
        }
        if (sign === "negative" && candidate >= 0) {
            return invalid(path, "doit être strictement négatif");
        }
        if (min !== undefined && candidate < min) {
            return invalid(path, `doit être supérieur ou égal à ${min}`);
        }
        if (max !== undefined && candidate > max) {
            return invalid(path, `doit être inférieur ou égal à ${max}`);
        }

        return valid(candidate);
    });
}

export type BooleanOptions = {
    /** Accepte aussi `"true"` et `"false"`, comme dans l'URL (`?published=true`). */
    readonly fromString?: boolean;
};

export function boolean(options: BooleanOptions = {}): Validator<boolean> {
    const { fromString = false } = options;

    return required((value, path) => {
        if (typeof value === "boolean") {
            return valid(value);
        }
        if (fromString && (value === "true" || value === "false")) {
            return valid(value === "true");
        }

        return invalid(path, "doit être un booléen");
    });
}

type Literal = string | number | boolean;

/** Une valeur parmi une liste : `oneOf(["public", "private"])` produit le type `"public" | "private"`. */
export function oneOf<const T extends readonly Literal[]>(values: T): Validator<T[number]> {
    if (values.length === 0) {
        throw new Error("v.oneOf : la liste des valeurs autorisées est vide.");
    }

    // Copie : modifier le tableau d'origine après coup ne change pas ce que le validateur accepte.
    const allowed = [...values];
    const message = `doit valoir l'une de ces valeurs : ${allowed.map((value) => JSON.stringify(value)).join(", ")}`;

    return required((value, path) => {
        const match = allowed.find((candidate) => candidate === value);
        return match === undefined ? invalid(path, message) : valid(match);
    });
}

// --- Tableaux et objets ---

export type ArrayOptions = {
    /** Nombre minimal d'éléments. */
    readonly minLength?: number;
    /** Nombre maximal d'éléments. */
    readonly maxLength?: number;
};

/** Un tableau dont chaque élément respecte `item`. Les erreurs nomment l'élément fautif : `tags[2]`. */
export function array<T>(item: Validator<T>, options: ArrayOptions = {}): Validator<T[]> {
    assertLengthOptions("v.array", options);
    const { minLength, maxLength } = options;

    return required((value, path) => {
        if (!Array.isArray(value)) {
            return invalid(path, "doit être un tableau");
        }

        // Array.isArray donne un `any[]` : on revient à `unknown` pour que chaque élément soit vérifié.
        const elements: readonly unknown[] = value;

        if (minLength !== undefined && elements.length < minLength) {
            return invalid(path, `doit contenir au moins ${plural(minLength, "élément")}`);
        }
        if (maxLength !== undefined && elements.length > maxLength) {
            return invalid(path, `doit contenir au plus ${plural(maxLength, "élément")}`);
        }

        const items: T[] = [];
        const issues: ValidationIssue[] = [];

        elements.forEach((element, index) => {
            const result = item.check(element, `${path}[${index}]`);

            if (result.ok) {
                items.push(result.value);
            } else {
                issues.push(...result.issues);
            }
        });

        return issues.length > 0 ? { ok: false, issues } : valid(items);
    });
}

/** Les champs d'un objet tels qu'on les déclare : nom → validateur. */
export type Shape = Readonly<Record<string, Validator<unknown>>>;

type OptionalKeys<S extends Shape> = {
    [K in keyof S]: S[K] extends { readonly optional: true } ? K : never;
}[keyof S];

/** Réunit une intersection en un seul objet, pour des types lisibles dans l'éditeur. */
type Flatten<T> = { [K in keyof T]: T[K] };

/** Le type produit par `object(shape)` : les champs `optional` deviennent des clés facultatives (`?`). */
export type ObjectOutput<S extends Shape> = Flatten<
    { [K in Exclude<keyof S, OptionalKeys<S>>]: Infer<S[K]> } & {
        [K in OptionalKeys<S>]?: Exclude<Infer<S[K]>, undefined>;
    }
>;

/**
 * Un objet aux champs déclarés. Tous les champs sont vérifiés, et toutes leurs erreurs remontées ensemble.
 * Le résultat est un nouvel objet qui ne contient que les clés déclarées : un champ en plus envoyé par le
 * client (un rôle, un identifiant d'auteur…) n'atteint jamais le contrôleur.
 */
export function object<S extends Shape>(shape: S): Validator<ObjectOutput<S>> {
    const fields = Object.entries(shape);

    return required((value, path) => {
        if (!isPlainObject(value)) {
            return invalid(path, "doit être un objet");
        }

        const output: Record<string, unknown> = {};
        const issues: ValidationIssue[] = [];

        for (const [key, field] of fields) {
            // Object.hasOwn : une clé héritée (toString, constructor…) ne compte pas comme une clé envoyée.
            const fieldValue = Object.hasOwn(value, key) ? value[key] : undefined;

            if (fieldValue === undefined && field.optional === true) {
                continue;
            }

            const result = field.check(fieldValue, path === "" ? key : `${path}.${key}`);

            if (result.ok) {
                output[key] = result.value;
            } else {
                issues.push(...result.issues);
            }
        }

        // Seule conversion forcée du module : TypeScript ne sait pas relier les clés recopiées une à une
        // dans `output` au type calculé à partir de `shape`, alors que chaque champ vient d'y être vérifié.
        return issues.length > 0 ? { ok: false, issues } : valid(output as ObjectOutput<S>);
    });
}

// --- Champs facultatifs, valeurs par défaut, null ---

/**
 * Le champ peut manquer. Dans un objet, la clé manque alors aussi dans le résultat (elle n'y vaut pas `undefined`).
 * Pour un champ facultatif qui peut aussi valoir null : `optional(nullable(...))`.
 */
export function optional<T>(inner: Validator<T>): Validator<T | undefined> & { readonly optional: true } {
    return {
        optional: true,
        check: (value, path) => (value === undefined ? valid(undefined) : inner.check(value, path)),
    };
}

/** Le champ peut manquer, et prend alors `defaultValue`. Le résultat contient donc toujours la clé. */
export function withDefault<T>(inner: Validator<T>, defaultValue: NoInfer<T>): Validator<T> {
    // Une valeur par défaut invalide est une erreur de programmation : on la signale dès la déclaration.
    if (!inner.check(defaultValue, "").ok) {
        throw new Error("v.withDefault : la valeur par défaut ne respecte pas son propre validateur.");
    }

    // La valeur par défaut repasse par le validateur à chaque appel : un tableau ou un objet par défaut est
    // recopié, et un contrôleur qui le modifie ne change pas celui des requêtes suivantes.
    return {
        check: (value, path) => inner.check(value === undefined ? defaultValue : value, path),
    };
}

/** Accepte aussi `null`, par exemple pour effacer une valeur. Un champ absent reste refusé. */
export function nullable<T>(inner: Validator<T>): Validator<T | null> {
    return {
        check: (value, path) => (value === null ? valid(null) : inner.check(value, path)),
    };
}

// --- Outils internes ---

function valid<T>(value: T): ValidationResult<T> {
    return { ok: true, value };
}

function invalid(path: string, message: string): ValidationResult<never> {
    return { ok: false, issues: [{ field: path, message }] };
}

/** Tous les validateurs de base refusent une valeur absente : seuls `optional` et `withDefault` l'acceptent. */
function required<T>(check: (value: unknown, path: string) => ValidationResult<T>): Validator<T> {
    return {
        check: (value, path) => (value === undefined ? invalid(path, "est obligatoire") : check(value, path)),
    };
}

/** Un objet issu de JSON.parse : ni tableau, ni Buffer, ni instance d'une classe. */
function isPlainObject(value: unknown): value is Record<string, unknown> {
    if (typeof value !== "object" || value === null) {
        return false;
    }

    const prototype: unknown = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
}

function assertLengthOptions(
    builder: string,
    { minLength, maxLength }: { readonly minLength?: number; readonly maxLength?: number },
): void {
    for (const [name, limit] of [["minLength", minLength], ["maxLength", maxLength]] as const) {
        if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 0)) {
            throw new Error(`${builder} : ${name} doit être un entier positif ou nul.`);
        }
    }
    if (minLength !== undefined && maxLength !== undefined && minLength > maxLength) {
        throw new Error(`${builder} : minLength ne peut pas dépasser maxLength.`);
    }
}

/** « 1 caractère », « 3 caractères » (0 et 1 restent au singulier en français). */
function plural(count: number, word: string): string {
    return `${count} ${word}${count > 1 ? "s" : ""}`;
}
