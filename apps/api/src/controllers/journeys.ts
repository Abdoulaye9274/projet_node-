import {
    and,
    countDistinct,
    eq,
    eqColumn,
    fetchAll,
    fetchFirst,
    fetchTotal,
    from,
    fullTextSearch,
    HttpError,
    insertInto,
    inList,
    isNull,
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
    type QueryExecutor,
    type Row,
    type TokenClaims,
    type Validator,
} from "@projet/framework";
import { comments } from "../database/comments.ts";
import { journeyTags } from "../database/journey-tags.ts";
import { journeys } from "../database/journeys.ts";
import { steps } from "../database/steps.ts";
import { users } from "../database/users.ts";
import { escapeHtml } from "../utils/escape-html.ts";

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

const listJourneyInput = v.object({
    authorId: v.optional(idInput),
    visibility: v.optional(v.oneOf(["public", "private"])),
    q: v.optional(v.string({ maxLength: 200 })),
    sort: v.withDefault(v.oneOf(["createdAt", "stepCount", "commentCount"]), "createdAt"),
    direction: v.withDefault(v.oneOf(["asc", "desc"]), "desc"),
    limit: v.withDefault(pageSizeInput, 20),
    offset: v.optional(v.integer({ min: 0, fromString: true })),
    page: v.optional(v.integer({
        min: 1,
        max: Math.floor(Number.MAX_SAFE_INTEGER / maxPageSize),
        fromString: true,
    })),
});

const offsetInput = v.integer({ min: 0, fromString: true });
const showJourneyInput = v.object({
    stepsLimit: v.withDefault(pageSizeInput, 20),
    stepsOffset: v.withDefault(offsetInput, 0),
    commentsLimit: v.withDefault(pageSizeInput, 20),
    commentsOffset: v.withDefault(offsetInput, 0),
});

const createJourneyInput = v.object({
    title: v.string({ minLength: 1, maxLength: 120, pattern: /\S/ }),
    summary: v.optional(v.string({ maxLength: 2000 })),
    visibility: v.withDefault(v.oneOf(["public", "private"]), "private"),
});

const updateJourneyInput = v.object({
    title: v.optional(v.string({ minLength: 1, maxLength: 120, pattern: /\S/ })),
    summary: v.optional(v.nullable(v.string({ maxLength: 2000 }))),
    visibility: v.optional(v.oneOf(["public", "private"])),
});

const journeyColumns = {
    id: journeys.columns.id,
    title: journeys.columns.title,
    summary: journeys.columns.summary,
    visibility: journeys.columns.visibility,
    coverPath: journeys.columns.cover_path,
    createdAt: journeys.columns.created_at,
    updatedAt: journeys.columns.updated_at,
    authorId: users.columns.id,
    authorName: users.columns.display_name,
    authorAvatarPath: users.columns.avatar_path,
};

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

function findReadableJourney(
    database: QueryExecutor,
    journeyId: number,
    auth: TokenClaims | undefined,
) {
    return fetchFirst(
        database,
        from(journeys)
            .innerJoin(users, eqColumn(journeys.columns.author_id, users.columns.id))
            .select(journeyColumns)
            .where(eq(journeys.columns.id, journeyId))
            .where(isNull(journeys.columns.deleted_at))
            .where(journeyReadAccess(auth)),
    );
}

function journeyResponse(journey: Row<typeof journeyColumns>) {
    return {
        body: {
            journey: {
                id: journey.id,
                title: journey.title,
                summary: journey.summary,
                visibility: journey.visibility,
                createdAt: journey.createdAt,
                updatedAt: journey.updatedAt,
                coverUrl: journey.coverPath === null
                    ? null
                    : routeRegistry.urlFor("journeys.cover", { journeyId: journey.id }),
                author: {
                    id: journey.authorId,
                    displayName: journey.authorName,
                    avatarUrl: journey.authorAvatarPath === null
                        ? null
                        : routeRegistry.urlFor("avatars.show", { path: journey.authorAvatarPath }),
                },
            },
        },
    };
}

export function createListJourneysController(
    database: Database,
    version: "v1" | "v2" = "v1",
): Controller {
    return validated(
        { query: listJourneyInput },
        async ({ auth }, { query }) => {
            if (query.page !== undefined && query.offset !== undefined) {
                return validationErrorResponse([
                    { field: "query", message: "doit utiliser page ou offset, pas les deux ensemble" },
                ]);
            }

            let matchingJourneys = from(journeys)
                .where(isNull(journeys.columns.deleted_at))
                .where(journeyReadAccess(auth));

            if (query.authorId !== undefined) {
                matchingJourneys = matchingJourneys.where(eq(journeys.columns.author_id, query.authorId));
            }

            if (query.visibility !== undefined) {
                matchingJourneys = matchingJourneys.where(eq(journeys.columns.visibility, query.visibility));
            }

            const search = query.q?.trim();

            if (search !== undefined && search !== "") {
                matchingJourneys = matchingJourneys.where(
                    fullTextSearch([journeys.columns.title, journeys.columns.summary], search),
                );
            }

            const stepCount = countDistinct(steps.columns.id);
            const commentCount = countDistinct(comments.columns.id);
            const sortColumns = {
                createdAt: journeys.columns.created_at,
                stepCount,
                commentCount,
            };
            let listedJourneys = matchingJourneys
                .leftJoin(steps, eqColumn(steps.columns.journey_id, journeys.columns.id))
                .groupBy(journeys.columns.id);

            if (query.sort === "commentCount") {
                listedJourneys = listedJourneys.leftJoin(
                    comments,
                    and(
                        eqColumn(comments.columns.journey_id, journeys.columns.id),
                        isNull(comments.columns.deleted_at),
                    ),
                );
            }

            const offset = query.offset ?? ((query.page ?? 1) - 1) * query.limit;
            const total = await fetchTotal(
                database,
                matchingJourneys.select({ id: journeys.columns.id }),
            );
            const pageQuery = listedJourneys
                .orderBy(sortColumns[query.sort], query.direction)
                .orderBy(journeys.columns.id, query.direction)
                .limit(query.limit)
                .offset(offset);
            const listColumns = {
                id: journeys.columns.id,
                title: journeys.columns.title,
                summary: journeys.columns.summary,
                createdAt: journeys.columns.created_at,
                stepCount,
            };
            const pagination = {
                limit: query.limit,
                offset,
                total,
                totalPages: Math.ceil(total / query.limit),
            };

            if (version === "v1") {
                const pageJourneys = await fetchAll(database, pageQuery.select(listColumns));

                return { body: { journeys: pageJourneys, pagination } };
            }

            const pageJourneys = await fetchAll(
                database,
                pageQuery
                    .innerJoin(users, eqColumn(journeys.columns.author_id, users.columns.id))
                    .select({
                        ...listColumns,
                        updatedAt: journeys.columns.updated_at,
                        coverPath: journeys.columns.cover_path,
                        authorId: users.columns.id,
                        authorName: users.columns.display_name,
                        authorAvatarPath: users.columns.avatar_path,
                    })
                    .groupBy(users.columns.id),
            );
            // Une seule lecture pour les tags de la page, sans requête par carnet.
            const tags = pageJourneys.length === 0 ? [] : await fetchAll(
                database,
                from(journeyTags)
                    .innerJoin(journeys, eqColumn(journeyTags.columns.journey_id, journeys.columns.id))
                    .select({ journeyId: journeyTags.columns.journey_id, tag: journeyTags.columns.tag })
                    .where(inList(journeyTags.columns.journey_id, pageJourneys.map((journey) => journey.id)))
                    .where(isNull(journeys.columns.deleted_at))
                    .where(journeyReadAccess(auth))
                    .orderBy(journeyTags.columns.journey_id, "asc")
                    .orderBy(journeyTags.columns.tag, "asc"),
            );
            const tagsByJourney = new Map<number, string[]>();

            for (const { journeyId, tag } of tags) {
                const journeyTagList = tagsByJourney.get(journeyId) ?? [];
                journeyTagList.push(tag);
                tagsByJourney.set(journeyId, journeyTagList);
            }

            return {
                body: {
                    journeys: pageJourneys.map((journey) => ({
                        id: journey.id,
                        title: journey.title,
                        summary: journey.summary,
                        createdAt: journey.createdAt,
                        stepCount: journey.stepCount,
                        updatedAt: journey.updatedAt,
                        coverUrl: journey.coverPath === null
                            ? null
                            : routeRegistry.urlFor("journeys.cover", { journeyId: journey.id }),
                        author: {
                            id: journey.authorId,
                            displayName: journey.authorName,
                            avatarUrl: journey.authorAvatarPath === null
                                ? null
                                : routeRegistry.urlFor("avatars.show", { path: journey.authorAvatarPath }),
                        },
                        tags: tagsByJourney.get(journey.id) ?? [],
                    })),
                    pagination,
                },
            };
        },
    );
}

export function createStoreJourneyController(
    database: Database,
    files: FileService,
    coverDirectory: string,
): Controller {
    return files.upload(
        {
            cover: {
                directory: coverDirectory,
                maxSize: "5M",
                types: ["image/jpeg", "image/png"],
            },
        },
        validated(
            { body: createJourneyInput },
            async ({ auth, files: uploadedFiles }, { body }) => {
                const authorId = getUserId(auth);
                const cover = uploadedFiles?.cover;

                if (cover === undefined) {
                    return validationErrorResponse([
                        { field: "files.cover", message: "est obligatoire" },
                    ]);
                }

                const author = await fetchFirst(
                    database,
                    from(users)
                        .select({ id: users.columns.id })
                        .where(eq(users.columns.id, authorId)),
                );

                if (author === undefined) {
                    throw new HttpError(401, "UNAUTHORIZED", "Authentification invalide.");
                }

                const [journey] = await fetchAll(
                    database,
                    insertInto(journeys, {
                        author_id: authorId,
                        title: body.title.trim(),
                        summary: body.summary?.trim() || null,
                        cover_path: cover.name,
                        visibility: body.visibility,
                    }).returning({
                        id: journeys.columns.id,
                        authorId: journeys.columns.author_id,
                        title: journeys.columns.title,
                        summary: journeys.columns.summary,
                        visibility: journeys.columns.visibility,
                        createdAt: journeys.columns.created_at,
                        updatedAt: journeys.columns.updated_at,
                    }),
                );

                if (journey === undefined) {
                    throw new HttpError(500, "INTERNAL_SERVER_ERROR", "Impossible de créer le carnet.");
                }

                return {
                    status: 201,
                    body: {
                        journey: {
                            ...journey,
                            coverUrl: routeRegistry.urlFor("journeys.cover", { journeyId: journey.id }),
                        },
                    },
                };
            },
        ),
    );
}

export function createShowJourneyController(
    database: Database,
    version: "v1" | "v2" = "v1",
): Controller {
    return validated(
        {
            params: v.object({ journeyId: idInput }),
            query: showJourneyInput,
        },
        async ({ auth }, { params, query }) => {
            const journey = await findReadableJourney(database, params.journeyId, auth);

            if (journey === undefined) {
                throw new HttpError(404, "NOT_FOUND", "Carnet introuvable.");
            }

            const readAccess = journeyReadAccess(auth);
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
            const journeyComments = from(comments)
                .innerJoin(journeys, eqColumn(comments.columns.journey_id, journeys.columns.id))
                .select({
                    id: comments.columns.id,
                    journeyId: comments.columns.journey_id,
                    authorId: comments.columns.author_id,
                    content: comments.columns.content,
                    createdAt: comments.columns.created_at,
                })
                .where(eq(journeys.columns.id, journey.id))
                .where(isNull(journeys.columns.deleted_at))
                .where(isNull(comments.columns.deleted_at))
                .where(readAccess);
            const [stepCount, commentCount, pageSteps] = await Promise.all([
                fetchTotal(database, journeySteps),
                fetchTotal(database, journeyComments),
                fetchAll(
                    database,
                    journeySteps
                        .orderBy(steps.columns.position, "asc")
                        .orderBy(steps.columns.id, "asc")
                        .limit(query.stepsLimit)
                        .offset(query.stepsOffset),
                ),
            ]);
            const detail = {
                ...journeyResponse(journey).body.journey,
                stepCount,
                commentCount,
                steps: pageSteps.map((step) => ({
                    ...step,
                    photoUrl: routeRegistry.urlFor("steps.photo", {
                        journeyId: step.journeyId,
                        stepId: step.id,
                    }),
                })),
            };
            const stepsPagination = {
                limit: query.stepsLimit,
                offset: query.stepsOffset,
                total: stepCount,
                totalPages: Math.ceil(stepCount / query.stepsLimit),
            };

            if (version === "v1") {
                return { body: { journey: detail, pagination: { steps: stepsPagination } } };
            }

            const [tags, pageComments] = await Promise.all([
                fetchAll(
                    database,
                    from(journeyTags)
                        .innerJoin(journeys, eqColumn(journeyTags.columns.journey_id, journeys.columns.id))
                        .select({ tag: journeyTags.columns.tag })
                        .where(eq(journeys.columns.id, journey.id))
                        .where(isNull(journeys.columns.deleted_at))
                        .where(readAccess)
                        .orderBy(journeyTags.columns.tag, "asc"),
                ),
                fetchAll(
                    database,
                    journeyComments
                        .orderBy(comments.columns.created_at, "asc")
                        .orderBy(comments.columns.id, "asc")
                        .limit(query.commentsLimit)
                        .offset(query.commentsOffset),
                ),
            ]);

            return {
                body: {
                    journey: {
                        ...detail,
                        tags: tags.map(({ tag }) => tag),
                        comments: pageComments.map((comment) => ({
                            ...comment,
                            content: escapeHtml(comment.content),
                        })),
                    },
                    pagination: {
                        steps: stepsPagination,
                        comments: {
                            limit: query.commentsLimit,
                            offset: query.commentsOffset,
                            total: commentCount,
                            totalPages: Math.ceil(commentCount / query.commentsLimit),
                        },
                    },
                },
            };
        },
    );
}

export function createUpdateJourneyController(database: Database): Controller {
    return validated(
        {
            params: v.object({ journeyId: idInput }),
            body: updateJourneyInput,
        },
        async ({ auth }, { params, body }) => {
            const authorId = getUserId(auth);

            if (body.title === undefined && body.summary === undefined && body.visibility === undefined) {
                return validationErrorResponse([
                    { field: "body", message: "doit contenir au moins un champ à modifier" },
                ]);
            }

            return database.transaction(async (transaction) => {
                const [changed] = await fetchAll(
                    transaction,
                    update(journeys, {
                        title: body.title?.trim(),
                        summary: body.summary === undefined ? undefined : body.summary?.trim() || null,
                        visibility: body.visibility,
                        updated_at: new Date(),
                    })
                        .where(eq(journeys.columns.id, params.journeyId))
                        .where(eq(journeys.columns.author_id, authorId))
                        .where(isNull(journeys.columns.deleted_at))
                        .returning({ id: journeys.columns.id }),
                );

                if (changed === undefined) {
                    throw new HttpError(404, "NOT_FOUND", "Carnet introuvable.");
                }

                const journey = await findReadableJourney(transaction, changed.id, auth);

                if (journey === undefined) {
                    throw new HttpError(404, "NOT_FOUND", "Carnet introuvable.");
                }

                return journeyResponse(journey);
            });
        },
    );
}

export function createDeleteJourneyController(database: Database): Controller {
    return validated(
        { params: v.object({ journeyId: idInput }) },
        async ({ auth }, { params }) => {
            const authorId = getUserId(auth);
            const deletedAt = new Date();

            const changed = await run(
                database,
                update(journeys, {
                    deleted_at: deletedAt,
                    updated_at: deletedAt,
                })
                    .where(eq(journeys.columns.id, params.journeyId))
                    .where(eq(journeys.columns.author_id, authorId))
                    .where(isNull(journeys.columns.deleted_at)),
            );

            if (changed === 0) {
                throw new HttpError(404, "NOT_FOUND", "Carnet introuvable.");
            }

            return { status: 204, body: null };
        },
    );
}

export function createJourneyCoverController(
    database: Database,
    files: FileService,
    coverDirectory: string,
): Controller {
    const serve = files.serve({ directory: coverDirectory, parameter: "cover" });

    return validated(
        { params: v.object({ journeyId: idInput }) },
        async (context, { params }) => {
            const journey = await fetchFirst(
                database,
                from(journeys)
                    .select({ coverPath: journeys.columns.cover_path })
                    .where(eq(journeys.columns.id, params.journeyId))
                    .where(isNull(journeys.columns.deleted_at))
                    .where(journeyReadAccess(context.auth)),
            );

            if (journey === undefined || journey.coverPath === null) {
                throw new HttpError(404, "NOT_FOUND", "Couverture introuvable.");
            }

            return serve({
                ...context,
                params: { ...context.params, cover: journey.coverPath },
            });
        },
    );
}
