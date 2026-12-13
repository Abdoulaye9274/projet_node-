// Fichier généré par migrate:generate à partir des fichiers de ce dossier : ne pas le modifier à la main.
import type { Migration } from "@projet/framework";
import m20261212000000_create_users from "./20261212000000_create_users.ts";
import m20261212152358_create_journeys from "./20261212152358_create_journeys.ts";
import m20261212162057_create_steps from "./20261212162057_create_steps.ts";
import m20261212165931_create_comments from "./20261212165931_create_comments.ts";
import m20261212180722_create_journey_tags from "./20261212180722_create_journey_tags.ts";
import m20261213000000_normalize_user_emails from "./20261213000000_normalize_user_emails.ts";

export const migrations: readonly Migration[] = [
    m20261212000000_create_users,
    m20261212152358_create_journeys,
    m20261212162057_create_steps,
    m20261212165931_create_comments,
    m20261212180722_create_journey_tags,
    m20261213000000_normalize_user_emails,
];
