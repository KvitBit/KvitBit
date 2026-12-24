/** Decisions and files that arrive around a worker step leave nothing stuck or lost (I1, I7, I9). */
import { expect, test } from "bun:test";
import { FixtureRates } from "@kvitbit/core/testing";
import { CurrencyCode, IsoDate } from "@kvitbit/domain/contract";
import { SecretBox } from "@kvitbit/domain/ports";
import * as BigDecimal from "effect/BigDecimal";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as Str from "effect/String";
import {
  ACME,
  drain,
  invoices,
  issue,
  issueTags,
  runSessions,
  step,
  subject,
  subjects,
  world,
} from "./support";

const T = 30_000;
const ACME_ROW = subject({ id: "1", name: "Acme s.r.o.", ico: "25596641" });

test(
  "I1: rows a new file adds under a skipped contact are skipped, as the preview says",
  () =>
    runSessions(
      Effect.gen(function* () {
        const { imported, resolve, sessions, caller, view, count } = yield* world;
        const whole = invoices(
          { id: "10", number: "A-1" },
          {
            id: "11",
            number: "A-2",
            subject: "2",
            payments: [{ id: "1", on: "2025-05-12", amount: "10" }],
          },
        );
        const cut = { ...whole, content: Str.split("<id>11</id>")(whole.content)[0] };
        const held = yield* imported(
          subjects(ACME_ROW, subject({ id: "2", name: "", ico: "27074358" })),
          cut,
        );
        expect(issueTags(held)).toContain("UnreadableFile");
        const next = yield* resolve(held.id, [{ _tag: "Skip", key: "contact:2" }]);
        const at = {
          fileId: issue({ view: next, tag: "UnreadableFile" }).fileId,
          revision: next.revision,
          file: whole,
        };
        const preview = yield* sessions.previewFile(caller, held.id, at);
        expect(preview).toMatchObject({
          problem: null,
          ready: [],
          alreadyImported: [{ number: "A-1" }],
          onHold: [],
          skipped: [{ number: "A-2" }, { kind: "payment" }],
        });
        yield* sessions.replaceFile(caller, held.id, at);
        yield* drain();
        const done = yield* view(held.id);
        expect(done).toMatchObject({
          state: "completed",
          counts: { document: { added: 1, skipped: 1 }, payment: { skipped: 1 } },
        });
        const documentsCount = yield* count("documents");
        expect(documentsCount).toBe(1);
      }),
    ),
  T,
);

for (const [tag, outcome] of [
  ["ImportSeparately", "added"],
  ["Skip", "skipped"],
] as const)
  test(
    `I1: a payment held after ${tag} was judged follows its invoice`,
    () =>
      runSessions(
        Effect.gen(function* () {
          const { imported, sessions, caller, sql, view } = yield* world;
          yield* imported(ACME, invoices({ id: "10", number: "A-1" }));
          const held = yield* imported(
            ACME,
            invoices({
              id: "11",
              number: "A-2",
              payments: [{ id: "1", on: "2025-05-12", amount: "10" }],
            }),
          );
          expect(issueTags(held)).toEqual(["PossibleDuplicate"]);
          yield* sessions.resolve(caller, held.id, {
            revision: held.revision,
            resolutions: [{ _tag: tag, key: "document:11" }],
          });
          // A worker that read the invoice before the decision settles its payment as blocked.
          yield* sql`update import_session_items set outcome='held',issue=null
 where session_id=${held.id} and kind='payment'`;
          yield* drain();
          const done = yield* view(held.id);
          expect(done).toMatchObject({
            state: "completed",
            counts: { document: { [outcome]: 1 }, payment: { [outcome]: 1 } },
          });
        }),
      ),
    T,
  );

test(
  "I9: a file replaced while the worker plans keeps all of its rows",
  () =>
    runSessions(
      Effect.gen(function* () {
        const { start, sessions, caller, view, count } = yield* world;
        const { id, revision, files } = yield* start([ACME, invoices({ id: "10", number: "A-1" })]);
        const fileId = files[1]?.id ?? "";
        const file = invoices(
          { id: "10", number: "A-1" },
          { id: "11", number: "A-2" },
          { id: "12", number: "A-3" },
        );
        const box = yield* SecretBox;
        const isReplaced = yield* Ref.make(false);
        // The worker has read the rows and is opening the old files when the new one is saved.
        yield* step().pipe(
          Effect.provideService(SecretBox, {
            ...box,
            open: (aad, sealed) =>
              Effect.gen(function* () {
                const content = yield* box.open(aad, sealed);
                if (!(yield* Ref.getAndSet(isReplaced, true)))
                  yield* sessions
                    .replaceFile(caller, id, { fileId, revision, file })
                    .pipe(Effect.orDie);
                return content;
              }),
          }),
        );
        yield* drain();
        const done = yield* view(id);
        expect(done).toMatchObject({ state: "completed", counts: { document: { added: 3 } } });
        const documentsCount = yield* count("documents");
        expect(documentsCount).toBe(3);
      }),
    ),
  T,
);

test(
  "a save being checked stays named after a quiet session gets a new worker",
  () =>
    runSessions(
      Effect.gen(function* () {
        const { start, view, sql } = yield* world;
        const { id } = yield* start([ACME, invoices({ id: "10", number: "A-1" })]);
        yield* sql`update import_session_items set outcome='saving' where key='document:10'`;
        yield* sql`update import_sessions set state='checking',checked_at=now(),
 active_at=now()-interval '10 minutes' where id=${id}`;
        const woken = yield* view(id);
        expect(woken).toMatchObject({
          state: "checking",
          checking: { item: { key: "document:10", number: "A-1" } },
        });
        const again = yield* view(id);
        expect(again.checking).toEqual(woken.checking);
      }),
    ),
  T,
);

test(
  "I1: an exchange-rate outage hides one comparison, not the session or a saved decision",
  () =>
    runSessions(
      Effect.gen(function* () {
        const { imported, sessions, caller, view } = yield* world;
        const rates = yield* FixtureRates;
        const fixing = (day: string) => ({
          fixingDate: IsoDate.make(day),
          sequence: 1,
          rates: [
            {
              code: CurrencyCode.make("EUR"),
              quantity: 1,
              rate: BigDecimal.fromStringUnsafe("25"),
            },
          ],
        });
        yield* Ref.set(rates.fixings, [fixing("2025-05-09"), fixing("2025-06-09")]);
        yield* imported(
          ACME,
          invoices({ id: "10", number: "A-1", currency: "EUR" }, { id: "11", number: "A-2" }),
        );
        const held = yield* imported(
          ACME,
          invoices(
            {
              id: "20",
              number: "A-1",
              currency: "EUR",
              issuedOn: "2025-06-10",
              dueOn: "2025-06-24",
            },
            { id: "21", number: "A-2", issuedOn: "2025-06-10", dueOn: "2025-06-24" },
          ),
        );
        expect(issueTags(held)).toEqual(["NumberTaken", "NumberTaken"]);

        yield* Ref.set(rates.unavailable, true);
        const dark = yield* view(held.id);
        expect(issueTags(dark)).toEqual(["Unsupported", "NumberTaken"]);
        expect(issue({ view: dark, tag: "Unsupported" }).reason).toBe("import.rates_unavailable");
        const skipped = yield* sessions.resolve(caller, held.id, {
          revision: dark.revision,
          resolutions: [{ _tag: "Skip", key: "document:21" }],
        });
        expect(issueTags(skipped)).toEqual(["Unsupported"]);

        yield* Ref.set(rates.unavailable, false);
        const back = yield* view(held.id);
        expect(issueTags(back)).toEqual(["NumberTaken"]);
      }),
    ),
  T,
);
