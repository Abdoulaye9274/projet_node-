import {
    eq,
    eqColumn,
    fetchAll,
    fetchFirst,
    fetchTotal,
    from,
    gt,
    gte,
    HttpError,
    insertInto,
    isNull,
    lt,
    lte,
    or,
    routeRegistry,
    run,
    update,
    v,
    validated,
    validationErrorResponse,
    type Controller,
    type Database,
    type FileService,
    type TokenClaims,
    type Validator,
} from "@projet/framework";
import { journeys } from "../database/journeys.ts";
import { steps } from "../database/steps.ts";

const idInput = v.integer({ min: 1, max: 2147483647, fromString: true });

const maxPageSize = 100;
const positiveIntegerInput = v.integer({ min: 1, fromString: true });
const pageSizeInput: Validator<number> = {
    check(value, path) {
        const result = positiveIntegerInput.check(value, path);

        return result.ok
            ? { ok: true, value: Math.min(result.value, maxPageSize) }
            : result;
    },
};

const paginationInput = v.object({
    page: v.withDefault(v.integer({
        min: 1,
        max: Math.floor(Number.MAX_SAFE_INTEGER / maxPageSize),
        fromString: true,
    }), 1),
    limit: v.withDefault(pageSizeInput, 20),
});

const dateInput: Validator<Date> = {
    check(value, path) {
        if (typeof value === "string" && /^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value)) {
            const date = new Date(`${value}T00:00:00.000Z`);

            // Le retour au format d'origine refuse aussi les dates comme le 30 février.
            if (Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value) {
                return { ok: true, value: date };
            }
        }

        return {
            ok: false,
            issues: [{ field: path, message: "doit être une date valide au format AAAA-MM-JJ" }],
        };
    },
};

const createStepInput = v.object({
    title: v.string({ minLength: 1, maxLength: 120, pattern: /\S/ }),
    description: v.optional(v.string({ maxLength: 10000 })),
    date: dateInput,
    position: v.optional(idInput),
});

function getUserId(auth: TokenClaims | undefined): number {
    if (auth === undefined) {
        throw new HttpError(401, "UNAUTHORIZED", "Authentification requise.");
    }

    const userId = v.validate(idInput, auth.userId);

    if (!userId.ok) {
        throw new HttpError(401, "UNAUTHORIZED", "Authentification invalide.");
    }

    return userId.value;
}

function journeyReadAccess(auth: TokenClaims | undefined) {
    const publicJourney = eq(journeys.columns.visibility, "public");

    return auth === undefined
        ? publicJourney
        : or(publicJourney, eq(journeys.columns.author_id, getUserId(auth)));
}

export function createListStepsController(database: Database): Controller {
    return validated(
        {
            params: v.object({ journeyId: idInput }),
            query: paginationInput,
        },
        async ({ auth }, { params, query }) => {
            const readAccess = journeyReadAccess(auth);
            const journey = await fetchFirst(
                database,
                from(journeys)
                    .select({ id: journeys.columns.id })
                    .where(eq(journeys.columns.id, params.journeyId))
                    .where(isNull(journeys.columns.deleted_at))
                    .where(readAccess),
            );

            if (journey === undefined) {
                throw new HttpError(404, "NOT_FOUND", "Carnet introuvable.");
            }

            const journeySteps = from(steps)
                .innerJoin(journeys, eqColumn(steps.columns.journey_id, journeys.columns.id))
                .select({
                    id: steps.columns.id,
                    journeyId: steps.columns.journey_id,
                    title: steps.columns.title,
                    description: steps.columns.description,
                    position: steps.columns.position,
                    date: steps.columns.date,
                })
                .where(eq(journeys.columns.id, journey.id))
                .where(isNull(journeys.columns.deleted_at))
                .where(readAccess);
            const total = await fetchTotal(database, journeySteps);
            const pageSteps = await fetchAll(
                database,
                journeySteps
                    .orderBy(steps.columns.position, "asc")
                    .orderBy(steps.columns.id, "asc")
                    .limit(query.limit)
                    .offset((query.page - 1) * query.limit),
            );

            return {
                body: {
                    steps: pageSteps.map((step) => ({
                        ...step,
                        photoUrl: routeRegistry.urlFor("steps.photo", {
                            journeyId: step.journeyId,
                            stepId: step.id,
                        }),
                    })),
                    pagination: {
                        page: query.page,
                        limit: query.limit,
                        total,
                        totalPages: Math.ceil(total / query.limit),
                    },
                },
            };
        },
    );
}

export function createStoreStepController(
    database: Database,
    files: FileService,
    photoDirectory: string,
): Controller {
    return files.upload(
        {
            photo: {
                directory: photoDirectory,
                maxSize: "5M",
                types: ["image/jpeg", "image/png"],
            },
        },
        validated(
            {
                params: v.object({ journeyId: idInput }),
                body: createStepInput,
            },
            async ({ auth, files: uploadedFiles }, { params, body }) => {
                const authorId = getUserId(auth);
                const photo = uploadedFiles?.photo;

                if (photo === undefined) {
                    return validationErrorResponse([
                        { field: "files.photo", message: "est obligatoire" },
                    ]);
                }

                return database.transaction(async (transaction) => {
                    // Cet UPDATE verrouille le carnet jusqu'à la fin de la transaction :
                    // deux ajouts simultanés ne peuvent pas choisir la même position.
                    const [journey] = await fetchAll(
                        transaction,
                        update(journeys, { updated_at: new Date() })
                            .where(eq(journeys.columns.id, params.journeyId))
                            .where(eq(journeys.columns.author_id, authorId))
                            .where(isNull(journeys.columns.deleted_at))
                            .returning({ id: journeys.columns.id }),
                    );

                    if (journey === undefined) {
                        throw new HttpError(404, "NOT_FOUND", "Carnet introuvable.");
                    }

                    const journeySteps = from(steps)
                        .where(eq(steps.columns.journey_id, journey.id));
                    const total = await fetchTotal(transaction, journeySteps);
                    const position = body.position ?? total + 1;

                    if (position > total + 1) {
                        throw new HttpError(
                            422,
                            "VALIDATION_FAILED",
                            "Les données envoyées sont invalides.",
                            [{ field: "body.position", message: `doit être comprise entre 1 et ${total + 1}` }],
                        );
                    }

                    const followingSteps = await fetchAll(
                        transaction,
                        journeySteps
                            .select({ id: steps.columns.id, position: steps.columns.position })
                            .where(gte(steps.columns.position, position))
                            .orderBy(steps.columns.position, "desc"),
                    );

                    for (const step of followingSteps) {
                        await run(
                            transaction,
                            update(steps, { position: step.position + 1 })
                                .where(eq(steps.columns.id, step.id))
                                .where(eq(steps.columns.journey_id, journey.id)),
                        );
                    }

                    const [step] = await fetchAll(
                        transaction,
                        insertInto(steps, {
                            journey_id: journey.id,
                            title: body.title.trim(),
                            description: body.description?.trim() || null,
                            photo_path: photo.name,
                            position,
                            date: body.date,
                        }).returning({
                            id: steps.columns.id,
                            journeyId: steps.columns.journey_id,
                            title: steps.columns.title,
                            description: steps.columns.description,
                            position: steps.columns.position,
                            date: steps.columns.date,
                        }),
                    );

                    if (step === undefined) {
                        throw new HttpError(500, "INTERNAL_SERVER_ERROR", "Impossible de créer l'étape.");
                    }

                    return {
                        status: 201,
                        body: {
                            step: {
                                ...step,
                                photoUrl: routeRegistry.urlFor("steps.photo", {
                                    journeyId: step.journeyId,
                                    stepId: step.id,
                                }),
                            },
                        },
                    };
                });
            },
        ),
    );
}

export function createMoveStepController(database: Database): Controller {
    return validated(
        {
            params: v.object({ journeyId: idInput, stepId: idInput }),
            body: v.object({
                position: v.integer({ min: 1, max: 2147483647 }),
            }),
        },
        async ({ auth }, { params, body }) => {
            const authorId = getUserId(auth);

            return database.transaction(async (transaction) => {
                // Même verrou que lors d'un ajout : les modifications de l'ordre
                // d'un carnet s'exécutent l'une après l'autre.
                const [journey] = await fetchAll(
                    transaction,
                    update(journeys, { updated_at: new Date() })
                        .where(eq(journeys.columns.id, params.journeyId))
                        .where(eq(journeys.columns.author_id, authorId))
                        .where(isNull(journeys.columns.deleted_at))
                        .returning({ id: journeys.columns.id }),
                );

                if (journey === undefined) {
                    throw new HttpError(404, "NOT_FOUND", "Carnet introuvable.");
                }

                const journeySteps = from(steps)
                    .where(eq(steps.columns.journey_id, journey.id));
                const step = await fetchFirst(
                    transaction,
                    journeySteps
                        .select({
                            id: steps.columns.id,
                            journeyId: steps.columns.journey_id,
                            title: steps.columns.title,
                            description: steps.columns.description,
                            position: steps.columns.position,
                            date: steps.columns.date,
                        })
                        .where(eq(steps.columns.id, params.stepId)),
                );

                if (step === undefined) {
                    throw new HttpError(404, "NOT_FOUND", "Étape introuvable.");
                }

                const total = await fetchTotal(transaction, journeySteps);

                if (body.position > total) {
                    throw new HttpError(
                        422,
                        "VALIDATION_FAILED",
                        "Les données envoyées sont invalides.",
                        [{ field: "body.position", message: `doit être comprise entre 1 et ${total}` }],
                    );
                }

                if (body.position !== step.position) {
                    const towardStart = body.position < step.position;
                    const affectedSteps = await fetchAll(
                        transaction,
                        journeySteps
                            .select({ id: steps.columns.id, position: steps.columns.position })
                            .where(towardStart
                                ? gte(steps.columns.position, body.position)
                                : gt(steps.columns.position, step.position))
                            .where(towardStart
                                ? lt(steps.columns.position, step.position)
                                : lte(steps.columns.position, body.position))
                            .orderBy(steps.columns.position, towardStart ? "desc" : "asc"),
                    );

                    // La contrainte unique différée autorise les positions temporaires
                    // pendant le décalage et vérifie leur unicité au COMMIT.
                    for (const affected of affectedSteps) {
                        await run(
                            transaction,
                            update(steps, {
                                position: affected.position + (towardStart ? 1 : -1),
                            })
                                .where(eq(steps.columns.id, affected.id))
                                .where(eq(steps.columns.journey_id, journey.id)),
                        );
                    }

                    const changed = await run(
                        transaction,
                        update(steps, { position: body.position })
                            .where(eq(steps.columns.id, step.id))
                            .where(eq(steps.columns.journey_id, journey.id)),
                    );

                    if (changed === 0) {
                        throw new HttpError(404, "NOT_FOUND", "Étape introuvable.");
                    }
                }

                return {
                    body: {
                        step: {
                            ...step,
                            position: body.position,
                            photoUrl: routeRegistry.urlFor("steps.photo", {
                                journeyId: step.journeyId,
                                stepId: step.id,
                            }),
                        },
                    },
                };
            });
        },
    );
}

export function createStepPhotoController(
    database: Database,
    files: FileService,
    photoDirectory: string,
): Controller {
    const serve = files.serve({ directory: photoDirectory, parameter: "photo" });

    return validated(
        { params: v.object({ journeyId: idInput, stepId: idInput }) },
        async (context, { params }) => {
            const step = await fetchFirst(
                database,
                from(steps)
                    .innerJoin(journeys, eqColumn(steps.columns.journey_id, journeys.columns.id))
                    .select({ photoPath: steps.columns.photo_path })
                    .where(eq(steps.columns.id, params.stepId))
                    .where(eq(journeys.columns.id, params.journeyId))
                    .where(isNull(journeys.columns.deleted_at))
                    .where(journeyReadAccess(context.auth)),
            );

            if (step === undefined) {
                throw new HttpError(404, "NOT_FOUND", "Photo introuvable.");
            }

            return serve({
                ...context,
                params: { ...context.params, photo: step.photoPath },
            });
        },
    );
}
