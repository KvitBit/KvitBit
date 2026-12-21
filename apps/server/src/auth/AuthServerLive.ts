/**
 * Live Better Auth service (`AuthServerLive`), wrapping `@kvitbit/adapters/auth` `makeAuth`
 * with transactional email rendering (E01-E03, E07, E09), ALTCHA bot protection, per-email rate
 * limiting, invitation signup, and the Workspace-ownership account deletion guard.
 */

import { BotProtection } from "@kvitbit/adapters/altcha";
import { type AuthConfig, generateId, makeEmailRateLimiter } from "@kvitbit/adapters/auth";
import { type EmailTemplate, renderEmail } from "@kvitbit/adapters/templates/email";
import { Caller, type Locale, UserId, Workspaces } from "@kvitbit/domain/contract";
import { EmailSender } from "@kvitbit/domain/ports";
import type { BetterAuthOptions } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import * as Str from "effect/String";
import * as SqlClient from "effect/sql/SqlClient";
import { HttpConfig } from "../http/config";
import { acceptLanguageLocale } from "../http/edge/request";
import { Analytics, type SignUpMethod } from "../runtime/analytics";
import { accountActions, authActions, type ProductAction } from "../runtime/productActions";
import { AuthServer } from "./AuthServer";
import {
  makeAuthEffectRunner,
  makeDrizzleOverSqlClient,
  withDrizzleSqlContext,
} from "./drizzleBridge";
import {
  makeAuthWithInvitationSignUp,
  SIGN_UP_PATH,
  verifyGoogleInvitation,
} from "./invitationSignUp";
import { makeWorkspaceAuth } from "./oauthWorkspace";

const DEFAULT_LINK_VALID_MINUTES = 60;
const stripTrailingSlashes = Str.replace(/\/+$/, "");
const signInMethodDeletes = new Set([
  "/api/auth/unlink-account",
  "/api/auth/passkey/delete-passkey",
]);

export interface AuthServerOverrides {
  readonly fetchClientMetadata?: AuthConfig["fetchClientMetadata"];
  readonly beforeHooks?: AuthConfig["beforeHooks"];
  readonly rpName?: string;
}

const requestLocale = (request?: Request): Locale =>
  acceptLanguageLocale(request?.headers.get("accept-language") ?? undefined) ?? "cs";

type AuthEffectRunner = Effect.Success<typeof makeAuthEffectRunner>;

const makeAuthEmailCallbacks = (
  emailSender: EmailSender["Service"],
  analytics: Analytics["Service"],
  appOrigin: string,
  runAuthEffect: AuthEffectRunner,
) => {
  const rpID = new URL(appOrigin).hostname;
  const sendTemplate = Effect.fn("sendAuthTemplate")(function* (
    to: string,
    template: EmailTemplate,
    request?: Request,
  ) {
    const rendered = renderEmail(template, requestLocale(request));
    yield* emailSender.send(
      {
        to: [to],
        replyTo: `noreply@${rpID}`,
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
        attachments: [],
        tags: { template: template.id },
      },
      { idempotencyKey: `auth:${template.id}:${generateId()}` },
    );
  });

  return {
    sendVerificationEmail: ({ user, url }, request) =>
      runAuthEffect(
        sendTemplate(
          user.email,
          {
            id: "E01",
            variant: "verify",
            url,
            validForMinutes: DEFAULT_LINK_VALID_MINUTES,
          },
          request,
        ),
      ),
    sendResetPassword: ({ user, url }, request) =>
      runAuthEffect(
        sendTemplate(
          user.email,
          {
            id: "E03",
            email: user.email,
            url,
            validForMinutes: DEFAULT_LINK_VALID_MINUTES,
          },
          request,
        ),
      ),
    sendMagicLink: ({ email, url }, request) =>
      runAuthEffect(
        sendTemplate(
          email,
          {
            id: "E02",
            email,
            url,
            validForMinutes: 15,
          },
          request,
        ),
      ),
    sendChangeEmailConfirmation: ({ user, newEmail, url }, request) =>
      runAuthEffect(
        sendTemplate(
          newEmail,
          {
            id: "E07",
            variant: "confirm_new",
            oldEmail: user.email,
            newEmail,
            url,
            validForMinutes: DEFAULT_LINK_VALID_MINUTES,
          },
          request,
        ),
      ),
    // Mandatory security emails (ADR-0009); the adapter logs and swallows a failed send.
    sendSecurityNotice: ({ event, user }, request) =>
      runAuthEffect(
        Effect.andThen(
          event === "account_deleted"
            ? Effect.void
            : analytics.capture({
                event: "product_action",
                action:
                  request !== undefined &&
                  stripTrailingSlashes(new URL(request.url).pathname) === "/api/auth/reset-password"
                    ? "password_reset"
                    : event,
                userId: user.id,
              }),
          sendTemplate(
            user.email,
            {
              id: "E09",
              variant: event,
              email: user.email,
              url: event === "account_deleted" ? undefined : `${appOrigin}/account/security`,
            },
            request,
          ),
        ),
      ),
  } satisfies Pick<
    AuthConfig,
    | "sendVerificationEmail"
    | "sendResetPassword"
    | "sendMagicLink"
    | "sendChangeEmailConfirmation"
    | "sendSecurityNotice"
  >;
};

const signInActions = new Map<string, (typeof authActions)[keyof typeof authActions]>(
  Record.toEntries(authActions),
);

const registrationMethod = (path: string | undefined): SignUpMethod | undefined => {
  const action = signInActions.get(path ?? "");
  if (action === "signed_in_with_oauth") return "oauth";
  if (action === "signed_in_with_magic_link") return "magic_link";
};

const accountOperations = new Map<string, ProductAction>(Record.toEntries(accountActions));

// A single request can revoke multiple sessions. Publish at most once and
// only after the outer transaction for sign-in method removal commits.
const accountObserver = (analytics: Analytics["Service"], runAuthEffect: AuthEffectRunner) => {
  const pending = new WeakMap<Request, { action: ProductAction; userId: string }>();
  const deleted = new WeakSet<Request>();
  const hooks = {
    after: createAuthMiddleware((ctx) =>
      runAuthEffect(
        Effect.sync(() => {
          const action = accountOperations.get(ctx.path);
          const user = ctx.context.session?.user;
          if (action === undefined || user === undefined || ctx.request === undefined) return;
          if (Str.startsWith("/revoke-")(ctx.path) && !deleted.has(ctx.request)) return;
          pending.set(ctx.request, { action, userId: user.id });
        }),
      ),
    ),
  };
  return {
    hooks,
    deleted,
    capture: (request: Request, response: Response) =>
      Effect.suspend(() => {
        const action = pending.get(request);
        pending.delete(request);
        if (!response.ok || action === undefined) return Effect.void;
        return analytics.capture({ event: "product_action", ...action });
      }),
  };
};

const makeAuthObserver = (analytics: Analytics["Service"], runAuthEffect: AuthEffectRunner) => {
  const account = accountObserver(analytics, runAuthEffect);
  const createdSignups = new WeakMap<Request, string>();
  const databaseHooks = {
    session: {
      create: {
        after: (session, ctx) => {
          const action = signInActions.get(ctx?.path ?? "");
          return runAuthEffect(
            action === undefined
              ? Effect.void
              : analytics.capture({
                  event: "product_action",
                  action,
                  userId: session.userId,
                }),
          );
        },
      },
      delete: {
        after: (session, ctx) =>
          runAuthEffect(
            Effect.suspend(() => {
              if (ctx?.request !== undefined) account.deleted.add(ctx.request);
              if (ctx?.path !== "/sign-out") return Effect.void;
              return analytics.capture({
                event: "product_action",
                action: "signed_out",
                userId: session.userId,
              });
            }),
          ),
      },
    },
    user: {
      create: {
        after: (user, ctx) =>
          runAuthEffect(
            Effect.suspend(() => {
              if (ctx?.path === SIGN_UP_PATH && ctx.request !== undefined) {
                createdSignups.set(ctx.request, user.id);
                return Effect.void;
              }
              // OAuth and magic links can create an account during a redirect.
              const method = registrationMethod(ctx?.path);
              if (method === undefined) return Effect.void;
              return analytics.capture({ event: "user_signed_up", userId: user.id, method });
            }),
          ),
      },
      update: {
        after: (user, ctx) =>
          runAuthEffect(
            analytics
              .capture({ event: "product_action", action: "email_verified", userId: user.id })
              .pipe(
                Effect.when(Effect.succeed(ctx?.path === "/verify-email" && user.emailVerified)),
                Effect.asVoid,
              ),
          ),
      },
    },
  } satisfies NonNullable<BetterAuthOptions["databaseHooks"]>;
  return {
    databaseHooks,
    account,
    capture: (request: Request, method: SignUpMethod) =>
      Effect.suspend(() => {
        const userId = createdSignups.get(request);
        createdSignups.delete(request);
        return userId === undefined
          ? Effect.void
          : analytics.capture({ event: "user_signed_up", userId, method });
      }),
    captureUser: (userId: string, method: SignUpMethod) =>
      analytics.capture({ event: "user_signed_up", userId, method }),
  };
};

/** Builds an `AuthServer` layer with optional overrides (e.g. test CIMD fetch transport). */
export const makeAuthServerLayer = (overrides: AuthServerOverrides = {}) =>
  Layer.effect(
    AuthServer,
    Effect.gen(function* () {
      const config = yield* HttpConfig;
      const analytics = yield* Analytics;
      const sql = yield* SqlClient.SqlClient;
      const botProtection = yield* BotProtection;
      const emailSender = yield* EmailSender;
      const workspaces = yield* Workspaces;
      const clock = yield* Clock.Clock;
      const runAuthEffect = yield* makeAuthEffectRunner;
      const emailRateLimiter = yield* makeEmailRateLimiter();

      const db = makeDrizzleOverSqlClient(sql);
      const rpID = new URL(config.appOrigin).hostname;

      const checkAccountDeletion = Effect.fn("checkAccountDeletion")(function* (
        deleted: Parameters<NonNullable<AuthConfig["beforeDeleteUser"]>>[0],
        request?: Request,
      ) {
        const accountCaller = Caller.account({
          userId: UserId.make(deleted.id),
          email: deleted.email,
          locale: requestLocale(request),
          channel: "web",
        });
        const list = yield* workspaces.listMine(accountCaller);
        if (Arr.some(list, (workspace) => workspace.role === "owner")) {
          return yield* Effect.fail(
            new APIError("CONFLICT", {
              code: "WORKSPACE_OWNER",
              message: "Transfer or close owned workspaces before deleting your account.",
            }),
          );
        }
      });

      const verifyInvitation = (token: string, email: string) =>
        runAuthEffect(
          verifyGoogleInvitation(workspaces, token, email).pipe(
            Effect.provideService(Clock.Clock, clock),
          ),
        );

      const authConfig: AuthConfig = {
        baseURL: config.appOrigin,
        secret: config.visitorSecret,
        googleOAuth: config.googleOAuth,
        githubOAuth: config.githubOAuth,
        gitlabOAuth: config.gitlabOAuth,
        chatgptOAuth: config.chatgptOAuth,
        lockSignInMethods: (userId) =>
          runAuthEffect(
            Effect.gen(function* () {
              const transaction = yield* Effect.serviceOption(sql.transactionService);
              if (Option.isNone(transaction)) {
                return yield* Effect.fail(new APIError("INTERNAL_SERVER_ERROR"));
              }
              yield* sql`select id from auth.user where id = ${userId} for no key update`;
            }),
          ),
        verifyGoogleInvitation: verifyInvitation,
        verifyOAuthInvitation: verifyInvitation,
        db,
        rpID,
        rpName: overrides.rpName ?? "Kvitbit",
        trustedOrigins: [...config.trustedOrigins],
        oauthLoginPage: "/sign-in",
        oauthConsentPage: "/oauth/consent",
        mcpResource: `${config.appOrigin}/mcp`,
        botProtection,
        emailRateLimiter,
        fetchClientMetadata: overrides.fetchClientMetadata,
        beforeHooks: overrides.beforeHooks,
        ...makeAuthEmailCallbacks(emailSender, analytics, config.appOrigin, runAuthEffect),
        beforeDeleteUser: (deleted, request) =>
          runAuthEffect(checkAccountDeletion(deleted, request)),
      };

      const observer = makeAuthObserver(analytics, runAuthEffect);
      const auth = yield* makeWorkspaceAuth(sql)(
        authConfig,
        observer.databaseHooks,
        observer.account.hooks,
      ).pipe(Effect.orDie);
      const withInvitations = yield* makeAuthWithInvitationSignUp(
        auth,
        sql,
        authConfig,
        workspaces,
        clock,
        observer,
      ).pipe(Effect.orDie);
      const handler = routeAuthRequests(
        withInvitations.handler,
        sql,
        runAuthEffect,
        observer.account,
      );
      return AuthServer.of({ ...withInvitations, handler, fetch: handler });
    }),
  );

// Deleting Google and deleting a passkey both lock the same user until the deletion commits.
const routeAuthRequests =
  (
    handler: (request: Request) => Promise<Response>,
    sql: SqlClient.SqlClient,
    runAuthEffect: AuthEffectRunner,
    account: ReturnType<typeof accountObserver>,
  ) =>
  (request: Request) => {
    const path = stripTrailingSlashes(new URL(request.url).pathname);
    if (request.method !== "POST" || !accountOperations.has(Str.slice("/api/auth".length)(path)))
      return handler(request);
    const response = signInMethodDeletes.has(path)
      ? sql.withTransaction(withDrizzleSqlContext(() => handler(request)))
      : withDrizzleSqlContext(() => handler(request));
    return runAuthEffect(response.pipe(Effect.tap((result) => account.capture(request, result))));
  };

/** Production `AuthServer` layer. */
export const AuthServerLive = makeAuthServerLayer();
