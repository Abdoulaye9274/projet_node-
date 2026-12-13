import {
    eq,
    fetchAll,
    fetchFirst,
    from,
    HttpError,
    isNull,
    routeRegistry,
    update,
    v,
    validated,
    validationErrorResponse,
    type Controller,
    type Database,
    type FileService,
    type TokenClaims,
} from "@projet/framework";
import { users } from "../database/users.ts";

const userIdInput = v.integer({
    min: 1,
    max: 2147483647,
    fromString: true,
});

const profileColumns = {
    id: users.columns.id,
    email: users.columns.email,
    displayName: users.columns.display_name,
    role: users.columns.role,
    avatarPath: users.columns.avatar_path,
};

type ProfileRow = {
    id: number;
    email: string;
    displayName: string;
    role: string;
    avatarPath: string | null;
};

function getUserId(auth: TokenClaims | undefined): number {
    if (auth === undefined) {
        throw new HttpError(401, "UNAUTHORIZED", "Authentification requise.");
    }

    const userId = v.validate(userIdInput, auth.userId);

    if (!userId.ok) {
        throw new HttpError(401, "UNAUTHORIZED", "Authentification invalide.");
    }

    return userId.value;
}

function profileResponse(user: ProfileRow) {
    return {
        body: {
            user: {
                id: user.id,
                email: user.email,
                displayName: user.displayName,
                role: user.role,
                avatarUrl: user.avatarPath === null
                    ? null
                    : routeRegistry.urlFor("avatars.show", { path: user.avatarPath }),
            },
        },
    };
}

export function createMeController(database: Database): Controller {
    return async ({ auth }) => {
        const userId = getUserId(auth);

        const user = await fetchFirst(
            database,
            from(users)
                .select(profileColumns)
                .where(eq(users.columns.id, userId)),
        );

        if (user === undefined) {
            throw new HttpError(
                404,
                "NOT_FOUND",
                "Utilisateur introuvable.",
            );
        }

        return profileResponse(user);
    };
}

export function createUpdateMeController(database: Database): Controller {
    const updateInput = v.object({
        displayName: v.string({
            minLength: 1,
            maxLength: 80,
            pattern: /\S/,
        }),
    });

    return validated(
        { body: updateInput },
        async ({ auth }, { body }) => {
            const userId = getUserId(auth);

            const [user] = await fetchAll(
                database,
                update(users, {
                    display_name: body.displayName.trim(),
                    updated_at: new Date(),
                })
                    .where(eq(users.columns.id, userId))
                    .returning(profileColumns),
            );

            if (user === undefined) {
                throw new HttpError(
                    404,
                    "NOT_FOUND",
                    "Utilisateur introuvable.",
                );
            }

            return profileResponse(user);
        },
    );
}

export function createUpdateAvatarController(
    database: Database,
    files: FileService,
    avatarDirectory: string,
): Controller {
    return files.upload(
        {
            avatar: {
                directory: avatarDirectory,
                maxSize: "2M",
                types: ["image/jpeg", "image/png"],
            },
        },
        async ({ auth, files: uploadedFiles }) => {
            const userId = getUserId(auth);
            const avatar = uploadedFiles?.avatar;

            if (avatar === undefined) {
                return validationErrorResponse([
                    { field: "files.avatar", message: "est obligatoire" },
                ]);
            }

            const previous = await fetchFirst(
                database,
                from(users)
                    .select({ avatarPath: users.columns.avatar_path })
                    .where(eq(users.columns.id, userId)),
            );

            if (previous === undefined) {
                throw new HttpError(404, "NOT_FOUND", "Utilisateur introuvable.");
            }

            const [user] = await fetchAll(
                database,
                update(users, {
                    avatar_path: avatar.name,
                    updated_at: new Date(),
                })
                    .where(eq(users.columns.id, userId))
                    // Si un autre envoi a déjà changé l'avatar, le client doit réessayer.
                    .where(previous.avatarPath === null
                        ? isNull(users.columns.avatar_path)
                        : eq(users.columns.avatar_path, previous.avatarPath))
                    .returning(profileColumns),
            );

            if (user === undefined) {
                throw new HttpError(409, "AVATAR_CONFLICT", "L'avatar a changé. Réessaie.");
            }

            if (previous.avatarPath !== null) {
                try {
                    await files.remove(previous.avatarPath, avatarDirectory);
                } catch {
                    // La base référence déjà le nouveau fichier : son envoi reste réussi.
                    console.error("Impossible de supprimer l'ancien avatar.");
                }
            }

            return profileResponse(user);
        },
    );
}
