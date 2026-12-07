/** `kvitbit contacts list|get|create|from-ico|update|archive`. */
import { ContactRole, FromIcoInput } from "@kvitbit/api-contract";
import { ContactId, ContactInput, ContactView, Page } from "@kvitbit/domain/contract";
import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import type * as Schema from "effect/Schema";
import { decodeId } from "../api";
import { usageError } from "../errors";
import { decodeFlags, decodeInput, readOptionalJson } from "../input";
import { isJsonObject } from "../output";
import {
  idArgument,
  idempotencyHeaders,
  idempotencyKeyFlag,
  ifMatchFlag,
  ifMatchHeaders,
  inputFlag,
  inWorkspace,
  pageFlags,
  pageQuery,
} from "./common";

const contactId = decodeId(ContactId);
const contactArgument = idArgument("Contact id");
const kindFlag = Flag.Literals("kind", ContactRole.literals).pipe(
  Flag.withDescription("customer or supplier"),
  Flag.optional,
);

const text = (name: string, description: string) =>
  Flag.String(name).pipe(Flag.withDescription(description), Flag.optional);

/** Field flags; each one overrides the same field from `--input`. */
const fieldFlags = {
  name: text("name", "Name"),
  ico: text("ico", "IČO (company id)"),
  dic: text("dic", "DIČ (VAT id)"),
  email: text("email", "Billing email"),
  phone: text("phone", "Phone"),
  street: text("street", "Street and number"),
  city: text("city", "City"),
  postalCode: text("postal-code", "Postal code"),
  country: text("country", "ISO country code, e.g. CZ"),
  kind: kindFlag,
  input: inputFlag.pipe(Flag.optional),
};
interface FieldFlags {
  readonly name: Option.Option<string>;
  readonly ico: Option.Option<string>;
  readonly dic: Option.Option<string>;
  readonly email: Option.Option<string>;
  readonly phone: Option.Option<string>;
  readonly street: Option.Option<string>;
  readonly city: Option.Option<string>;
  readonly postalCode: Option.Option<string>;
  readonly country: Option.Option<string>;
  readonly kind: Option.Option<ContactRole>;
  readonly input: Option.Option<string>;
}

const defined = (
  record: Readonly<Record<string, Option.Option<Schema.Json>>>,
): Readonly<Record<string, Schema.Json>> => Rec.getSomes(record);

/** `--input` with the field flags laid over it, as a ContactInput. */
const contactPayload = Effect.fn("cli.contacts.payload")(function* (flags: FieldFlags) {
  const base = yield* readOptionalJson(flags.input);
  if (!isJsonObject(base)) return yield* usageError("--input must be a JSON object.");
  const address = defined({
    street: flags.street,
    city: flags.city,
    postalCode: flags.postalCode,
    country: flags.country,
  });
  const { address: given } = base;
  const baseAddress: Schema.JsonObject = isJsonObject(given) ? given : {};
  const payload = {
    ...base,
    ...defined({
      name: flags.name,
      ico: flags.ico,
      dic: flags.dic,
      phone: flags.phone,
      roles: Option.map(flags.kind, (kind): Schema.Json => [kind]),
      billingEmails: Option.map(flags.email, (email): Schema.Json => [email]),
      address: Rec.isEmptyRecord(address)
        ? Option.none()
        : Option.some({ ...baseAddress, ...address }),
    }),
  };
  return yield* decodeInput(ContactInput)(payload);
});

const list = Command.make(
  "list",
  {
    search: text("search", "Match name, IČO, DIČ or billing email"),
    kind: kindFlag,
    ...pageFlags,
  },
  Effect.fn("cli.contacts.list")(function* (flags) {
    const { print, client, workspaceId } = yield* inWorkspace();
    const paging = yield* pageQuery(flags);
    const page = yield* client.contacts.search({
      params: { workspaceId },
      query: {
        text: Option.getOrUndefined(flags.search),
        role: Option.getOrUndefined(flags.kind),
        ...paging,
      },
    });
    yield* print.value(Page(ContactView))(page);
  }),
).pipe(Command.withDescription("List contacts, sorted by name."));

const get = Command.make(
  "get",
  { id: contactArgument },
  Effect.fn("cli.contacts.get")(function* ({ id }) {
    const { print, client, workspaceId } = yield* inWorkspace();
    const decoded = yield* contactId(id);
    const contact = yield* client.contacts.get({ params: { workspaceId, contactId: decoded } });
    yield* print.value(ContactView)(contact);
  }),
).pipe(Command.withDescription("Show a contact."));

const create = Command.make(
  "create",
  { ...fieldFlags, idempotencyKey: idempotencyKeyFlag },
  Effect.fn("cli.contacts.create")(function* (flags) {
    const { print, client, workspaceId } = yield* inWorkspace();
    const headers = yield* idempotencyHeaders(flags.idempotencyKey);
    const payload = yield* contactPayload(flags);
    const contact = yield* client.contacts.create({
      params: { workspaceId },
      headers,
      payload,
    });
    yield* print.value(ContactView)(contact);
  }),
).pipe(Command.withDescription("Create a contact from field flags, --input, or both."));

const fromIco = Command.make(
  "from-ico",
  { ico: Argument.String("ico").pipe(Argument.withDescription("Company IČO")), kind: kindFlag },
  Effect.fn("cli.contacts.fromIco")(function* ({ ico, kind }) {
    const { print, client, workspaceId } = yield* inWorkspace();
    const payload = yield* decodeFlags(FromIcoInput)(
      Rec.getSomes<string, Schema.Json>({ ico: Option.some(ico), role: kind }),
    );
    const contact = yield* client.contacts.fromIco({ params: { workspaceId }, payload });
    yield* print.value(ContactView)(contact);
  }),
).pipe(
  Command.withDescription(
    "Create a contact from the ARES registry, or refresh the one with this IČO.",
  ),
);

const update = Command.make(
  "update",
  { id: contactArgument, ifMatch: ifMatchFlag, ...fieldFlags },
  Effect.fn("cli.contacts.update")(function* (flags) {
    const { print, client, workspaceId } = yield* inWorkspace();
    const contactIdValue = yield* contactId(flags.id);
    const headers = yield* ifMatchHeaders(flags.ifMatch);
    const payload = yield* contactPayload(flags);
    const contact = yield* client.contacts.update({
      params: { workspaceId, contactId: contactIdValue },
      headers,
      payload,
    });
    yield* print.value(ContactView)(contact);
  }),
).pipe(
  Command.withDescription(
    "Update a contact. Fields you leave out keep their value. --if-match takes the revision from `contacts get`.",
  ),
);

const archive = Command.make(
  "archive",
  { id: contactArgument },
  Effect.fn("cli.contacts.archive")(function* ({ id }) {
    const { print, client, workspaceId } = yield* inWorkspace();
    const decoded = yield* contactId(id);
    yield* client.contacts.archive({ params: { workspaceId, contactId: decoded } });
    yield* print.done({ id: decoded, archived: true }, `Archived contact ${decoded}`);
  }),
).pipe(Command.withDescription("Archive a contact."));

export const contacts = Command.make("contacts").pipe(
  Command.withDescription("Manage contacts (customers and suppliers)."),
  Command.withSubcommands([list, get, create, fromIco, update, archive]),
);
