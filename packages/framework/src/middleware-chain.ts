import type {
    Controller,
    HttpResponse,
    Middleware,
    RequestContext,
} from "./router.ts";

export async function runMiddlewareChain(
    context: RequestContext,
    middlewares: Middleware[],
    controller: Controller
): Promise<HttpResponse> {
    // Chaque middleware reçoit son propre next(), qui refuse un second appel : la chaîne
    // ne peut donc avancer que d'un cran à la fois, dans l'ordre.
    async function dispatch(index: number): Promise<HttpResponse> {
        const middleware = middlewares[index];

        if (middleware === undefined) {
            // Après le dernier middleware, dispatch() atteint le contrôleur.
            return controller(context);
        }

        let nextCalled = false;
        let nextResponse: Promise<HttpResponse> | undefined;
        let nextSettled = false;
        const next = (): Promise<HttpResponse> => {
            if (nextCalled) {
                throw new Error("next() ne peut être appelée qu'une seule fois");
            }

            nextCalled = true;
            // Le promise est créé et mémorisé afin qu'un middleware puisse
            // observer ou attendre la réponse produite plus loin dans la chaîne.
            nextResponse = dispatch(index + 1);
            void nextResponse.then(
                () => {
                    nextSettled = true;
                },
                () => {
                    nextSettled = true;
                }
            );
            return nextResponse;
        };

        try {
            const response = await middleware(context, next);

            if (nextResponse !== undefined && !nextSettled) {
                await nextResponse;
            }

            return response;
        } catch (error) {
            if (nextResponse !== undefined && !nextSettled) {
                await nextResponse.catch(() => undefined);
            }

            throw error;
        }
    }

    return dispatch(0);
}
