/**
 * Single-instance invitation signup handler (ADR-0017).
 * Replaces the former dual `betterAuth()` instance and `verifiedEmails` WeakMap: validates the
 * origin, ALTCHA `invitation_accept` proof, per-email rate limit, and Kvitbit invitation, then
 * writes the verified user, credential account, and session inside one Postgres transaction using
 * the single `AuthServer` instance's password hasher and cookie signing secret.
 */
import {
  type Auth,
  type AuthConfig,
  BOT_PROOF_HEADER,
  generateId,
  SHARED_DEVICE_HEADER,
} from "@kvitbit/adapters/auth";
import { Caller, InvitationToken, type Workspaces } from "@kvitbit/domain/contract";
import { generateRandomString, makeSignature } from "better-auth/crypto";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import type * as SqlClient from "effect/sql/SqlClient";
import { acceptLanguageLocale } from "../http/edge/request";
import type { SignUpMethod } from "../runtime/analytics";
import { fromAuthPromise, makeAuthEffectRunner, withDrizzleSqlContext } from "./drizzleBridge";

export const SIGN_UP_PATH = "/sign-up/email";

const InvitationBody = Schema.Record(Schema.String, Schema.Unknown);
const isString = Schema.is(Schema.String);
const isNonEmptyString = Schema.is(Schema.NonEmptyString);
const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 128;

interface SignUpObserver {
  readonly capture: (request: Request, method: SignUpMethod) => Effect.Effect<void>;
  readonly captureUser: (userId: string, method: SignUpMethod) => Effect.Effect<void>;
}

interface ValidatedInvitationSignUp {
  readonly email: string;
  readonly name: string;
  readonly password: string;
  readonly sharedDevice: boolean;
}

type ValidationOutcome =
  | { readonly _tag: "Response"; readonly response: Response }
  | { readonly _tag: "Valid"; readonly input: ValidatedInvitationSignUp };

class InvitationStepFailure extends Schema.TaggedError<
  InvitationStepFailure,
  { readonly brand: unique symbol }
>()("InvitationStepFailure", {
  status: Schema.Finite,
  code: Schema.String,
}) {}

export const verifyGoogleInvitation = Effect.fn("verifyGoogleInvitation")(function* (
  workspaces: Workspaces["Service"],
  token: string,
  email: string,
) {
  if (!isNonEmptyString(token)) return false;
  return yield* workspaces
    .peekInvitation(Caller.invitationHolder({ token: InvitationToken.make(token), locale: "cs" }))
    .pipe(
      Effect.map(
        (invite) =>
          invite.status === "pending" && Str.toLowerCase(invite.email) === Str.toLowerCase(email),
      ),
      Effect.orElseSucceed(() => false),
    );
});

export const makeAuthWithInvitationSignUp = Effect.fn("auth.invitationSetup")(function* (
  auth: Auth,
  sql: SqlClient.SqlClient,
  config: AuthConfig,
  workspaces: Workspaces["Service"],
  clock: Clock.Clock,
  observer: SignUpObserver,
) {
  const runAuthEffect = yield* makeAuthEffectRunner;
  yield* withDrizzleSqlContext(() => auth.$context);
  const trustedOrigins = new Set([
    new URL(config.baseURL).origin,
    ...(config.trustedOrigins ?? []),
  ]);
  const handler = (request: Request) =>
    runAuthEffect(
      handleSignUpRequest(auth, sql, config, trustedOrigins, workspaces, clock, observer, request),
    );
  return { ...auth, fetch: handler, handler };
});

const handleSignUpRequest = Effect.fn("handleInvitationSignUp")(function* (
  auth: Auth,
  sql: SqlClient.SqlClient,
  config: AuthConfig,
  trustedOrigins: ReadonlySet<string>,
  workspaces: Workspaces["Service"],
  clock: Clock.Clock,
  observer: SignUpObserver,
  request: Request,
) {
  const parsed = yield* parseRequestBody(request);
  if (Option.isNone(parsed) || !includesInvitation(parsed.value)) {
    const response = yield* withDrizzleSqlContext(() => auth.handler(request));
    if (response.ok && Option.isSome(parsed)) yield* observer.capture(request, "email");
    return response;
  }

  const validated = yield* validateInvitationSignUp(
    request,
    parsed.value,
    config,
    trustedOrigins,
    workspaces,
    clock,
  );
  if (validated._tag === "Response") return validated.response;

  const created = yield* createInvitedAccount(auth, sql, validated.input).pipe(Effect.result);
  if (created._tag === "Failure") {
    return jsonError(created.failure.status, { code: created.failure.code });
  }
  yield* observer.captureUser(created.success.userId, "invitation");
  return created.success.response;
});

const validateInvitationSignUp = Effect.fn("validateInvitationSignUp")(function* (
  request: Request,
  body: typeof InvitationBody.Type,
  config: AuthConfig,
  trustedOrigins: ReadonlySet<string>,
  workspaces: Workspaces["Service"],
  clock: Clock.Clock,
): Effect.fn.Return<ValidationOutcome> {
  const rawEmail = isString(body["email"]) ? Str.trim(body["email"]) : "";
  const guardResponse = yield* checkRequestGuards(request, rawEmail, config, trustedOrigins);
  if (guardResponse !== undefined) return { _tag: "Response", response: guardResponse };

  const fields = parseInvitationFields(body);
  if (fields === undefined) {
    return { _tag: "Response", response: jsonError(400, { code: "InvalidInvitation" }) };
  }

  return yield* verifyPendingInvitation(request, rawEmail, fields, workspaces, clock);
});

const checkRequestGuards = Effect.fn("checkInvitationGuards")(function* (
  request: Request,
  rawEmail: string,
  config: AuthConfig,
  trustedOrigins: ReadonlySet<string>,
) {
  const originError = checkOrigin(request, trustedOrigins);
  if (originError !== undefined) return originError;

  const botError = yield* verifyBotProof(request, config);
  if (botError !== undefined) return botError;

  if (rawEmail.length === 0) return;
  return yield* checkEmailRateLimit(rawEmail, config);
});

interface ParsedInvitationFields {
  readonly token: InvitationToken;
  readonly name: string;
  readonly password: string;
}

const parseInvitationFields = (
  body: typeof InvitationBody.Type,
): ParsedInvitationFields | undefined => {
  const token = readInvitationToken(body);
  if (token === undefined) return undefined;
  const name = isString(body["name"]) ? Str.trim(body["name"]) : "";
  if (name.length === 0) return undefined;
  const password = isString(body["password"]) ? body["password"] : "";
  if (password.length < MIN_PASSWORD_LENGTH || password.length > MAX_PASSWORD_LENGTH) {
    return undefined;
  }
  return { token, name, password };
};

const verifyPendingInvitation = Effect.fn("verifyPendingInvitation")(function* (
  request: Request,
  rawEmail: string,
  fields: ParsedInvitationFields,
  workspaces: Workspaces["Service"],
  clock: Clock.Clock,
): Effect.fn.Return<ValidationOutcome> {
  const headerLocale = acceptLanguageLocale(request.headers.get("accept-language") ?? undefined);
  const locale = headerLocale ?? "cs";
  const peeked = yield* workspaces
    .peekInvitation(Caller.invitationHolder({ token: fields.token, locale }))
    .pipe(Effect.provideService(Clock.Clock, clock), Effect.result);
  if (peeked._tag === "Failure") {
    return { _tag: "Response", response: peekFailureResponse(peeked.failure._tag) };
  }
  const invitation = peeked.success;
  if (invitation.status !== "pending") {
    return {
      _tag: "Response",
      response: jsonError(404, { _tag: "NotFound", code: "InvitationNotFound" }),
    };
  }
  const email = Str.toLowerCase(invitation.email);
  if (Str.toLowerCase(rawEmail) !== email) {
    return { _tag: "Response", response: jsonError(403, { code: "InvitationEmailMismatch" }) };
  }
  return {
    _tag: "Valid",
    input: {
      email,
      name: fields.name,
      password: fields.password,
      sharedDevice: request.headers.get(SHARED_DEVICE_HEADER) === "1",
    },
  };
});

const peekFailureResponse = (tag: string): Response =>
  tag === "Unavailable"
    ? jsonError(503, { _tag: "Unavailable", code: "Unavailable" }, { "Retry-After": "5" })
    : jsonError(404, { _tag: "NotFound", code: "InvitationNotFound" });

const createInvitedAccount = Effect.fn("createInvitedAccount")(function* (
  auth: Auth,
  sql: SqlClient.SqlClient,
  input: ValidatedInvitationSignUp,
) {
  const ctx = yield* withDrizzleSqlContext(() => auth.$context).pipe(Effect.mapError(signupFailed));
  const passwordHash = yield* fromAuthPromise(() => ctx.password.hash(input.password)).pipe(
    Effect.mapError(signupFailed),
  );
  const now = yield* DateTime.now;
  const maxAgeSeconds = input.sharedDevice ? 86_400 : ctx.sessionConfig.expiresIn;
  const nowDate = DateTime.toDateUtc(now);
  const expiresAt = now.pipe(DateTime.add({ seconds: maxAgeSeconds }), DateTime.toDateUtc);
  const userId = generateId();
  const sessionToken = generateRandomString(32, "a-z", "A-Z", "0-9");

  yield* insertInvitedUserRows(sql, {
    userId,
    input,
    passwordHash,
    sessionToken,
    nowDate,
    expiresAt,
  });

  const headers = yield* buildSessionHeaders(ctx, sessionToken, input.sharedDevice, maxAgeSeconds);
  return {
    userId,
    response: buildSignUpResponse(userId, sessionToken, input, nowDate, headers),
  };
});

interface InvitedUserInsert {
  readonly userId: string;
  readonly input: ValidatedInvitationSignUp;
  readonly passwordHash: string;
  readonly sessionToken: string;
  readonly nowDate: Date;
  readonly expiresAt: Date;
}

const insertInvitedUserRows = Effect.fn("insertInvitedUserRows")(function* (
  sql: SqlClient.SqlClient,
  row: InvitedUserInsert,
) {
  const accountId = generateId();
  const sessionId = generateId();
  yield* sql
    .withTransaction(
      Effect.gen(function* () {
        const existing = yield* sql<{ id: string }>`
          select id from auth."user" where lower(email) = ${row.input.email} limit 1
        `.pipe(Effect.mapError(signupFailed));
        if (existing.length > 0) {
          return yield* InvitationStepFailure.make({ status: 422, code: "USER_ALREADY_EXISTS" });
        }
        yield* sql`
          insert into auth."user" (id, name, email, email_verified, created_at, updated_at)
          values (${row.userId}, ${row.input.name}, ${row.input.email}, true, ${row.nowDate}, ${row.nowDate})
        `.pipe(Effect.mapError(userCreateFailed));
        yield* sql`
          insert into auth.account (id, account_id, provider_id, user_id, password, created_at, updated_at)
          values (${accountId}, ${row.userId}, 'credential', ${row.userId}, ${row.passwordHash}, ${row.nowDate}, ${row.nowDate})
        `.pipe(Effect.mapError(userCreateFailed));
        yield* sql`
          insert into auth.session (id, token, user_id, expires_at, shared_device, created_at, updated_at)
          values (${sessionId}, ${row.sessionToken}, ${row.userId}, ${row.expiresAt}, ${row.input.sharedDevice}, ${row.nowDate}, ${row.nowDate})
        `.pipe(Effect.mapError(signupFailed));
      }),
    )
    .pipe(Effect.catchTag("SqlError", signupFailed));
});

const buildSessionHeaders = Effect.fn("buildInvitationSessionHeaders")(function* (
  ctx: Awaited<Auth["$context"]>,
  sessionToken: string,
  sharedDevice: boolean,
  maxAgeSeconds: number,
) {
  const signature = yield* fromAuthPromise(() => makeSignature(sessionToken, ctx.secret)).pipe(
    Effect.mapError(signupFailed),
  );
  const signedToken = `${sessionToken}.${signature}`;
  const sessionCookieDef = ctx.authCookies.sessionToken;
  const headers = new Headers({
    "cache-control": "no-store",
    "set-auth-token": signedToken,
  });
  headers.append(
    "set-cookie",
    serializeCookie(
      sessionCookieDef.name,
      signedToken,
      sessionCookieDef.attributes,
      sharedDevice ? undefined : maxAgeSeconds,
    ),
  );
  if (sharedDevice) {
    yield* appendDontRememberCookie(headers, ctx);
  }
  return headers;
});

const appendDontRememberCookie = Effect.fn("appendDontRememberCookie")(function* (
  headers: Headers,
  ctx: Awaited<Auth["$context"]>,
) {
  const dontRemember = ctx.authCookies.dontRememberToken;
  const signature = yield* fromAuthPromise(() => makeSignature("true", ctx.secret)).pipe(
    Effect.mapError(signupFailed),
  );
  headers.append(
    "set-cookie",
    serializeCookie(dontRemember.name, `true.${signature}`, dontRemember.attributes),
  );
});

const buildSignUpResponse = (
  userId: string,
  sessionToken: string,
  input: ValidatedInvitationSignUp,
  nowDate: Date,
  headers: Headers,
): Response =>
  Response.json(
    {
      token: sessionToken,
      user: {
        id: userId,
        name: input.name,
        email: input.email,
        emailVerified: true,
        image: null,
        createdAt: nowDate.toISOString(),
        updatedAt: nowDate.toISOString(),
      },
    },
    { status: 200, headers },
  );

const signupFailed = () =>
  InvitationStepFailure.make({ status: 500, code: "InvitationSignupFailed" });

const userCreateFailed = () =>
  InvitationStepFailure.make({ status: 422, code: "FAILED_TO_CREATE_USER" });

const includesInvitation = (body: typeof InvitationBody.Type) =>
  Rec.has(body, "invitationToken") || Rec.has(body, "invitation");

// Web sends invitationToken and the native client sends invitation. Both are explicit opt-ins.
const readInvitationToken = (body: typeof InvitationBody.Type) => {
  const web = Rec.has(body, "invitationToken");
  const native = Rec.has(body, "invitation");
  if (web && native && body["invitationToken"] !== body["invitation"]) return;
  const token = web ? body["invitationToken"] : body["invitation"];
  return isNonEmptyString(token) ? InvitationToken.make(token) : undefined;
};

const parseRequestBody = Effect.fn("parseSignUpRequestBody")(function* (request: Request) {
  if (request.method !== "POST" || new URL(request.url).pathname !== `/api/auth${SIGN_UP_PATH}`) {
    return Option.none<typeof InvitationBody.Type>();
  }
  const contentType = request.headers.get("content-type");
  if (contentType === null) return Option.none<typeof InvitationBody.Type>();
  const mediaType = Str.toLowerCase(Str.trim(Str.split(contentType, ";")[0]));
  if (mediaType === "application/json") {
    return yield* fromAuthPromise(() => request.clone().text()).pipe(
      Effect.flatMap(Schema.decodeEffect(Schema.fromJsonString(InvitationBody))),
      Effect.option,
    );
  }
  if (mediaType === "application/x-www-form-urlencoded") {
    return yield* fromAuthPromise(() => request.clone().formData()).pipe(
      Effect.map((form) => {
        const record: Record<string, string | File> = {};
        for (const [key, value] of form.entries()) record[key] = value;
        return record;
      }),
      Effect.option,
    );
  }
  return Option.none<typeof InvitationBody.Type>();
});

const failureTagOf = (exit: Exit.Exit<unknown, { readonly _tag: string }>): string | undefined => {
  if (Exit.isSuccess(exit)) return undefined;
  return Arr.findFirst(exit.cause.reasons, (reason) => reason._tag === "Fail").pipe(
    Option.map((reason) => reason.error._tag),
    Option.getOrUndefined,
  );
};

interface JsonErrorBody {
  readonly _tag?: string;
  readonly code: string;
  readonly message?: string;
  readonly retryAfterSeconds?: number;
}

const jsonError = (
  status: number,
  body: JsonErrorBody,
  headers?: Readonly<Record<string, string>>,
) => Response.json(body, headers === undefined ? { status } : { status, headers });

const checkOrigin = (
  request: Request,
  trustedOrigins: ReadonlySet<string>,
): Response | undefined => {
  const origin = request.headers.get("origin");
  if (origin === null || trustedOrigins.has(origin)) return undefined;
  return jsonError(403, { code: "INVALID_ORIGIN", message: "Origin not allowed." });
};

const verifyBotProof = Effect.fn("verifyInvitationBotProof")(function* (
  request: Request,
  config: AuthConfig,
) {
  const payload = request.headers.get(BOT_PROOF_HEADER) ?? "";
  const exit = yield* Effect.exit(config.botProtection.verify("invitation_accept", payload));
  if (Exit.isSuccess(exit)) return;
  if (failureTagOf(exit) === "InvalidBotProof") {
    return jsonError(400, {
      _tag: "InvalidBotProof",
      code: "InvalidBotProof",
      message: "Bot protection proof is missing, expired or invalid.",
    });
  }
  return jsonError(
    503,
    { _tag: "Unavailable", code: "Unavailable", message: "Bot protection is unavailable." },
    { "Retry-After": "5" },
  );
});

const checkEmailRateLimit = Effect.fn("checkInvitationEmailRateLimit")(function* (
  email: string,
  config: AuthConfig,
) {
  const exit = yield* Effect.exit(config.emailRateLimiter.consume(email));
  if (Exit.isFailure(exit)) {
    return jsonError(
      503,
      { _tag: "Unavailable", code: "Unavailable", message: "Rate limiting is unavailable." },
      { "Retry-After": "5" },
    );
  }
  if (exit.value.allowed) return;
  const seconds = exit.value.retryAfterSeconds;
  return jsonError(
    429,
    { _tag: "RateLimited", code: "RateLimited", retryAfterSeconds: seconds },
    { "Retry-After": String(seconds) },
  );
});

const serializeCookie = (
  name: string,
  value: string,
  attributes: {
    readonly httpOnly?: boolean | undefined;
    readonly path?: string | undefined;
    readonly sameSite?: string | boolean | undefined;
    readonly secure?: boolean | undefined;
    readonly domain?: string | undefined;
  },
  maxAgeSeconds?: number,
): string => {
  const parts = [`${name}=${encodeURIComponent(value)}`];
  if (maxAgeSeconds !== undefined) parts.push(`Max-Age=${maxAgeSeconds}`);
  if (attributes.domain !== undefined) parts.push(`Domain=${attributes.domain}`);
  parts.push(`Path=${attributes.path ?? "/"}`);
  if (attributes.httpOnly !== false) parts.push("HttpOnly");
  if (attributes.secure === true) parts.push("Secure");
  if (isString(attributes.sameSite)) parts.push(`SameSite=${attributes.sameSite}`);
  return Arr.join(parts, "; ");
};
