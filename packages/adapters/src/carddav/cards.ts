/** vCard text to `RemoteCardData` through the Phase 1 codec. */
import * as Arr from "effect/Array";
import * as Result from "effect/Result";
import { parseVCards, type VCardContact } from "../vcard";
import type { RemoteCardData } from "./types";

/** `sha256(FN|first EMAIL|ORG)`, the stable stand-in for a card without UID (design §2). */
export const syntheticUid = (card: {
  readonly fn: string;
  readonly email: string | null;
  readonly org: string | null;
}) =>
  new Bun.CryptoHasher("sha256")
    .update(`${card.fn}|${card.email ?? ""}|${card.org ?? ""}`)
    .digest("hex");

const addressOf = (c: VCardContact): RemoteCardData["address"] =>
  c.street === null && c.city === null && c.postalCode === null && c.country === null
    ? null
    : { street: c.street, city: c.city, postalCode: c.postalCode, country: c.country };

const toRemoteCard =
  (href: string, etag: string | null) =>
  (c: VCardContact): RemoteCardData => ({
    uid: c.uid ?? syntheticUid({ fn: c.name, email: c.emails[0] ?? null, org: c.organization }),
    uidSynthetic: c.uid === null,
    href,
    etag,
    fn: c.name,
    org: c.organization,
    emails: c.emails,
    phone: c.phone,
    note: c.note,
    address: addressOf(c),
    ico: c.ico,
    dic: c.dic,
  });

/** Every card in `source.text`, tagged with the href and ETag it came from. */
export const parseCards = (source: {
  readonly text: string;
  readonly href: string;
  readonly etag: string | null;
}): Result.Result<readonly RemoteCardData[], string> =>
  Result.mapBoth(parseVCards(source.text), {
    onFailure: (error) => `vCard ${error.reason} at line ${error.line}`,
    onSuccess: Arr.map(toRemoteCard(source.href, source.etag)),
  });
