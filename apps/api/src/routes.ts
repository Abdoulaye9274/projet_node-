import {
    createAuthMiddleware,
    createRoleMiddleware,
    routeRegistry,
    type Database,
    type FileService,
    type Middleware,
    type PasswordHasher,
    type TokenService,
} from "@projet/framework";
import { createLoginController, createRegisterController } from "./controllers/auth.ts";
import {
    createDeleteCommentController,
    createListCommentsController,
    createModerateCommentController,
    createStoreCommentController,
} from "./controllers/comments.ts";
import { createUpdateJourneyTagsController } from "./controllers/journey-tags.ts";
import {
    createDeleteJourneyController,
    createJourneyCoverController,
    createListJourneysController,
    createShowJourneyController,
    createStoreJourneyController,
    createUpdateJourneyController,
} from "./controllers/journeys.ts";
import {
    createMeController,
    createUpdateAvatarController,
    createUpdateMeController,
} from "./controllers/profile.ts";
import {
    createListStepsController,
    createMoveStepController,
    createStepPhotoController,
    createStoreStepController,
} from "./controllers/steps.ts";

export function registerRoutes(
    database: Database,
    passwords: PasswordHasher,
    tokens: TokenService,
    files: FileService,
    avatarDirectory: string,
    coverDirectory: string,
    stepPhotoDirectory: string,
) {
    const register = createRegisterController(database, passwords);
    const login = createLoginController(database, passwords, tokens);
    const me = createMeController(database);
    const updateMe = createUpdateMeController(database);
    const updateAvatar = createUpdateAvatarController(database, files, avatarDirectory);
    const auth = createAuthMiddleware(tokens);
    const listJourneys = createListJourneysController(database);
    const listJourneysV2 = createListJourneysController(database, "v2");
    const updateJourneyTags = createUpdateJourneyTagsController(database);
    const storeJourney = createStoreJourneyController(database, files, coverDirectory);
    const showJourney = createShowJourneyController(database);
    const showJourneyV2 = createShowJourneyController(database, "v2");
    const updateJourney = createUpdateJourneyController(database);
    const deleteJourney = createDeleteJourneyController(database);
    const journeyCover = createJourneyCoverController(database, files, coverDirectory);
    const listSteps = createListStepsController(database);
    const storeStep = createStoreStepController(database, files, stepPhotoDirectory);
    const moveStep = createMoveStepController(database);
    const stepPhoto = createStepPhotoController(database, files, stepPhotoDirectory);
    const storeComment = createStoreCommentController(database);
    const listComments = createListCommentsController(database);
    const deleteComment = createDeleteCommentController(database);
    const moderateComment = createModerateCommentController(database);
    const optionalAuth: Middleware = (context, next) =>
        context.headers.authorization === undefined ? next() : auth(context, next);

    routeRegistry
        .post("/auth/register", register)
        .name("auth.register");

    routeRegistry
        .post("/auth/login", login)
        .name("auth.login");

    routeRegistry
        .get("/me", me)
        .middleware(auth)
        .name("me.show");

    routeRegistry
        .patch("/me", updateMe)
        .middleware(auth)
        .name("me.update");

    routeRegistry
        .patch("/me/avatar", updateAvatar)
        .middleware(auth)
        .name("me.avatar.update");

    routeRegistry
        .get("/avatars/{path...}", files.serve({ directory: avatarDirectory }))
        .name("avatars.show");

    routeRegistry
        .get("/journeys", listJourneys)
        .middleware(optionalAuth)
        .name("journeys.index");

    routeRegistry
        .post("/journeys", storeJourney)
        .middleware(auth)
        .name("journeys.store");

    routeRegistry
        .get("/journeys/{journeyId}", showJourney)
        .middleware(optionalAuth)
        .name("journeys.show");

    routeRegistry
        .patch("/journeys/{journeyId}", updateJourney)
        .middleware(auth)
        .name("journeys.update");

    routeRegistry
        .delete("/journeys/{journeyId}", deleteJourney)
        .middleware(auth)
        .name("journeys.destroy");

    routeRegistry
        .get("/journeys/{journeyId}/cover", journeyCover)
        .middleware(optionalAuth)
        .name("journeys.cover");

    routeRegistry
        .get("/journeys/{journeyId}/steps", listSteps)
        .middleware(optionalAuth)
        .name("steps.index");

    routeRegistry
        .post("/journeys/{journeyId}/steps", storeStep)
        .middleware(auth)
        .name("steps.store");

    routeRegistry
        .patch("/journeys/{journeyId}/steps/{stepId}/position", moveStep)
        .middleware(auth)
        .name("steps.position.update");

    routeRegistry
        .get("/journeys/{journeyId}/steps/{stepId}/photo", stepPhoto)
        .middleware(optionalAuth)
        .name("steps.photo");

    routeRegistry
        .get("/journeys/{journeyId}/comments", listComments)
        .middleware(optionalAuth)
        .name("comments.index");

    routeRegistry
        .post("/journeys/{journeyId}/comments", storeComment)
        .middleware(auth)
        .name("comments.store");

    routeRegistry
        .delete("/journeys/{journeyId}/comments/{commentId}", deleteComment)
        .middleware(auth)
        .name("comments.destroy");

    routeRegistry.group(
        { prefix: "/admin", namePrefix: "admin.", middleware: [auth, createRoleMiddleware("admin")] },
        (admin) => {
            admin.delete("/journeys/{journeyId}/comments/{commentId}", moderateComment)
                .name("comments.destroy");
        },
    );

    routeRegistry.versionedGroup(
        { version: "v2", namePrefix: "v2." },
        (v2) => {
            v2.group({ middleware: [optionalAuth] }, (read) => {
                read.get("/journeys", listJourneysV2).name("journeys.index");
                read.get("/journeys/{journeyId}", showJourneyV2).name("journeys.show");
            });

            v2.group({ middleware: [auth] }, (write) => {
                write.put("/journeys/{journeyId}/tags", updateJourneyTags)
                    .name("journeys.tags.update");
            });
        },
    );
}
