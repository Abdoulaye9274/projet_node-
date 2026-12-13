import { defineTable, integer, text } from "@projet/framework";

export const journeyTags = defineTable("journey_tags", {
    journey_id: integer(),
    tag: text(),
});
