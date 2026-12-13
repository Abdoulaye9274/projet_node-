import {
    eq,
    eqColumn,
    fetchAll,
    fetchFirst,
    fetchTotal,
    from,
    HttpError,
    insertInto,
    isNull,
    or,
    run,
    update,
    v,
    validated,
    validationErrorResponse,
    type Controller,
    type Database,
    type TokenClaims,
    type Validator,
} from "@projet/framework";
import { comments } from "../database/comments.ts";
import { journeys } from "../database/journeys.ts";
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

const listCommentsInput = v.object({
    limit: v.withDefault(pageSizeInput, 20),
    offset: v.optional(v.integer({ min: 0, fromString: true })),
    page: v.optional(v.integer({
        min: 1,
        max: Math.floor(Number.MAX_SAFE_INTEGER / maxPageSize),
        fromString: true,
    })),
});

const createCommentInput = v.object({
    content: v.string({ minLength: 1, maxLength: 2000, pattern: /\S/ }),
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

export function createListCommentsController(database: Database): Controller {
    return validated(
        {
            params: v.object({ journeyId: idInput }),
            query: listCommentsInput,
        },
        async ({ auth }, { params, query }) => {
            if (query.page !== undefined && query.offset !== undefined) {
                return validationErrorResponse([
                    { field: "query", message: "doit utiliser page ou offset, pas les deux ensemble" },
                ]);
            }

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
            const offset = query.offset ?? ((query.page ?? 1) - 1) * query.limit;
            const total = await fetchTotal(database, journeyComments);
            const pageComments = await fetchAll(
                database,
                journeyComments
                    .orderBy(comments.columns.created_at, "asc")
                    .orderBy(comments.columns.id, "asc")
                    .limit(query.limit)
                    .offset(offset),
            );

            return {
                body: {
                    comments: pageComments.map((comment) => ({
                        ...comment,
                        content: escapeHtml(comment.content),
                    })),
                    pagination: {
                        limit: query.limit,
                        offset,
                        total,
                        totalPages: Math.ceil(total / query.limit),
                    },
                },
            };
        },
    );
}

export function createStoreCommentController(database: Database): Controller {
    return validated(
        {
            params: v.object({ journeyId: idInput }),
            body: createCommentInput,
        },
        async ({ auth }, { params, body }) => {
            const authorId = getUserId(auth);

            return database.transaction(async (transaction) => {
                const author = await fetchFirst(
                    transaction,
                    from(users)
                        .select({ id: users.columns.id })
                        .where(eq(users.columns.id, authorId)),
                );

                if (author === undefined) {
                    throw new HttpError(401, "UNAUTHORIZED", "Authentification invalide.");
                }

                // Vérifie la lecture et verrouille le carnet pendant l'insertion.
                // Le nouveau commentaire met aussi à jour la date d'activité du carnet.
                const [journey] = await fetchAll(
                    transaction,
                    update(journeys, { updated_at: new Date() })
                        .where(eq(journeys.columns.id, params.journeyId))
                        .where(isNull(journeys.columns.deleted_at))
                        .where(journeyReadAccess(auth))
                        .returning({ id: journeys.columns.id }),
                );

                if (journey === undefined) {
                    throw new HttpError(404, "NOT_FOUND", "Carnet introuvable.");
                }

                const [comment] = await fetchAll(
                    transaction,
                    insertInto(comments, {
                        journey_id: journey.id,
                        author_id: author.id,
                        content: body.content.trim(),
                    }).returning({
                        id: comments.columns.id,
                        journeyId: comments.columns.journey_id,
                        authorId: comments.columns.author_id,
                        content: comments.columns.content,
                        createdAt: comments.columns.created_at,
                    }),
                );

                if (comment === undefined) {
                    throw new HttpError(500, "INTERNAL_SERVER_ERROR", "Impossible de créer le commentaire.");
                }

                return {
                    status: 201,
                    body: {
                        comment: {
                            ...comment,
                            // L'échappement concerne la réponse, le texte stocké reste brut.
                            content: escapeHtml(comment.content),
                        },
                    },
                };
            });
        },
    );
}

export function createDeleteCommentController(database: Database): Controller {
    return createCommentDeletionController(database, false);
}

export function createModerateCommentController(database: Database): Controller {
    return createCommentDeletionController(database, true);
}

function createCommentDeletionController(database: Database, moderation: boolean): Controller {
    return validated(
        { params: v.object({ journeyId: idInput, commentId: idInput }) },
        async ({ auth }, { params }) => {
            const authorId = getUserId(auth);
            const deletedAt = new Date();

            return database.transaction(async (transaction) => {
                if (moderation) {
                    // Revérifie le rôle en base : un ancien jeton admin ne suffit plus
                    // si le compte a depuis été rétrogradé ou supprimé.
                    const moderator = await fetchFirst(
                        transaction,
                        from(users)
                            .select({ role: users.columns.role })
                            .where(eq(users.columns.id, authorId)),
                    );

                    if (moderator === undefined) {
                        throw new HttpError(401, "UNAUTHORIZED", "Authentification invalide.");
                    }

                    if (moderator.role !== "admin") {
                        throw new HttpError(403, "FORBIDDEN", "Droits insuffisants.");
                    }
                }

                // Verrouille le carnet et vérifie qu'il reste accessible pendant la suppression.
                const [journey] = await fetchAll(
                    transaction,
                    update(journeys, { updated_at: deletedAt })
                        .where(eq(journeys.columns.id, params.journeyId))
                        .where(isNull(journeys.columns.deleted_at))
                        .where(journeyReadAccess(auth))
                        .returning({ id: journeys.columns.id }),
                );

                if (journey === undefined) {
                    throw new HttpError(404, "NOT_FOUND", "Commentaire introuvable.");
                }

                let deletion = update(comments, { deleted_at: deletedAt })
                    .where(eq(comments.columns.id, params.commentId))
                    .where(eq(comments.columns.journey_id, journey.id))
                    .where(isNull(comments.columns.deleted_at));

                if (!moderation) {
                    deletion = deletion.where(eq(comments.columns.author_id, authorId));
                }

                const changed = await run(transaction, deletion);

                if (changed === 0) {
                    throw new HttpError(404, "NOT_FOUND", "Commentaire introuvable.");
                }

                return { status: 204, body: null };
            });
        },
    );
}
