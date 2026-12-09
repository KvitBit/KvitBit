/**
 * Shared plumbing for runners: the workspace and subject a command needs, parameter decoding at
 * the runner boundary, and settling everything into a `RunOutcome` that never fails.
 */

import { CurrencyCode, InvitationRole, IsoDate } from "@kvitbit/domain/contract";
import { Api, ViewModels } from "@kvitbit/ui-port";
import type { Subject } from "@kvitbit/ui-port/commands";
import type { LocalStore } from "@kvitbit/ui-port/local";
import type * as BigDecimal from "effect/BigDecimal";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

import { Failure, settle } from "../../api";
import { routeFromPath } from "../../routing";
import {
  failed,
  type Runner,
  type RunOutcome,
  type RunRequest,
  type RunWorkspace,
} from "./contract";

/** A parameter the user typed does not decode; carries the fields-style `Failure` to show. */
export class InvalidParam extends Schema.TaggedError<
  InvalidParam,
  { readonly brand: unique symbol }
>()("InvalidParam", { failure: Failure }) {}

const isInvalidParam = Schema.is(InvalidParam);

const fieldFailure = (name: string, key: string): Failure => ({
  tag: "Invalid",
  surface: "fields",
  text: { key: "error.invalid" },
  issues: [{ path: name, text: { key } }],
  retryable: false,
  staleRevision: false,
  freshBotProof: false,
  requestId: null,
});

/**
 * Wraps a runner body: an `InvalidParam` becomes its own `Failed`, any other failure or defect
 * becomes `Failed` through `describeError`, exactly as pages settle their requests.
 */
export const runner =
  <E>(body: (request: RunRequest) => Effect.Effect<RunOutcome, E, LocalStore>): Runner =>
  (request) =>
    settle(
      body(request).pipe(
        Effect.catchIf(isInvalidParam, (error) => Effect.succeed(failed(error.failure))),
      ),
      Fn.identity,
      failed,
    );

const readRevision = Schema.decodeUnknownOption(Schema.Struct({ revision: Schema.Int }));

/**
 * The revision the user saw, when the shell put it on the subject (`Subject.revision` of a
 * document or expense; `null` when the palette knows the record from the route alone).
 */
export const knownRevision = (subject: Subject): number | null =>
  Option.match(readRevision(subject), { onNone: () => null, onSome: (seen) => seen.revision });

/** The submission's idempotency key as request headers (`RunRequest.requestKey`). */
export const idempotent = (request: RunRequest) => Api.idempotencyHeaders(request.requestKey);

const missingContext = () => Api.UiError.unexpected(null);

/** The open Workspace; a command scoped to one never runs without it. */
export const requireWorkspace = (request: RunRequest): Effect.Effect<RunWorkspace, Api.UiError> =>
  request.workspace === null ? Effect.fail(missingContext()) : Effect.succeed(request.workspace);

type SubjectOf<K extends Subject["kind"]> = Extract<Subject, { readonly kind: K }>;

const hasKind =
  <K extends Subject["kind"]>(kind: K) =>
  (subject: Subject): subject is SubjectOf<K> =>
    subject.kind === kind;

/** The record the command acts on, of the kind its catalog spec names. */
export const requireSubject =
  <K extends Subject["kind"]>(kind: K) =>
  (request: RunRequest): Effect.Effect<SubjectOf<K>, Api.UiError> => {
    const subject = request.subject;
    return subject !== null && hasKind(kind)(subject)
      ? Effect.succeed(subject)
      : Effect.fail(missingContext());
  };

/** Turns a parameter string into a value or the issue key to show under it. */
type Decode<A> = (raw: string) => Result.Result<A, string>;

const required =
  <A>(decode: Decode<A>): Decode<A> =>
  (raw) =>
    raw === "" ? Result.fail("issue.form.required") : decode(raw);

/** A blank optional parameter decodes to `undefined`. */
export const optional =
  <A>(decode: Decode<A>): Decode<A | undefined> =>
  (raw) =>
    raw === "" ? Result.succeed(undefined) : decode(raw);

const matching =
  <S extends Schema.Top>(schema: S, key: string, normalize: (raw: string) => string) =>
  (raw: string): Result.Result<S["Type"], string> => {
    const value = normalize(raw);
    return Schema.is(schema)(value) ? Result.succeed(value) : Result.fail(key);
  };

const IcoText = Schema.String.check(Schema.isPattern(/^\d{8}$/));
const EmailText = Schema.String.check(Schema.isPattern(/^[^\s@]+@[^\s@]+\.[^\s@]+$/));

export const text: Decode<string> = required(Result.succeed);
export const ico: Decode<string> = required(
  matching(IcoText, "issue.form.ico_format", Str.replace(/\s/g, "")),
);
export const email: Decode<string> = required(
  matching(EmailText, "issue.form.email_invalid", Fn.identity),
);
export const date: Decode<IsoDate> = required(
  matching(IsoDate, "issue.form.date_invalid", Fn.identity),
);
export const currency: Decode<CurrencyCode> = required(
  matching(CurrencyCode, "issue.form.invalid", Str.toUpperCase),
);
export const role: Decode<typeof InvitationRole.Type> = required(
  matching(InvitationRole, "issue.form.invalid", Str.toLowerCase),
);

const amountIssue = (issue: "form.decimal_invalid" | "form.required") => `issue.${issue}`;

/** A positive decimal amount with at most two decimals (`1 234,50` or `1234.5`). */
export const amount: Decode<BigDecimal.BigDecimal> = required((raw) =>
  ViewModels.parseDecimalText(raw, 2).pipe(
    Result.mapError(amountIssue),
    Result.flatMap((value) =>
      value.value > 0n ? Result.succeed(value) : Result.fail("issue.form.positive_required"),
    ),
  ),
);

/** Decodes one parameter by its `ParamSpec.name`; a failure names that field. */
export const param: {
  <A>(name: string, decode: Decode<A>): (request: RunRequest) => Effect.Effect<A, InvalidParam>;
  <A>(request: RunRequest, name: string, decode: Decode<A>): Effect.Effect<A, InvalidParam>;
} = Fn.dual(
  3,
  <A>(request: RunRequest, name: string, decode: Decode<A>): Effect.Effect<A, InvalidParam> =>
    Result.match(decode(request.params[name] ?? ""), {
      onSuccess: (value) => Effect.succeed(value),
      onFailure: (key) => Effect.fail(InvalidParam.make({ failure: fieldFailure(name, key) })),
    }),
);

/**
 * A token typed as itself or pasted as a link to the page that carries it: `pick` reads the
 * token from that page's route, else the raw text is the token.
 */
export const tokenFrom =
  (pick: (route: ReturnType<typeof routeFromPath>) => string | null) =>
  (raw: string): string => {
    if (!URL.canParse(raw)) return raw;
    const url = new URL(raw);
    return pick(routeFromPath(`${url.pathname}${url.search}`)) ?? raw;
  };
