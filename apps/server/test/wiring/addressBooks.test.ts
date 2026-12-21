import { expect, test } from "bun:test";
import * as Carddav from "@kvitbit/adapters/carddav";
import { WorkspaceId } from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import { bindRemoteAddressBook } from "../../src/wiring/addressBooks";

const book = {
  kind: "carddav",
  url: "https://dav.example.test/books/1/",
  basic: null,
  timeout: "interactive",
} as const;

const failing = (error: Carddav.CarddavError): Carddav.CarddavClientService => ({
  probe: () => Effect.fail(error),
  list: () => Effect.fail(error),
  fetchCard: () => Effect.fail(error),
});

const run = <A, E>(effect: Effect.Effect<A, E>) => effect.pipe(Effect.flip, Effect.runPromise);

test("adapter refusals and outages surface directly as domain CarddavError values", async () => {
  const refused = Carddav.CarddavRefused.make({ detail: "denied address" }).pipe(
    failing,
    bindRemoteAddressBook,
  );
  const down = Carddav.CarddavUnavailable.make({ reason: "credentials", detail: "401" }).pipe(
    failing,
    bindRemoteAddressBook,
  );
  const ws = WorkspaceId.make("01890000-0000-7000-8000-000000000001");

  const r = await run(refused.probe(book));
  expect(r._tag).toBe("CarddavRefused");
  expect(r).toMatchObject({ detail: "denied address" });

  const listed = await run(down.list(ws, "book", book));
  expect(listed).toMatchObject({
    _tag: "CarddavUnavailable",
    reason: "credentials",
    detail: "401",
  });

  const fetched = await run(down.fetchCard(book, { href: "/a.vcf", uid: "a", etag: null }));
  expect(fetched._tag).toBe("CarddavUnavailable");
});
