import {
    defineTable,
    integer,
    nullable,
    text,
    timestamp,
    withDefault,
} from "@projet/framework";

export const users = defineTable("users", {
    id: withDefault(integer()),
    email: text(),
    password_hash: text(),
    display_name: text(),
    role: withDefault(text()),
    avatar_path: nullable(text()),
    created_at: withDefault(timestamp()),
    updated_at: withDefault(timestamp()),
});
