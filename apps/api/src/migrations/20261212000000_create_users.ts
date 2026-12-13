import { column, defineMigration } from "@projet/framework";

export default defineMigration({
    name: "20261212000000_create_users",

    async up(m) {
        await m.createTable("users", {
            id: column.serial().primaryKey(),
            email: column.varchar(254).unique(),
            password_hash: column.varchar(255),
            display_name: column.varchar(80),
            role: column.text().default("user").oneOf(["user", "admin"]),
            avatar_path: column.text().nullable(),
            created_at: column.timestamp().defaultNow(),
            updated_at: column.timestamp().defaultNow(),
        });
    },

    async down(m) {
        await m.dropTable("users");
    },
});
