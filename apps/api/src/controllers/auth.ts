import {
    fetchAll,
    HttpError,
    insertInto,
    PasswordTooLongError,
    v,
    validated,
    validationErrorResponse,
    type Controller,
    type Database,
    type PasswordHasher,
} from "@projet/framework";
import { users } from "../database/users.ts";
import { eq, fetchFirst, from, type TokenService } from "@projet/framework";

const registerInput = v.object({
    email: v.string({
        maxLength: 254,
        pattern: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
    }),
    password: v.string({
        minLength: 8,
        maxLength: 72,
    }),
    displayName: v.withDefault(
        v.string({ minLength: 1, maxLength: 80 }),
        "Voyageur",
    ),
});

const loginInput = v.object({
    email: v.string({
        maxLength: 254,
        pattern: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
    }),
    password: v.string(),
});

export function createRegisterController(
    database: Database,
    passwords: PasswordHasher,
): Controller {
    return validated(
        { body: registerInput },
        async (_context, { body }) => {
            try {
                const passwordHash = await passwords.hash(body.password);

                const [user] = await fetchAll(
                    database,
                    insertInto(users, {
                        email: body.email,
                        password_hash: passwordHash,
                        display_name: body.displayName,
                        role: "user",
                    })
                        .onConflictDoNothing()
                        .returning({
                            id: users.columns.id,
                            email: users.columns.email,
                            displayName: users.columns.display_name,
                            role: users.columns.role,
                        }),
                );

                if (user === undefined) {
                    throw new HttpError(
                        409,
                        "REGISTRATION_FAILED",
                        "Impossible de créer ce compte.",
                    );
                }

                return {
                    status: 201,
                    body: { user },
                };
            } catch (error: unknown) {
                if (error instanceof PasswordTooLongError) {
                    return validationErrorResponse([
                        {
                            field: "body.password",
                            message: "doit contenir au plus 72 octets",
                        },
                    ]);
                }

                throw error;
            }
        },
    );
}

export function createLoginController(
    database: Database,
    passwords: PasswordHasher,
    tokens: TokenService,
): Controller {
    return validated(
        { body: loginInput },
        async (_context, { body }) => {
            const user = await fetchFirst(
                database,
                from(users)
                    .select({
                        id: users.columns.id,
                        role: users.columns.role,
                        passwordHash: users.columns.password_hash,
                    })
                    .where(eq(users.columns.email, body.email)),
            );

            const passwordIsValid = await passwords.verify(
                body.password,
                user?.passwordHash,
            );

            if (user === undefined || !passwordIsValid) {
                throw new HttpError(
                    401,
                    "UNAUTHORIZED",
                    "Identifiants invalides.",
                );
            }

            return {
                status: 200,
                body: {
                    token: tokens.sign({
                        userId: String(user.id),
                        role: user.role,
                    }),
                },
            };
        },
    );
}