import {
    defineTable,
    integer,
    nullable,
    text,
    timestamp,
    withDefault,
} from "@projet/framework";

export const comments = defineTable("comments", {
    id: withDefault(integer()),
    journey_id: integer(),
    author_id: integer(),
    content: text(),
    created_at: withDefault(timestamp()),
    deleted_at: nullable(timestamp()),
});
