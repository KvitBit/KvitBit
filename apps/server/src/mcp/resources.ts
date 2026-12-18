/**
 * MCP Resources (http-mcp-contracts section 6.7):
 * - 4 static resources (`resources/list`)
 * - 5 RFC 6570 URI templates (`resources/templates/list`)
 * - `resources/read` handler with 5 MB blob limit (`Invalid{attachment.too_large}`)
 */

import { MCP_RESOURCE_BLOB_MAX_BYTES, MCP_RESOURCES } from "@kvitbit/api-contract";
import { can } from "@kvitbit/core";
import {
  AttachmentId,
  ContactId,
  Contacts,
  ContactView,
  type CoreError,
  DocumentId,
  Documents,
  DocumentView,
  ExpenseId,
  Expenses,
  ExpenseView,
  Invalid,
  Locale,
  type MemberCaller,
  PdfTemplate,
  PriceList,
  PriceListItemView,
  Templates,
  TemplateView,
  Unavailable,
  Workspaces,
  WorkspaceView,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";
import { guideMarkdown } from "./guide";
import { jsonizeOpenValue, makeResourceEncoder, prepareDocumentView } from "./wire";

class ResourceInvalidParams extends Schema.TaggedError<
  ResourceInvalidParams,
  { readonly brand: unique symbol }
>()("ResourceInvalidParams", { message: Schema.String }) {}

export interface McpStaticResourceEntry {
  readonly uri: string;
  readonly name: string;
  readonly description: string;
  readonly mimeType: string;
}

export interface McpResourceTemplateEntry {
  readonly uriTemplate: string;
  readonly name: string;
  readonly description: string;
  readonly mimeType: string;
}

type McpResourceContent =
  | { readonly uri: string; readonly mimeType: string; readonly text: string }
  | { readonly uri: string; readonly mimeType: string; readonly blob: string };

const RESOURCE_METADATA: Readonly<
  Record<string, { readonly name: string; readonly description: string }>
> = {
  "kvitbit://workspace": {
    name: "Workspace",
    description:
      "Current Workspace profile, Issuing Entity, Tax Regime, bank accounts, and defaults.",
  },
  "kvitbit://templates": {
    name: "Invoice Templates",
    description: "All Invoice Templates and Recurring Schedules in the current Workspace.",
  },
  "kvitbit://price-list": {
    name: "Price List",
    description: "Catalog of Price List Items in the current Workspace.",
  },
  "kvitbit://guide": {
    name: "Kvitbit Guide",
    description:
      "Guide to Czech Tax Regimes, VatTreatment values, document lifecycle, Document Lock, and two-step confirmation.",
  },
  "kvitbit://documents/{documentId}": {
    name: "Document",
    description: "Full JSON view of a single document by DocumentId.",
  },
  "kvitbit://documents/{documentId}/pdf{?template,language}": {
    name: "Document PDF",
    description: "Rendered PDF binary (base64 blob, max 5 MB) for a document.",
  },
  "kvitbit://contacts/{contactId}": {
    name: "Contact",
    description: "Full JSON view of a single Contact by ContactId.",
  },
  "kvitbit://expenses/{expenseId}": {
    name: "Expense",
    description: "Full JSON view of a single Expense by ExpenseId.",
  },
  "kvitbit://expenses/{expenseId}/attachments/{attachmentId}": {
    name: "Expense Attachment",
    description: "Binary attachment (base64 blob, max 5 MB) attached to an Expense.",
  },
};

export const listStaticResources = (caller: MemberCaller): ReadonlyArray<McpStaticResourceEntry> =>
  Arr.map(
    Arr.filter(
      MCP_RESOURCES,
      (r) => r.kind === "static" && (r.action === null || can(caller, r.action)),
    ),
    (r) => {
      const meta = RESOURCE_METADATA[r.uri] ?? { name: r.uri, description: r.uri };
      return {
        uri: r.uri,
        name: meta.name,
        description: meta.description,
        mimeType: r.mimeType,
      };
    },
  );

export const listResourceTemplates = (
  caller: MemberCaller,
): ReadonlyArray<McpResourceTemplateEntry> =>
  Arr.map(
    Arr.filter(
      MCP_RESOURCES,
      (r) => r.kind === "template" && (r.action === null || can(caller, r.action)),
    ),
    (r) => {
      const meta = RESOURCE_METADATA[r.uri] ?? { name: r.uri, description: r.uri };
      return {
        uriTemplate: r.uri,
        name: meta.name,
        description: meta.description,
        mimeType: r.mimeType,
      };
    },
  );

const decodeId = <A>(schema: Schema.Codec<A, string>, raw: string, label: string) =>
  Schema.decodeEffect(schema)(raw).pipe(
    Effect.mapError(() => ResourceInvalidParams.make({ message: `Invalid ${label}: ${raw}` })),
  );

const collectBoundedBytes = Effect.fn("collectMcpResourceBytes")(function* <E>(
  stream: Stream.Stream<Uint8Array, E>,
  maxBytes: number,
) {
  const chunks = yield* Stream.runCollect(stream);
  let total = 0;
  for (const chunk of chunks) {
    total += chunk.byteLength;
    if (total > maxBytes) {
      return yield* Invalid.make({
        issues: [{ path: ["uri"], code: "attachment.too_large" }],
      });
    }
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
});

const encodeWorkspace = makeResourceEncoder(WorkspaceView);
const encodeTemplates = makeResourceEncoder(Schema.Array(TemplateView));
const encodePriceList = makeResourceEncoder(Schema.Array(PriceListItemView));
const encodeDocument = makeResourceEncoder(DocumentView);
const encodeContact = makeResourceEncoder(ContactView);
const encodeExpense = makeResourceEncoder(ExpenseView);

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Json));
const jsonContent = (uri: string, encoded: Schema.Json) =>
  encodeJson(encoded).pipe(
    Effect.map((text) => ({ uri, mimeType: "application/json", text })),
    Effect.orDie,
  );

export type McpResourceServices =
  | Workspaces
  | Templates
  | PriceList
  | Documents
  | Contacts
  | Expenses;

const readWorkspaceResource = Effect.fnUntraced(function* (uri: string, caller: MemberCaller) {
  const ws = yield* Workspaces;
  const view = yield* ws.current(caller);
  const encoded = yield* encodeWorkspace(jsonizeOpenValue(view));
  return [yield* jsonContent(uri, encoded)];
});

const readTemplatesResource = Effect.fnUntraced(function* (uri: string, caller: MemberCaller) {
  const templates = yield* Templates;
  const items = yield* templates.list(caller);
  const encoded = yield* encodeTemplates(Arr.map(items, jsonizeOpenValue));
  return [yield* jsonContent(uri, encoded)];
});

const readPriceListResource = Effect.fnUntraced(function* (uri: string, caller: MemberCaller) {
  const priceList = yield* PriceList;
  const items = yield* priceList.list(caller);
  const encoded = yield* encodePriceList(Arr.map(items, jsonizeOpenValue));
  return [yield* jsonContent(uri, encoded)];
});

const readDocumentResource = Effect.fnUntraced(function* (
  uri: string,
  caller: MemberCaller,
  documentId: string,
) {
  const docId = yield* decodeId(DocumentId, documentId, "documentId");
  const documents = yield* Documents;
  const doc = yield* documents.get(caller, docId);
  const encoded = yield* encodeDocument(prepareDocumentView(doc));
  return [yield* jsonContent(uri, encoded)];
});

const readDocumentPdfResource = Effect.fnUntraced(function* (
  uri: string,
  caller: MemberCaller,
  documentId: string,
  search: URLSearchParams,
) {
  const docId = yield* decodeId(DocumentId, documentId, "documentId");
  const templateParam = search.get("template");
  const languageParam = search.get("language");
  const template =
    templateParam !== null ? yield* decodeId(PdfTemplate, templateParam, "template") : undefined;
  const language =
    languageParam !== null ? yield* decodeId(Locale, languageParam, "language") : undefined;
  const documents = yield* Documents;
  const download = yield* documents.pdf(caller, docId, {
    ...(template !== undefined ? { template } : undefined),
    ...(language !== undefined ? { language } : undefined),
  });
  const bytes = yield* collectBoundedBytes(download.bytes, MCP_RESOURCE_BLOB_MAX_BYTES).pipe(
    Effect.catchTag("BlobUnavailable", () => Unavailable.make({ dependency: "blob_storage" })),
  );
  return [
    {
      uri,
      mimeType: "application/pdf",
      blob: Buffer.from(bytes).toString("base64"),
    },
  ];
});

const readContactResource = Effect.fnUntraced(function* (
  uri: string,
  caller: MemberCaller,
  id: string,
) {
  const contactId = yield* decodeId(ContactId, id, "contactId");
  const contacts = yield* Contacts;
  const contact = yield* contacts.get(caller, contactId);
  const encoded = yield* encodeContact(jsonizeOpenValue(contact));
  return [yield* jsonContent(uri, encoded)];
});

const readExpenseResource = Effect.fnUntraced(function* (
  uri: string,
  caller: MemberCaller,
  id: string,
) {
  const expenseId = yield* decodeId(ExpenseId, id, "expenseId");
  const expenses = yield* Expenses;
  const expense = yield* expenses.get(caller, expenseId);
  const encoded = yield* encodeExpense(jsonizeOpenValue(expense));
  return [yield* jsonContent(uri, encoded)];
});

const readExpenseAttachmentResource = Effect.fnUntraced(function* (
  uri: string,
  caller: MemberCaller,
  expense: string,
  attachment: string,
) {
  const expenseId = yield* decodeId(ExpenseId, expense, "expenseId");
  const attachmentId = yield* decodeId(AttachmentId, attachment, "attachmentId");
  const expenses = yield* Expenses;
  const download = yield* expenses.attachment(caller, expenseId, attachmentId);
  const bytes = yield* collectBoundedBytes(download.bytes, MCP_RESOURCE_BLOB_MAX_BYTES).pipe(
    Effect.catchTag("BlobUnavailable", () => Unavailable.make({ dependency: "blob_storage" })),
  );
  return [
    {
      uri,
      mimeType: download.contentType,
      blob: Buffer.from(bytes).toString("base64"),
    },
  ];
});

const unknownResource = (uri: string) =>
  ResourceInvalidParams.make({ message: `Unknown resource URI: ${uri}` });

const readTemplatedResource = Effect.fnUntraced(function* (uri: string, caller: MemberCaller) {
  const parsed = URL.parse(uri);
  if (parsed === null) return yield* unknownResource(uri);
  if (parsed.protocol !== "kvitbit:") {
    return yield* ResourceInvalidParams.make({ message: `Unsupported resource scheme: ${uri}` });
  }

  const segments = Arr.map(
    Arr.filter(Str.split(parsed.pathname, "/"), (s) => s.length > 0),
    decodeURIComponent,
  );
  const [id = "", subresource, attachment = ""] = segments;
  const host = parsed.hostname;

  if (host === "documents" && segments.length === 2 && subresource === "pdf") {
    return yield* readDocumentPdfResource(uri, caller, id, parsed.searchParams);
  }
  if (parsed.search !== "") return yield* unknownResource(uri);

  if (segments.length === 1) {
    switch (host) {
      case "documents":
        return yield* readDocumentResource(uri, caller, id);
      case "contacts":
        return yield* readContactResource(uri, caller, id);
      case "expenses":
        return yield* readExpenseResource(uri, caller, id);
    }
  }
  if (host === "expenses" && segments.length === 3 && subresource === "attachments") {
    return yield* readExpenseAttachmentResource(uri, caller, id, attachment);
  }
  return yield* unknownResource(uri);
});

export const readResource = Effect.fn("readMcpResource")(function* (
  uri: string,
  caller: MemberCaller,
): Effect.fn.Return<
  ReadonlyArray<McpResourceContent>,
  ResourceInvalidParams | CoreError,
  McpResourceServices
> {
  switch (uri) {
    case "kvitbit://guide":
      return [{ uri, mimeType: "text/markdown", text: guideMarkdown(caller.locale) }];
    case "kvitbit://workspace":
      return yield* readWorkspaceResource(uri, caller);
    case "kvitbit://templates":
      return yield* readTemplatesResource(uri, caller);
    case "kvitbit://price-list":
      return yield* readPriceListResource(uri, caller);
    default:
      return yield* readTemplatedResource(uri, caller);
  }
});
