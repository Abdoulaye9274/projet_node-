import {
    defineTable,
    integer,
    nullable,
    text,
    timestamp,
    withDefault,
} from "@projet/framework";

export const steps = defineTable("steps", {
    id: withDefault(integer()),
    journey_id: integer(),
    title: text(),
    description: nullable(text()),
    photo_path: text(),
    position: integer(),
    date: timestamp(),
});
