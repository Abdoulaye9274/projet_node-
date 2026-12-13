import { column, defineMigration } from "@projet/framework";

export default defineMigration({
    name: "20261212162057_create_steps",

    async up(m) {
        await m.createTable("steps", {
            id: column.serial().primaryKey(),
            journey_id: column.integer().references("journeys"),
            title: column.varchar(120),
            description: column.text().nullable(),
            photo_path: column.text(),
            position: column.integer(),
            date: column.timestamp(),
        });

        await m.addUnique(
            "steps",
            ["journey_id", "position"],
            { deferrable: true },
        );
    },

    async down(m) {
        await m.dropTable("steps");
    },
});