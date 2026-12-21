/** `kvitbit documents list|get|create|issue`. */
import {
  CLI_GROUPS,
  type CliFlagSpec,
  IssueDraftPayload,
  IssueFromInputPayload,
  PageQueryFields,
} from "@kvitbit/api-contract";
import {
  DocumentId,
  DocumentInput,
  DocumentQuery,
  DocumentSummary,
  DocumentView,
  Page,
} from "@kvitbit/domain/contract";
import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import { decodeId } from "../api";
import { usageError } from "../errors";
import { decodeFlags, decodeInput, readJson } from "../input";
import { textArgument, textFlag } from "../spec";
import {
  idempotencyHeaders,
  idempotencyKeyFlag,
  ifMatchHeaders,
  inputFlag,
  inWorkspace,
  pageFlags,
} from "./common";

const { commands: spec } = CLI_GROUPS.documents;
const documentId = decodeId(DocumentId);

const text = (flag: CliFlagSpec) => textFlag(flag).pipe(Flag.optional);

const ListQuery = Schema.Struct({ ...DocumentQuery.fields, ...PageQueryFields });

const listFlags = spec.list.flags;
const list = Command.make(
  spec.list.name,
  {
    kind: text(listFlags.kind),
    status: text(listFlags.status),
    contact: text(listFlags.contact),
    from: text(listFlags.from),
    to: text(listFlags.to),
    search: text(listFlags.search),
    ...pageFlags,
  },
  Effect.fn("cli.documents.list")(function* (flags) {
    const { print, client, workspaceId } = yield* inWorkspace();
    const filters: Readonly<Record<string, Option.Option<Schema.Json>>> = {
      kind: flags.kind,
      status: flags.status,
      contact: flags.contact,
      from: flags.from,
      to: flags.to,
      text: flags.search,
      cursor: flags.cursor,
      limit: flags.limit,
    };
    const query = yield* decodeFlags(ListQuery)(Rec.getSomes(filters));
    const page = yield* client.documents.list({ params: { workspaceId }, headers: {}, query });
    yield* print.value(Page(DocumentSummary))(page);
  }),
).pipe(Command.withDescription(spec.list.description));

const get = Command.make(
  spec.get.name,
  { id: textArgument(spec.get.args.id) },
  Effect.fn("cli.documents.get")(function* ({ id }) {
    const { print, client, workspaceId } = yield* inWorkspace();
    const document = yield* client.documents.get({
      params: { workspaceId, documentId: yield* documentId(id) },
    });
    yield* print.value(DocumentView)(document);
  }),
).pipe(Command.withDescription(spec.get.description));

const create = Command.make(
  spec.create.name,
  { input: inputFlag, idempotencyKey: idempotencyKeyFlag },
  Effect.fn("cli.documents.create")(function* ({ input, idempotencyKey }) {
    const { print, client, workspaceId } = yield* inWorkspace();
    const headers = yield* idempotencyHeaders(idempotencyKey);
    const raw = yield* readJson(input);
    const payload = yield* decodeInput(DocumentInput)(raw);
    const document = yield* client.documents.createDraft({
      params: { workspaceId },
      headers,
      payload,
    });
    yield* print.value(DocumentView)(document);
  }),
).pipe(Command.withDescription(spec.create.description));

const DirectIssueInput = Schema.Union([IssueFromInputPayload, DocumentInput]);

type IssueIntent =
  | {
      readonly _tag: "Draft";
      readonly documentId: DocumentId;
      readonly ifMatch: string;
      readonly input: Option.Option<string>;
      readonly idempotencyKey: Option.Option<string>;
    }
  | {
      readonly _tag: "FromInput";
      readonly input: string;
      readonly idempotencyKey: Option.Option<string>;
    };

const missingRevision = usageError(
  "Issuing a draft needs --if-match with its revision. Read it with `kvitbit documents get <id>`.",
);
const missingTarget = usageError("Pass a draft id, or --input with the document to issue.");

interface IssueArgs {
  readonly id: Option.Option<string>;
  readonly input: Option.Option<string>;
  readonly ifMatch: Option.Option<string>;
  readonly idempotencyKey: Option.Option<string>;
}

const resolveIssueIntent = Effect.fn("cli.documents.resolveIssueIntent")(function* (
  args: IssueArgs,
) {
  if (Option.isSome(args.id)) {
    const documentIdValue = yield* documentId(args.id.value);
    if (Option.isNone(args.ifMatch)) return yield* missingRevision;
    return {
      _tag: "Draft",
      documentId: documentIdValue,
      ifMatch: args.ifMatch.value,
      input: args.input,
      idempotencyKey: args.idempotencyKey,
    } satisfies IssueIntent;
  }
  if (Option.isNone(args.input)) return yield* missingTarget;
  if (Option.isSome(args.ifMatch)) {
    return yield* usageError("--if-match applies only when issuing a draft by id.");
  }
  return {
    _tag: "FromInput",
    input: args.input.value,
    idempotencyKey: args.idempotencyKey,
  } satisfies IssueIntent;
});

const issueDraft = Effect.fn("cli.documents.issueDraft")(function* (
  intent: Extract<IssueIntent, { readonly _tag: "Draft" }>,
) {
  const { print, client, workspaceId } = yield* inWorkspace();
  const revision = yield* ifMatchHeaders(intent.ifMatch);
  const retry = yield* idempotencyHeaders(intent.idempotencyKey);
  const raw = Option.isSome(intent.input) ? yield* readJson(intent.input.value) : {};
  const payload = yield* decodeInput(IssueDraftPayload)(raw);
  const document = yield* client.documents.issueDraft({
    params: { workspaceId, documentId: intent.documentId },
    headers: { ...revision, ...retry },
    payload,
  });
  yield* print.value(DocumentView)(document);
});

const issueFromInput = Effect.fn("cli.documents.issueFromInput")(function* (
  intent: Extract<IssueIntent, { readonly _tag: "FromInput" }>,
) {
  const { print, client, workspaceId } = yield* inWorkspace();
  const headers = yield* idempotencyHeaders(intent.idempotencyKey);
  const raw = yield* readJson(intent.input);
  const decoded = yield* decodeInput(DirectIssueInput)(raw);
  const payload = "input" in decoded ? decoded : { input: decoded };
  const document = yield* client.documents.issueFromInput({
    params: { workspaceId },
    headers,
    payload,
  });
  yield* print.value(DocumentView)(document);
});

/** Issues the draft `id`, or, without an id, a new document from `--input`. */
const issue = Command.make(
  spec.issue.name,
  {
    id: textArgument(spec.issue.args.id).pipe(Argument.optional),
    input: inputFlag.pipe(Flag.optional),
    ifMatch: text(spec.issue.flags.ifMatch),
    idempotencyKey: idempotencyKeyFlag,
  },
  Effect.fn("cli.documents.issue")(function* (args) {
    const intent = yield* resolveIssueIntent(args);
    return yield* intent._tag === "Draft" ? issueDraft(intent) : issueFromInput(intent);
  }),
).pipe(Command.withDescription(spec.issue.description));

export const documents = Command.make(CLI_GROUPS.documents.name).pipe(
  Command.withDescription(CLI_GROUPS.documents.description),
  Command.withSubcommands([list, get, create, issue]),
);
