import { expect, test } from "bun:test";
import {
  Conflict,
  type CoreError,
  Forbidden,
  Invalid,
  NotFound,
  Unavailable,
} from "@kvitbit/domain/contract";
import * as Cause from "effect/Cause";
import * as Rec from "effect/Record";
import { classify, failureOf } from "../../src/imports/evidence";

const cases = {
  Conflict: [Conflict.make({ reason: "duplicate" }), "duplicate"],
  Invalid: [
    Invalid.make({ issues: [{ code: "ico.checksum", path: ["private"] }] }),
    "ico.checksum",
  ],
  Forbidden: [Forbidden.make({ action: "contact.read" }), "forbidden"],
  NotFound: [NotFound.make({ entity: "Document", id: "private" }), "not_found"],
  Unavailable: [Unavailable.make({ dependency: "exchange_rates" }), "exchange_rates"],
} satisfies Record<CoreError["_tag"], [CoreError, string]>;
test("diagnostics project every core failure onto a bounded reason", () => {
  for (const [error, reason] of Rec.values(cases))
    expect(classify(error)).toEqual({ failureClass: error._tag, reason });
  expect(failureOf(Cause.die("private"))).toEqual({
    failureClass: "Unexpected",
    reason: "unknown",
  });
});
