/** `kvitbit contacts list|get|create|from-ico|update|archive`. */
import { CLI_GROUPS, type CliFlagSpec, ContactRole, FromIcoInput } from "@kvitbit/api-contract";
import { ContactId, ContactInput, ContactView, Page } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import { decodeId } from "../api";
import { usageError } from "../errors";
import { decodeFlags, decodeInput, readOptionalJson } from "../input";
import { isJsonObject } from "../output";
import { textArgument, textFlag } from "../spec";
import {
  idempotencyHeaders,
  idempotencyKeyFlag,
  ifMatchFlag,
  ifMatchHeaders,
  inputFlag,
  inWorkspace,
  pageFlags,
  pageQuery,
} from "./common";

const spec = CLI_GROUPS.contacts.commands;
const contactId = decodeId(ContactId);
const contactArgument = textArgument(spec.get.args.id);
const singleKindFlag = Flag.Literals(spec.list.flags.kind.name, ContactRole.literals).pipe(
  Flag.withDescription(spec.list.flags.kind.description),
  Flag.optional,
);
const repeatableKindFlag = Flag.Literals(spec.list.flags.kind.name, ContactRole.literals).pipe(
  Flag.withDescription(spec.list.flags.kind.description),
  Flag.atLeast(1),
  Flag.optional,
);

const text = (flag: CliFlagSpec) => textFlag(flag).pipe(Flag.optional);
const repeatableText = (flag: CliFlagSpec) => textFlag(flag).pipe(Flag.atLeast(1), Flag.optional);

/** Field flags; scalar flags override `--input`, repeatable flags merge into `--input` arrays. */
const fields = spec.create.flags;
const fieldFlags = {
  name: text(fields.name),
  ico: text(fields.ico),
  dic: text(fields.dic),
  email: repeatableText(fields.email),
  phone: text(fields.phone),
  street: text(fields.street),
  city: text(fields.city),
  postalCode: text(fields.postalCode),
  country: text(fields.country),
  kind: repeatableKindFlag,
  input: inputFlag.pipe(Flag.optional),
};
interface FieldFlags {
  readonly name: Option.Option<string>;
  readonly ico: Option.Option<string>;
  readonly dic: Option.Option<string>;
  readonly email: Option.Option<ReadonlyArray<string>>;
  readonly phone: Option.Option<string>;
  readonly street: Option.Option<string>;
  readonly city: Option.Option<string>;
  readonly postalCode: Option.Option<string>;
  readonly country: Option.Option<string>;
  readonly kind: Option.Option<ReadonlyArray<ContactRole>>;
  readonly input: Option.Option<string>;
}

const defined = (
  record: Readonly<Record<string, Option.Option<Schema.Json>>>,
): Readonly<Record<string, Schema.Json>> => Rec.getSomes(record);

const isStringArray = Schema.is(Schema.Array(Schema.String));

/** Preserves existing array entries from `--input` and appends repeatable flag values, deduped. */
const mergeArrayField = Effect.fn("cli.contacts.mergeArrayField")(function* (
  field: string,
  existing: Schema.Json | undefined,
  values: Option.Option<ReadonlyArray<string>>,
) {
  if (Option.isNone(values)) return Option.none<Schema.Json>();
  if (existing === undefined) return Option.some<Schema.Json>(Arr.dedupe(values.value));
  if (!isStringArray(existing)) {
    return yield* usageError(`--input field "${field}" must be an array of strings.`);
  }
  return Option.some<Schema.Json>(Arr.dedupe(Arr.appendAll(existing, values.value)));
});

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
  const { address: given, roles: givenRoles, billingEmails: givenEmails } = base;
  const baseAddress: Schema.JsonObject = isJsonObject(given) ? given : {};
  const roles = yield* mergeArrayField("roles", givenRoles, flags.kind);
  const billingEmails = yield* mergeArrayField("billingEmails", givenEmails, flags.email);
  const payload = {
    ...base,
    ...defined({
      name: flags.name,
      ico: flags.ico,
      dic: flags.dic,
      phone: flags.phone,
      roles,
      billingEmails,
      address: Rec.isEmptyRecord(address)
        ? Option.none()
        : Option.some({ ...baseAddress, ...address }),
    }),
  };
  return yield* decodeInput(ContactInput)(payload);
});

const list = Command.make(
  spec.list.name,
  {
    search: text(spec.list.flags.search),
    kind: singleKindFlag,
    ...pageFlags,
  },
  Effect.fn("cli.contacts.list")(function* (flags) {
    const { print, client, workspaceId } = yield* inWorkspace();
    const paging = yield* pageQuery(flags);
    const page = yield* client.contacts.search({
      params: { workspaceId },
      headers: {},
      query: {
        text: Option.getOrUndefined(flags.search),
        role: Option.getOrUndefined(flags.kind),
        ...paging,
      },
    });
    yield* print.value(Page(ContactView))(page);
  }),
).pipe(Command.withDescription(spec.list.description));

const get = Command.make(
  spec.get.name,
  { id: contactArgument },
  Effect.fn("cli.contacts.get")(function* ({ id }) {
    const { print, client, workspaceId } = yield* inWorkspace();
    const decoded = yield* contactId(id);
    const contact = yield* client.contacts.get({ params: { workspaceId, contactId: decoded } });
    yield* print.value(ContactView)(contact);
  }),
).pipe(Command.withDescription(spec.get.description));

const create = Command.make(
  spec.create.name,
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
).pipe(Command.withDescription(spec.create.description));

const fromIco = Command.make(
  spec.fromIco.name,
  { ico: textArgument(spec.fromIco.args.ico), kind: singleKindFlag },
  Effect.fn("cli.contacts.fromIco")(function* ({ ico, kind }) {
    const { print, client, workspaceId } = yield* inWorkspace();
    const payload = yield* decodeFlags(FromIcoInput)(
      Rec.getSomes<string, Schema.Json>({ ico: Option.some(ico), role: kind }),
    );
    const contact = yield* client.contacts.fromIco({ params: { workspaceId }, payload });
    yield* print.value(ContactView)(contact);
  }),
).pipe(Command.withDescription(spec.fromIco.description));

const update = Command.make(
  spec.update.name,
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
).pipe(Command.withDescription(spec.update.description));

const archive = Command.make(
  spec.archive.name,
  { id: contactArgument },
  Effect.fn("cli.contacts.archive")(function* ({ id }) {
    const { print, client, workspaceId } = yield* inWorkspace();
    const decoded = yield* contactId(id);
    yield* client.contacts.archive({ params: { workspaceId, contactId: decoded } });
    yield* print.done({ id: decoded, archived: true }, `Archived contact ${decoded}`);
  }),
).pipe(Command.withDescription(spec.archive.description));

export const contacts = Command.make(CLI_GROUPS.contacts.name).pipe(
  Command.withDescription(CLI_GROUPS.contacts.description),
  Command.withSubcommands([list, get, create, fromIco, update, archive]),
);
