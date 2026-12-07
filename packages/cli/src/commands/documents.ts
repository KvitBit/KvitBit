/** `kvitbit documents list|get|create|issue`. */
import { IssueDraftPayload, IssueFromInputPayload, PageQueryFields } from "@kvitbit/api-contract";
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
import {
  idArgument,
  idempotencyHeaders,
  idempotencyKeyFlag,
  ifMatchHeaders,
  inputFlag,
  inWorkspace,
  pageFlags,
} from "./common";

const documentId = decodeId(DocumentId);

const text = (name: string, description: string) =>
  Flag.String(name).pipe(Flag.withDescription(description), Flag.optional);

const ListQuery = Schema.Struct({ ...DocumentQuery.fields, ...PageQueryFields });

const list = Command.make(
  "list",
  {
    kind: text("kind", "Document kind, e.g. invoice"),
    status: text("status", "Status, e.g. draft or issued"),
    contact: text("contact", "Contact id"),
    from: text("from", "Issued on or after (YYYY-MM-DD)"),
    to: text("to", "Issued on or before (YYYY-MM-DD)"),
    search: text("search", "Match number, contact or text"),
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
    const page = yield* client.documents.list({ params: { workspaceId }, query });
    yield* print.value(Page(DocumentSummary))(page);
  }),
).pipe(Command.withDescription("List documents, newest first."));

const get = Command.make(
  "get",
  { id: idArgument("Document id") },
  Effect.fn("cli.documents.get")(function* ({ id }) {
    const { print, client, workspaceId } = yield* inWorkspace();
    const document = yield* client.documents.get({
      params: { workspaceId, documentId: yield* documentId(id) },
    });
    yield* print.value(DocumentView)(document);
  }),
).pipe(Command.withDescription("Show a document with its lines and totals."));

const create = Command.make(
  "create",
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
).pipe(Command.withDescription("Create a draft document from JSON."));

const isWrapped = Schema.is(Schema.Struct({ input: Schema.Json }));

const missingRevision = usageError(
  "Issuing a draft needs --if-match with its revision. Read it with `kvitbit documents get <id>`.",
);
const missingTarget = usageError("Pass a draft id, or --input with the document to issue.");

interface IssueFlags {
  readonly input: Option.Option<string>;
  readonly ifMatch: Option.Option<string>;
  readonly idempotencyKey: Option.Option<string>;
}

const issueDraft = Effect.fn("cli.documents.issueDraft")(function* (id: string, flags: IssueFlags) {
  const { print, client, workspaceId } = yield* inWorkspace();
  const documentIdValue = yield* documentId(id);
  if (Option.isNone(flags.ifMatch)) return yield* missingRevision;
  const revision = yield* ifMatchHeaders(flags.ifMatch.value);
  const retry = yield* idempotencyHeaders(flags.idempotencyKey);
  const raw = Option.isSome(flags.input) ? yield* readJson(flags.input.value) : {};
  const payload = yield* decodeInput(IssueDraftPayload)(raw);
  const document = yield* client.documents.issueDraft({
    params: { workspaceId, documentId: documentIdValue },
    headers: { ...revision, ...retry },
    payload,
  });
  yield* print.value(DocumentView)(document);
});

const issueFromInput = Effect.fn("cli.documents.issueFromInput")(function* (flags: IssueFlags) {
  if (Option.isNone(flags.input)) return yield* missingTarget;
  if (Option.isSome(flags.ifMatch)) {
    return yield* usageError("--if-match applies only when issuing a draft by id.");
  }
  const { print, client, workspaceId } = yield* inWorkspace();
  const headers = yield* idempotencyHeaders(flags.idempotencyKey);
  const raw = yield* readJson(flags.input.value);
  const payload = yield* decodeInput(IssueFromInputPayload)(isWrapped(raw) ? raw : { input: raw });
  const document = yield* client.documents.issueFromInput({
    params: { workspaceId },
    headers,
    payload,
  });
  yield* print.value(DocumentView)(document);
});

/** Issues the draft `id`, or, without an id, a new document from `--input`. */
const issue = Command.make(
  "issue",
  {
    id: Argument.String("id").pipe(
      Argument.withDescription("Draft to issue (omit to issue straight from --input)"),
      Argument.optional,
    ),
    input: inputFlag.pipe(Flag.optional),
    ifMatch: Flag.String("if-match").pipe(
      Flag.withDescription("The draft's revision, required with an id (see `documents get`)"),
      Flag.optional,
    ),
    idempotencyKey: idempotencyKeyFlag,
  },
  Effect.fn("cli.documents.issue")(function* ({ id, ...flags }) {
    return yield* Option.match(id, {
      onNone: () => issueFromInput(flags),
      onSome: (draft) => issueDraft(draft, flags),
    });
  }),
).pipe(
  Command.withDescription(
    "Issue a draft by id (with --if-match), or a new document from --input (a document, or {input, send}).",
  ),
);

export const documents = Command.make("documents").pipe(
  Command.withDescription("List, create and issue invoices and other documents."),
  Command.withSubcommands([list, get, create, issue]),
);
