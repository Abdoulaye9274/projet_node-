import {
    deleteFrom,
    eq,
    fetchAll,
    HttpError,
    insertInto,
    isNull,
    run,
    update,
    v,
    validated,
    type Controller,
    type Database,
    type TokenClaims,
} from "@projet/framework";
import { journeyTags } from "../database/journey-tags.ts";
import { journeys } from "../database/journeys.ts";

const idInput = v.integer({ min: 1, max: 2147483647, fromString: true });
const updateTagsInput = v.object({
    tags: v.array(
        v.string({ minLength: 1, maxLength: 40, pattern: /\S/ }),
        { maxLength: 20 },
    ),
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

export function createUpdateJourneyTagsController(database: Database): Controller {
    return validated(
        {
            params: v.object({ journeyId: idInput }),
            body: updateTagsInput,
        },
        async ({ auth }, { params, body }) => {
            const authorId = getUserId(auth);
            const tags = [...new Set(body.tags.map((tag) => tag.trim()))].sort();

            return database.transaction(async (transaction) => {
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

                // PUT remplace la liste entière ; un tableau vide retire tous les tags.
                // Le verrou du carnet et la transaction protègent deux remplacements simultanés.
                await run(
                    transaction,
                    deleteFrom(journeyTags)
                        .where(eq(journeyTags.columns.journey_id, journey.id)),
                );

                for (const tag of tags) {
                    await run(
                        transaction,
                        insertInto(journeyTags, { journey_id: journey.id, tag }),
                    );
                }

                return { body: { journeyId: journey.id, tags } };
            });
        },
    );
}
