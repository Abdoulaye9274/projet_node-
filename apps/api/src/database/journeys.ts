import {
    defineTable,
    integer,
    nullable,
    text,
    timestamp,
    withDefault,
} from "@projet/framework";

export const journeys = defineTable("journeys", {
    id: withDefault(integer()),
    author_id: integer(),
    title: text(),
    summary: nullable(text()),
    cover_path: nullable(text()),
    visibility: withDefault(text()),
    created_at: withDefault(timestamp()),
    updated_at: withDefault(timestamp()),
    deleted_at: nullable(timestamp()),
});
