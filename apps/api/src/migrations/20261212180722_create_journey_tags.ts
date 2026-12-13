import { column, defineMigration } from "@projet/framework";

export default defineMigration({
    name: "20261212180722_create_journey_tags",
    async up(m) {
        await m.createTable("journey_tags", {
            journey_id: column.integer().references("journeys"),
            tag: column.varchar(40),
        }, { primaryKey: ["journey_id", "tag"] });
    },
    async down(m) {
        await m.dropTable("journey_tags");
    },
});
