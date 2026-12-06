import {
  type DeliveryPurpose,
  type EmailText,
  type Locale,
  renderEmailCopy,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Str from "effect/String";
import type { StoreUnavailable } from "../../../store/CoreStore";
import { ShareLinkKeys } from "../../sharelinks/ports";
import { ShareLinksRepo } from "../../sharelinks/repo";
import { deriveToken } from "../../sharelinks/token";
import { outstandingOf } from "../credit";
import type { DocumentRecord } from "../record";
import { DocumentsRepo } from "../repo";
import type { DeliveryRecord } from "./record";

interface DeliveryCopyInput {
  readonly purpose: DeliveryPurpose;
  readonly template?: EmailText | undefined;
  readonly language: Locale;
  readonly subject: string;
}

type EmailCopySnapshot = Pick<DeliveryRecord, "subject" | "body" | "linkSnapshot">;

const LINK_PLACEHOLDER = "{link}";

const activeLink = Effect.fnUntraced(function* (record: DocumentRecord) {
  const keys = yield* ShareLinkKeys;
  const active = yield* (yield* ShareLinksRepo).activeFor(record.workspaceId, record.id);
  return Option.filter(active, (link) => link.keyVersion === keys.version);
});

const reminderAmount = Effect.fnUntraced(function* (record: DocumentRecord) {
  const ids = Arr.filterMap(record.links, (link) =>
    link.relation === "corrected_by" ? Result.succeed(link.id) : Result.failVoid,
  );
  const credits =
    ids.length === 0 ? [] : yield* (yield* DocumentsRepo).getMany(record.workspaceId, ids);
  return outstandingOf(record, credits);
});

export const deliveryEmailCopy = Effect.fn("deliveryEmailCopy")(function* (
  record: DocumentRecord,
  { purpose, template, language, subject }: DeliveryCopyInput,
  includeShareLink: boolean,
): Effect.fn.Return<
  EmailCopySnapshot,
  StoreUnavailable,
  DocumentsRepo | ShareLinksRepo | ShareLinkKeys
> {
  const customSubject = template?.subject ?? "";
  const customBody = template?.body ?? "";
  if (customSubject === "" && customBody === "") return { subject, body: null };
  const amount = yield* emailAmount(record, purpose, language, `${customSubject}\n${customBody}`);
  const render = renderEmailCopy({
    number: record.number ?? "",
    amount,
    dueOn: record.dueOn,
    link: "",
    issuer: record.issuer.name,
    contact: record.contact.name,
  });
  const rendered = render({ subject: customSubject, body: customBody });
  const copy = {
    subject: Str.trim(rendered.subject) || subject,
    body: customBody === "" ? null : rendered.body,
  };
  if (!includeShareLink) return copy;
  const linkSnapshot = yield* snapshotLink(record, render, customSubject, customBody);
  return linkSnapshot === null ? copy : { ...copy, linkSnapshot };
});

const emailAmount = Effect.fnUntraced(function* (
  record: DocumentRecord,
  purpose: DeliveryPurpose,
  language: Locale,
  template: string,
) {
  const gross = record.totals.gross;
  const usesAmount = Str.includes("{amount}")(template);
  const decimal = BigDecimal.format(
    purpose === "reminder" && usesAmount ? yield* reminderAmount(record) : gross.amount,
  );
  return `${language === "cs" ? Str.replace(".", ",")(decimal) : decimal} ${gross.currency}`;
});

const snapshotLink = Effect.fnUntraced(function* (
  record: DocumentRecord,
  render: ReturnType<typeof renderEmailCopy>,
  subject: string,
  body: string,
) {
  const hasLink = Str.includes(LINK_PLACEHOLDER);
  if (!(hasLink(subject) || hasLink(body))) return null;
  const link = yield* activeLink(record);
  if (Option.isNone(link)) return null;
  return {
    id: link.value.id,
    keyVersion: link.value.keyVersion,
    subjectParts: Arr.map(
      Str.split(LINK_PLACEHOLDER)(subject),
      (part) => render({ subject: part, body: "" }).subject,
    ),
    bodyParts: Arr.map(
      Str.split(LINK_PLACEHOLDER)(body),
      (part) => render({ subject: "", body: part }).body,
    ),
  };
});

/** The reference is frozen at enqueue, and key rotation keeps the old capability invalid. */
export const resolveEmailCopy = Effect.fn("resolveEmailCopy")(function* ({
  subject,
  body,
  linkSnapshot,
}: EmailCopySnapshot) {
  const copy = { subject, body: body ?? null };
  if (linkSnapshot === null || linkSnapshot === undefined) return copy;
  const keys = yield* ShareLinkKeys;
  if (keys.version !== linkSnapshot.keyVersion) return copy;
  const token = yield* deriveToken(linkSnapshot.id, keys.version, keys.secret);
  const url = keys.pageUrl(token);
  return {
    subject: Str.trim(Arr.join(linkSnapshot.subjectParts, url)) || subject,
    body: copy.body === null ? null : Arr.join(linkSnapshot.bodyParts, url),
  };
});
