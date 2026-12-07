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
import { decodeInput, readJson } from "../input";
import { idArgument, inputFlag, inWorkspace, pageFlags } from "./common";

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
    const query = yield* decodeInput(ListQuery)(Rec.getSomes(filters));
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
  { input: inputFlag },
  Effect.fn("cli.documents.create")(function* ({ input }) {
    const { print, client, workspaceId } = yield* inWorkspace();
    const raw = yield* readJson(input);
    const payload = yield* decodeInput(DocumentInput)(raw);
    const document = yield* client.documents.createDraft({
      params: { workspaceId },
      headers: {},
      payload,
    });
    yield* print.value(DocumentView)(document);
  }),
).pipe(Command.withDescription("Create a draft document from JSON."));

const isWrapped = Schema.is(Schema.Struct({ input: Schema.Json }));

/** Issues the draft `id`, or, without an id, a new document from `--input`. */
const issue = Command.make(
  "issue",
  {
    id: Argument.String("id").pipe(
      Argument.withDescription("Draft to issue (omit to issue straight from --input)"),
      Argument.optional,
    ),
    input: inputFlag.pipe(Flag.optional),
  },
  Effect.fn("cli.documents.issue")(function* ({ id, input }) {
    const { print, client, workspaceId } = yield* inWorkspace();
    if (Option.isSome(id)) {
      const raw = Option.isSome(input) ? yield* readJson(input.value) : {};
      const document = yield* client.documents.issueDraft({
        params: { workspaceId, documentId: yield* documentId(id.value) },
        headers: {},
        payload: yield* decodeInput(IssueDraftPayload)(raw),
      });
      return yield* print.value(DocumentView)(document);
    }
    if (Option.isNone(input)) {
      return yield* usageError("Pass a draft id, or --input with the document to issue.");
    }
    const raw = yield* readJson(input.value);
    const document = yield* client.documents.issueFromInput({
      params: { workspaceId },
      headers: {},
      payload: yield* decodeInput(IssueFromInputPayload)(isWrapped(raw) ? raw : { input: raw }),
    });
    yield* print.value(DocumentView)(document);
  }),
).pipe(
  Command.withDescription(
    "Issue a draft by id, or issue a new document from --input (a document, or {input, send}).",
  ),
);

export const documents = Command.make("documents").pipe(
  Command.withDescription("List, create and issue invoices and other documents."),
  Command.withSubcommands([list, get, create, issue]),
);
