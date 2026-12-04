import type { AddressBookView } from "@kvitbit/api-contract";
import * as Str from "effect/String";

export interface AddressBookDraft {
  readonly name: string;
  readonly kind: AddressBookView["kind"];
  readonly url: string;
  readonly username: string;
  readonly password: string;
  readonly clearCredentials: boolean;
}

export const emptyAddressBookDraft: AddressBookDraft = {
  name: "",
  kind: "carddav",
  url: "",
  username: "",
  password: "",
  clearCredentials: false,
};

export function addressBookPayload(draft: AddressBookDraft) {
  const name = Str.trim(draft.name);
  const url = Str.trim(draft.url);
  if (
    Str.isEmpty(name) ||
    Str.isEmpty(url) ||
    (draft.password !== "" && draft.username === "" && !draft.clearCredentials)
  )
    return;

  const fields = { name, url, kind: draft.kind };
  if (draft.clearCredentials) return { ...fields, credentials: null };
  if (draft.username !== "") {
    return { ...fields, credentials: { username: draft.username, password: draft.password } };
  }
  return fields;
}

export function addressBookDraftChanged({
  initial,
  draft,
}: {
  readonly initial: AddressBookDraft;
  readonly draft: AddressBookDraft;
}) {
  return (
    initial.name !== draft.name ||
    initial.url !== draft.url ||
    initial.kind !== draft.kind ||
    initial.username !== draft.username ||
    initial.password !== draft.password ||
    initial.clearCredentials !== draft.clearCredentials
  );
}
