import { v, type Validator } from "@projet/framework";

const emailFormat = v.string({
    maxLength: 254,
    pattern: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
});

// La même forme canonique sert à l'inscription, à la connexion et à la commande des rôles.
export const emailInput: Validator<string> = {
    check(value, path) {
        const normalized = typeof value === "string" ? value.trim().toLowerCase() : value;
        return emailFormat.check(normalized, path);
    },
};
