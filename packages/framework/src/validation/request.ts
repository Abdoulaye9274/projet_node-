import type { Controller, HttpResponse, RequestContext } from "../router.ts";
import { object, type ObjectOutput, type ValidationIssue, type Validator } from "./validators.ts";

/** Les parties de la requête qu'un contrôleur peut faire valider. Une partie non déclarée n'est pas vérifiée. */
export type RequestShape = {
    readonly params?: Validator<unknown>;
    readonly query?: Validator<unknown>;
    readonly body?: Validator<unknown>;
};

/** Un contrôleur qui reçoit, en plus du contexte, les parties de la requête déjà validées et typées. */
export type ValidatedController<S extends RequestShape> = (
    context: RequestContext,
    input: ObjectOutput<S>,
) => HttpResponse | Promise<HttpResponse>;

/**
 * Construit un contrôleur qui valide la requête avant d'appeler `handler`.
 * Requête invalide : réponse 422 avec toutes les erreurs, champ par champ, et `handler` n'est pas appelé.
 * Requête valide : `handler` reçoit les valeurs nettoyées (seules les clés déclarées) et typées.
 *
 * ```ts
 * validated({ body: v.object({ title: v.string({ maxLength: 120 }) }) }, (context, { body }) => ...)
 * ```
 */
export function validated<S extends RequestShape>(shape: S, handler: ValidatedController<S>): Controller {
    // Les trois parties sont vérifiées comme les champs d'un seul objet : les erreurs sont
    // préfixées par la partie concernée (« body.title », « query.limit », « params.id »).
    const schema = object(shape);

    return (context) => {
        const result = schema.check({ params: context.params, query: context.query, body: context.body }, "");
        return result.ok ? handler(context, result.value) : validationErrorResponse(result.issues);
    };
}

/**
 * La réponse 422. Le contrôleur peut aussi la renvoyer lui-même pour une règle que le schéma
 * ne sait pas exprimer (une position qui dépasse le nombre d'étapes du carnet, par exemple).
 */
export function validationErrorResponse(issues: readonly ValidationIssue[]): HttpResponse {
    return {
        status: 422,
        body: {
            error: {
                code: "VALIDATION_FAILED",
                message: "Les données envoyées sont invalides.",
                details: issues,
            },
        },
    };
}
