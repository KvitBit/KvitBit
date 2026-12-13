import { CachePlanner, LocalPersistence } from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

export const exerciseFeedReset = Effect.gen(function* () {
  const persistence = yield* LocalPersistence;
  const storage = yield* persistence.open({
    _tag: "Workspace",
    workspaceId: "reset",
    userId: "user",
  });
  yield* storage.commitCache(CachePlanner.planCheckpoint("head", null, 1));
  yield* storage.commitCache(
    CachePlanner.planList(
      "contacts",
      "all",
      {
        _tag: "Fresh",
        ids: ["c1"],
        revisions: [1],
        tag: "1",
        body: { items: [{ id: "c1" }] },
      },
      1,
    ),
  );
  yield* storage.commitCache(CachePlanner.planRecord("contacts", "c1", 1, { id: "c1" }, 1));
  yield* storage.commitCache(CachePlanner.planRecord("paymentDraft", "d1", 1, { amount: "12" }, 1));
  const contact = yield* storage.readRecord("contacts", "c1");
  const list = yield* storage.readList("contacts", "all");
  yield* storage.resetFeed;
  const kept = yield* storage.readRecord("paymentDraft", "d1");
  const resetContact = yield* storage.readRecord("contacts", "c1");
  const resetList = yield* storage.readList("contacts", "all");
  const checkpoint = yield* storage.readCheckpoint;
  const afterReset = {
    contact: Option.isSome(resetContact),
    list: Option.isSome(resetList),
    checkpoint: Option.isSome(checkpoint),
    draft: Option.getOrThrow(kept).body,
  };
  yield* storage.wipeCache;
  const erased = yield* storage.readRecord("paymentDraft", "d1");
  return {
    before: { contact: Option.isSome(contact), list: Option.isSome(list) },
    afterReset,
    draftAfterWipe: Option.isSome(erased),
  };
});

export const expectedReset = {
  before: { contact: true, list: true },
  afterReset: { contact: false, list: false, checkpoint: false, draft: { amount: "12" } },
  draftAfterWipe: false,
};
