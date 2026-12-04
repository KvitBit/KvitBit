import { expect, test } from "bun:test";
import {
  addressBookDraftChanged,
  addressBookPayload,
  emptyAddressBookDraft,
} from "./address-book-draft";

test("blank credentials preserve existing authentication, and clearing is explicit", () => {
  const draft = { ...emptyAddressBookDraft, name: " Team ", url: " https://example.com/book " };
  expect(addressBookPayload(draft)).toEqual({
    name: "Team",
    url: "https://example.com/book",
    kind: "carddav",
  });
  expect(addressBookPayload({ ...draft, clearCredentials: true })).toMatchObject({
    credentials: null,
  });
  expect(addressBookPayload({ ...draft, password: "example" })).toBeUndefined();
});

test("reselecting the original type or reverting edits leaves a clean draft", () => {
  const initial = { ...emptyAddressBookDraft, name: "Team", kind: "vcf_url" } as const;
  expect(addressBookDraftChanged({ initial, draft: { ...initial } })).toBe(false);
  expect(addressBookDraftChanged({ initial, draft: { ...initial, name: "New name" } })).toBe(true);
  expect(addressBookDraftChanged({ initial, draft: { ...initial, password: "example" } })).toBe(
    true,
  );
});
