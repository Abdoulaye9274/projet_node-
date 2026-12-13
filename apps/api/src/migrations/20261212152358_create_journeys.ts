import { column, defineMigration } from "@projet/framework";

export default defineMigration({
    name: "20261212152358_create_journeys",

    async up(m) {
        await m.createTable("journeys", {
            id: column.serial().primaryKey(),
            author_id: column.integer().references("users"),
            title: column.varchar(120),
            summary: column.text().nullable(),
            cover_path: column.text().nullable(),
            visibility: column.text()
                .default("private")
                .oneOf(["public", "private"]),
            created_at: column.timestamp().defaultNow(),
            updated_at: column.timestamp().defaultNow(),
            deleted_at: column.timestamp().nullable(),
        });

        await m.createIndex("journeys", ["author_id"]);
    },

    async down(m) {
        await m.dropTable("journeys");
    },
});