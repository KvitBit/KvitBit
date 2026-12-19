import { describe, expect, test } from "bun:test";
import { Contacts, Invalid } from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { ContactsTestLayer } from "../../../src/modules/contacts";
import { member, runTest, withoutStackTrace } from "../../helpers";
import { ACME_ICO, CEZ_ICO, registry, successOf } from "./harness";

describe("Contacts.search ico filter", () => {
  test("matches exact normalized IČO and binds pagination cursor to the ico filter", async () => {
    const owner = member("owner");
    const result = await runTest(
      owner,
      Effect.gen(function* () {
        const contacts = yield* Contacts;
        const acme = yield* contacts.fromIco(owner, ACME_ICO);
        yield* contacts.fromIco(owner, CEZ_ICO);
        const exact = yield* contacts.search(owner, { ico: `  ${ACME_ICO}  ` });
        const none = yield* contacts.search(owner, { ico: "00000000" });
        const firstPage = yield* contacts.search(owner, { limit: 1 });
        const mismatch =
          firstPage.nextCursor === null
            ? null
            : yield* Effect.exit(
                contacts.search(owner, { ico: ACME_ICO, cursor: firstPage.nextCursor }),
              );
        return { acme, exact, none, mismatch };
      }).pipe(Effect.provide(ContactsTestLayer)),
      { registry },
    ).then(successOf);

    expect(result.exact.items).toHaveLength(1);
    expect(result.exact.items[0]?.["id"]).toBe(result.acme["id"]);
    expect(result.none.items).toEqual([]);
    expect(result.mismatch?.pipe(withoutStackTrace)).toEqual(
      Exit.fail(Invalid.make({ issues: [{ path: ["cursor"], code: "page.cursor_mismatch" }] })),
    );
  });
});
