import { expect, test } from "bun:test";
import { addressBookPayload, emptyAddressBookDraft } from "./address-book-draft";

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
