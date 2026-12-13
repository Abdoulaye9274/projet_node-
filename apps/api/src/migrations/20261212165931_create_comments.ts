import { column, defineMigration } from "@projet/framework";

export default defineMigration({
    name: "20261212165931_create_comments",
    async up(m) {
        await m.createTable("comments", {
            id: column.serial().primaryKey(),
            journey_id: column.integer().references("journeys"),
            author_id: column.integer().references("users"),
            content: column.text(),
            created_at: column.timestamp().defaultNow(),
            deleted_at: column.timestamp().nullable(),
        });

        await m.createIndex("comments", ["journey_id"]);
    },
    async down(m) {
        await m.dropTable("comments");
    },
});
