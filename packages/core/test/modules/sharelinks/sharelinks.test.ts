import { TestCaller } from "../../helpers/callerContext";
import { withoutStackTrace } from "../../helpers/run";
/** PublicShareLinks (core-ports 4.6) through the service on real layers. */

import { describe, expect, test } from "bun:test";
import type { Caller, DocumentId } from "@kvitbit/domain/contract";
import {
  Conflict,
  Documents,
  Forbidden,
  Invalid,
  NotFound,
  PublicShareLinks,
  ShareToken,
  Unavailable,
  UserId,
  VisitorHash,
} from "@kvitbit/domain/contract";
import { BlobUnavailable } from "@kvitbit/domain/ports";
import { CryptoHasher } from "bun";
import * as EffectArray from "effect/Array";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as EffectString from "effect/String";
import * as TestClock from "effect/testing/TestClock";
import { DocumentDeliveryReads } from "../../../src/modules/documents";
import { NumberingSeries } from "../../../src/modules/numbering";
import {
  deriveToken,
  ShareFixtures,
  ShareLinkKeys,
  ShareLinksRepo,
  ShareLinksRepoMemory,
  ShareLinksTestLayer,
  ShareVisitorDevice,
  ShareWorkspaces,
  shareLinkKeysTest,
  tokenVersion,
} from "../../../src/modules/sharelinks";
import { CoreStore, StoreUnavailable } from "../../../src/store/CoreStore";
import {
  MemoryTables,
  member,
  shareVisitor,
  system,
  WORKSPACE_B,
  WORKSPACE_A as WS,
} from "../../helpers";
import type { Services } from "../documents/fixtures";
import { as, invoiceInput, scenario, str } from "../documents/fixtures";

const V1_SHARE_URL = /^https:\/\/share\.test\/s\/v1\.[A-Za-z0-9_-]{43}$/;
const TOKEN_HASH = /^[0-9a-f]{64}$/;
const V2_TOKEN = /^v2\./;
const PDF_PATH = /\/pdf$/;
const OTHER_USER = UserId.make("01900000-0000-7000-8000-00000000c009");
const tokenNotFound = (token: ShareToken) =>
  NotFound.make({
    entity: "ShareLink",
    id: CryptoHasher.hash("sha256", token, "hex"),
  });

const ok = <A, E>(exit: Exit.Exit<A, E>): A => {
  if (Exit.isFailure(exit)) throw new Error(`expected success, got ${Cause.pretty(exit.cause)}`);
  return exit.value;
};

type ShareServices = Services | Layer.Success<typeof ShareLinksTestLayer>;

const setup = Effect.flatMap(CoreStore, (store) =>
  store.transaction(
    Effect.flatMap(NumberingSeries, (n) =>
      n.ensureDefaults(WS, ["invoice", "proforma", "credit_note"]),
    ),
  ),
);

/** Runs `body` as `caller` (default owner) over ShareLinksTestLayer + DocumentsTestLayer. */
const run = <A, E>(
  body: Effect.Effect<A, E, ShareServices>,
  options: { readonly caller?: Caller } = {},
) =>
  setup.pipe(
    Effect.andThen(body),
    Effect.provide(ShareLinksTestLayer),
    scenario({
      // Every kind gets its Workspace default series (as in the documents lifecycle tests).
      billingA: { seriesByKind: {} },
      caller: options.caller ?? member("owner"),
    }),
  );

const issueInvoice = Effect.flatMap(Documents, (d) =>
  Effect.flatMap(TestCaller, (caller) => d.issue(caller, { input: invoiceInput() })),
);
/** A Proforma is never a tax document, so `cancel` cancels it (no Credit Note, D6). */
const issueProforma = Effect.flatMap(Documents, (d) =>
  Effect.flatMap(TestCaller, (caller) =>
    d.issue(caller, { input: invoiceInput({ kind: "proforma" }) }),
  ),
);
const share = (id: DocumentId) =>
  Effect.flatMap(PublicShareLinks, (s) =>
    Effect.flatMap(TestCaller, (caller) => s.create(caller, id)),
  );
const tokenOf = (url: string) =>
  ShareToken.make(EffectString.slice("https://share.test/s/".length)(url));
const visit = <A, E, R>(token: ShareToken, effect: Effect.Effect<A, E, R>, user?: UserId) =>
  as(shareVisitor(user === undefined ? { token } : { token, signedInUser: user }), effect);
const open = Effect.flatMap(PublicShareLinks, (s) =>
  Effect.flatMap(TestCaller, (caller) => s.open(caller)),
);
const views = (id: DocumentId, page?: { cursor?: string; limit?: number }) =>
  Effect.flatMap(PublicShareLinks, (s) =>
    Effect.flatMap(TestCaller, (caller) => s.views(caller, id, page)),
  );
const historyActions = (id: DocumentId) =>
  Documents.pipe(
    Effect.flatMap((d) => Effect.flatMap(TestCaller, (caller) => d.history(caller, id))),
    Effect.map((entries) => EffectArray.map(entries, (e) => e.action)),
  );

/** An issued invoice and its share URL, as the owner. */
const shared = Effect.gen(function* () {
  const doc = yield* issueInvoice;
  const { url } = yield* share(doc.id);
  return { doc, url, token: tokenOf(url) };
});

describe("create", () => {
  test("returns a v1 HMAC token URL; a repeat returns the same URL and audits once", async () => {
    const [first, second, actions] = ok(
      await run(
        Effect.gen(function* () {
          const doc = yield* issueInvoice;
          const firstResult = yield* share(doc.id);
          const secondResult = yield* share(doc.id);
          return [firstResult, secondResult, yield* historyActions(doc.id)] as const;
        }),
      ),
    );
    expect(first.url).toMatch(V1_SHARE_URL);
    expect(second.url).toBe(first.url);
    expect(EffectArray.filter(actions, (a) => a === "share.create")).toHaveLength(1);
  });

  test("the token is re-derived from the link id; only its hash is stored", async () => {
    const [token, link] = ok(
      await run(
        Effect.gen(function* () {
          const { doc, token: tokenResult } = yield* shared;
          const linkResult = yield* (yield* ShareLinksRepo).activeFor(WS, doc.id);
          return [tokenResult, Option.getOrThrow(linkResult)] as const;
        }),
      ),
    );
    const derived = await Effect.runPromise(
      deriveToken(link.id, 1, new TextEncoder().encode("test-share-key-v1")),
    );
    expect(derived).toBe(token);
    const encoded = await Effect.runPromise(
      Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))(link),
    );
    expect(encoded).not.toContain(EffectString.slice(3)(token));
    expect(link.tokenHash).toMatch(TOKEN_HASH);
  });

  test("token derivation matches an independent HMAC-SHA256 vector (openssl)", async () => {
    // printf '%s' <id> | openssl dgst -sha256 -hmac test-share-key-v1 -binary | base64url
    const token = await Effect.runPromise(
      deriveToken(
        "01900000-0000-7000-8000-000000000001",
        1,
        new TextEncoder().encode("test-share-key-v1"),
      ),
    );
    expect(String(token)).toBe("v1.jkBaEUzhzzYmP6ghkkLPXhDTxy4BILC_6W7A8RaHhDo");
  });

  test("token versions are non-negative int4 values", () => {
    const mac = EffectString.repeat(43)("A");
    expect(tokenVersion(`v0.${mac}`)).toBe(0);
    expect(tokenVersion(`v2147483647.${mac}`)).toBe(2_147_483_647);
    expect(tokenVersion(`v2147483648.${mac}`)).toBeNull();
    expect(tokenVersion(`v01.${mac}`)).toBeNull();
    expect(tokenVersion(`v1.${mac}=`)).toBeNull();
  });

  test("a URL created under a large key version opens (generation and parsing agree)", async () => {
    const exit = await run(
      Effect.gen(function* () {
        const doc = yield* issueInvoice;
        const token = tokenOf((yield* share(doc.id)).url);
        return yield* visit(token, open);
      }).pipe(Effect.provideService(ShareLinkKeys, shareLinkKeysTest(2_147_483_647))),
    );
    expect(ok(exit).number).toBe("2026-0001");
  });

  test.each(["owner", "admin", "member"] as const)("%s may create", async (role) => {
    const exit = await issueInvoice.pipe(
      Effect.flatMap((doc) => as(member(role), share(doc.id))),
      run,
    );
    expect(Exit.isSuccess(exit)).toBe(true);
  });

  test("accountant, a documents-only token, System and a visitor are Forbidden", async () => {
    const results = ok(
      await run(
        Effect.gen(function* () {
          const doc = yield* issueInvoice;
          const attempt = (caller: Caller) => Effect.exit(as(caller, share(doc.id)));
          return [
            yield* attempt(member("accountant")),
            yield* attempt(member("owner", { scopes: ["documents:write"] })),
            yield* attempt(system()),
            yield* attempt(shareVisitor()),
          ];
        }),
      ),
    );
    for (const exit of results) {
      expect(exit.pipe(withoutStackTrace)).toEqual(
        Exit.fail(Forbidden.make({ action: "share.write" })),
      );
    }
  });

  test("another Workspace's document is NotFound", async () => {
    const exit = await issueInvoice.pipe(
      Effect.flatMap((doc) => as(member("owner", { workspaceId: WORKSPACE_B }), share(doc.id))),
      run,
    );
    expect(Exit.isFailure(exit)).toBe(true);
    expect(exit.pipe(withoutStackTrace)).toEqual(Exit.fail(expect.any(NotFound)));
  });

  test("a draft or a cancelled document cannot be shared (illegal_transition)", async () => {
    const [draft, cancelled] = ok(
      await run(
        Effect.gen(function* () {
          const testCaller = yield* TestCaller;
          const d = yield* Documents;
          const draftResult = yield* d.createDraft(testCaller, invoiceInput());
          const issued = yield* issueProforma;
          yield* d.cancel(testCaller, issued.id, { reason: "chyba" });
          return [
            yield* Effect.exit(share(draftResult.id)),
            yield* Effect.exit(share(issued.id)),
          ] as const;
        }),
      ),
    );
    expect(draft.pipe(withoutStackTrace)).toEqual(
      Exit.fail(Conflict.make({ reason: "illegal_transition" })),
    );
    expect(cancelled.pipe(withoutStackTrace)).toEqual(
      Exit.fail(Conflict.make({ reason: "illegal_transition" })),
    );
  });

  test("rotating the key version expires old links; create replaces the link once", async () => {
    const r = ok(
      await run(
        Effect.gen(function* () {
          const { doc, token } = yield* shared;
          const repo = yield* ShareLinksRepo;
          const activeForResult = yield* repo.activeFor(WS, doc.id);
          const before = Option.getOrThrow(activeForResult);
          // Every later call runs under key version 2 (the call site's context wins).
          return yield* Effect.gen(function* () {
            const oldOpen = yield* Effect.exit(visit(token, open));
            const first = tokenOf((yield* share(doc.id)).url);
            const repeat = tokenOf((yield* share(doc.id)).url);
            const activeForResultResult = yield* repo.activeFor(WS, doc.id);
            const after = Option.getOrThrow(activeForResultResult);
            return {
              token,
              before,
              after,
              first,
              repeat,
              oldOpen,
              oldAgain: yield* Effect.exit(visit(token, open)),
              fresh: yield* visit(first, open),
              history: yield* Effect.flatMap(Documents, (d) =>
                Effect.flatMap(TestCaller, (caller) => d.history(caller, doc.id)),
              ),
            };
          }).pipe(Effect.provideService(ShareLinkKeys, shareLinkKeysTest(2)));
        }),
      ),
    );
    expect(r.oldOpen.pipe(withoutStackTrace)).toEqual(Exit.fail(tokenNotFound(r.token)));
    expect(r.oldAgain.pipe(withoutStackTrace)).toEqual(Exit.fail(tokenNotFound(r.token)));
    expect(r.first).toMatch(V2_TOKEN);
    expect(r.repeat).toBe(r.first);
    expect(r.after.id).not.toBe(r.before.id);
    expect(r.after.keyVersion).toBe(2);
    expect(r.fresh.number).toBe("2026-0001");
    const creates = EffectArray.filter(r.history, (e) => e.action === "share.create");
    expect(creates).toHaveLength(2);
    expect(creates[1]?.changes).toEqual([
      { path: "share", before: r.before.id, after: r.after.id },
    ]);
  });
});

describe("revoke", () => {
  test("the token then returns NotFound; revoke repeats; create makes a new token", async () => {
    const [revokedToken, revokedOpen, again, fresh, oldOpen, freshOpen, actions] = ok(
      await run(
        Effect.gen(function* () {
          const testCaller = yield* TestCaller;
          const s = yield* PublicShareLinks;
          const { doc, token } = yield* shared;
          yield* s.revoke(testCaller, doc.id);
          const revokedOpenResult = yield* Effect.exit(visit(token, open));
          const againResult = yield* Effect.exit(s.revoke(testCaller, doc.id));
          const freshResult = tokenOf((yield* s.create(testCaller, doc.id)).url);
          return [
            token,
            revokedOpenResult,
            againResult,
            freshResult === token,
            yield* Effect.exit(visit(token, open)),
            yield* Effect.exit(visit(freshResult, open)),
            yield* historyActions(doc.id),
          ] as const;
        }),
      ),
    );
    expect(revokedOpen.pipe(withoutStackTrace)).toEqual(Exit.fail(tokenNotFound(revokedToken)));
    expect(Exit.isSuccess(again)).toBe(true);
    expect(fresh).toBe(false);
    expect(oldOpen.pipe(withoutStackTrace)).toEqual(Exit.fail(tokenNotFound(revokedToken)));
    expect(Exit.isSuccess(freshOpen)).toBe(true);
    expect(EffectArray.filter(actions, (a) => EffectString.startsWith("share.")(a))).toEqual([
      "share.create",
      "share.revoke",
      "share.create",
    ]);
  });

  test("accountant is Forbidden; another Workspace's document is NotFound", async () => {
    const [accountant, foreign] = ok(
      await run(
        Effect.gen(function* () {
          const { doc } = yield* shared;
          const revoke = Effect.flatMap(PublicShareLinks, (s) =>
            Effect.flatMap(TestCaller, (caller) => s.revoke(caller, doc.id)),
          );
          return [
            yield* Effect.exit(as(member("accountant"), revoke)),
            yield* Effect.exit(as(member("owner", { workspaceId: WORKSPACE_B }), revoke)),
          ] as const;
        }),
      ),
    );
    expect(accountant.pipe(withoutStackTrace)).toEqual(
      Exit.fail(Forbidden.make({ action: "share.write" })),
    );
    expect(foreign.pipe(withoutStackTrace)).toEqual(Exit.fail(expect.any(NotFound)));
  });
});

describe("open", () => {
  test("returns the narrowed recipient view and records one view per visitor per hour", async () => {
    const [view, firstPage, link] = ok(
      await run(
        Effect.gen(function* () {
          const { doc, token } = yield* shared;
          const viewResult = yield* visit(token, open).pipe(
            Effect.provideService(ShareVisitorDevice, "mobile"),
          );
          yield* visit(token, open); // same visitor within the hour: deduplicated
          yield* TestClock.adjust("61 minutes");
          yield* visit(token, open);
          const activeForResult = yield* (yield* ShareLinksRepo).activeFor(WS, doc.id);
          const linkResult = Option.getOrThrow(activeForResult);
          return [viewResult, yield* views(doc.id), linkResult] as const;
        }),
      ),
    );
    expect(view.number).toBe("2026-0001");
    expect(view.status).toBe("issued");
    expect(view.viewerIsIssuer).toBe(false);
    expect(view.pdfUrl).toMatch(PDF_PATH);
    expect(view.language).toBe("cs");
    view.amountDue.amount.pipe(str, expect).toBe(str(view.totals.gross.amount));
    expect(view.branding.pdfTemplate).toBe("classic");
    expect("deliveries" in view).toBe(false);
    expect(EffectArray.map(firstPage.items, (e) => e.kind)).toEqual(["view", "view"]);
    expect(EffectArray.map(firstPage.items, (e) => e.device)).toEqual(["unknown", "mobile"]);
    expect(firstPage.items[0]?.at).toBe("2026-11-23T10:01:00.000Z");
    // The first view set viewedAt; later views did not move it.
    expect(link.viewedAt).toBe("2026-11-23T09:00:00.000Z");
  });

  test("the dedup window is one hour, exclusive: just before counts once, exactly at counts twice", async () => {
    const page = ok(
      await run(
        Effect.gen(function* () {
          const { doc, token } = yield* shared;
          yield* visit(token, open); // 09:00:00.000
          yield* TestClock.adjust("3599999 millis");
          yield* visit(token, open); // 09:59:59.999: same hour, deduplicated
          yield* TestClock.adjust("1 millis");
          yield* visit(token, open); // 10:00:00.000: a new view
          return yield* views(doc.id);
        }),
      ),
    );
    expect(EffectArray.map(page.items, (e) => e.at)).toEqual([
      "2026-11-23T10:00:00.000Z",
      "2026-11-23T09:00:00.000Z",
    ]);
  });

  test("concurrent opens by one visitor record one view", async () => {
    const page = ok(
      await run(
        Effect.gen(function* () {
          const { doc, token } = yield* shared;
          yield* Effect.all(
            Array.from({ length: 5 }, () => visit(token, open)),
            {
              concurrency: "unbounded",
            },
          );
          return yield* views(doc.id);
        }),
      ),
    );
    expect(page.items).toHaveLength(1);
  });

  test("a different visitor hash counts as a new view", async () => {
    const page = ok(
      await run(
        Effect.gen(function* () {
          const { doc, token } = yield* shared;
          yield* visit(token, open);
          yield* as(
            { ...shareVisitor({ token }), visitor: VisitorHash.make("other-visitor") },
            open,
          );
          return yield* views(doc.id);
        }),
      ),
    );
    expect(page.items).toHaveLength(2);
  });

  test("unknown, malformed and retired-version tokens are the same NotFound", async () => {
    const fake = ShareToken.make(`v1.${EffectString.repeat(43)("A")}`);
    const garbage = ShareToken.make("garbage");
    const retired = ShareToken.make(`v0.${EffectString.repeat(43)("A")}`);
    const results = ok(
      await run(
        Effect.gen(function* () {
          yield* shared;
          return [
            [fake, yield* Effect.exit(visit(fake, open))] as const,
            [garbage, yield* Effect.exit(visit(garbage, open))] as const,
            [retired, yield* Effect.exit(visit(retired, open))] as const,
          ];
        }),
      ),
    );
    for (const [tok, exit] of results)
      expect(exit.pipe(withoutStackTrace)).toEqual(Exit.fail(tokenNotFound(tok)));
  });

  test("a visitor sees only its own token's document", async () => {
    const [a, b] = ok(
      await run(
        Effect.gen(function* () {
          const first = yield* shared;
          const second = yield* shared;
          return [yield* visit(first.token, open), yield* visit(second.token, open)] as const;
        }),
      ),
    );
    expect(a.number).toBe("2026-0001");
    expect(b.number).toBe("2026-0002");
  });

  test("Members are Forbidden from the visitor methods", async () => {
    const results = ok(
      await run(
        Effect.gen(function* () {
          const testCaller = yield* TestCaller;
          yield* shared;
          const s = yield* PublicShareLinks;
          return [
            yield* Effect.exit(s.open(testCaller)),
            yield* Effect.exit(s.pdf(testCaller)),
            yield* Effect.exit(s.logo(testCaller)),
          ] as const;
        }),
      ),
    );
    expect(results[0].pipe(withoutStackTrace)).toEqual(
      Exit.fail(Forbidden.make({ action: "share.open" })),
    );
    expect(results[1].pipe(withoutStackTrace)).toEqual(
      Exit.fail(Forbidden.make({ action: "share.pdf" })),
    );
    expect(results[2].pipe(withoutStackTrace)).toEqual(
      Exit.fail(Forbidden.make({ action: "share.logo" })),
    );
  });

  test("a signed-in Member of the issuer records nothing and gets viewerIsIssuer", async () => {
    const [issuerView, outsiderView, page] = ok(
      await run(
        Effect.gen(function* () {
          const { doc, token } = yield* shared;
          const fixtures = yield* ShareFixtures;
          yield* fixtures.addMember(WS, member("owner").userId);
          yield* fixtures.addMember(WORKSPACE_B, OTHER_USER);
          const issuerViewResult = yield* visit(token, open, member("owner").userId);
          yield* visit(
            token,
            Effect.flatMap(PublicShareLinks, (s) =>
              Effect.flatMap(TestCaller, (caller) => s.pdf(caller)),
            ),
            member("owner").userId,
          );
          const outsiderViewResult = yield* visit(token, open, OTHER_USER);
          return [issuerViewResult, outsiderViewResult, yield* views(doc.id)] as const;
        }),
      ),
    );
    expect(issuerView.viewerIsIssuer).toBe(true);
    expect(outsiderView.viewerIsIssuer).toBe(false);
    expect(page.items).toHaveLength(1);
  });

  test("a cancelled document stays viewable and shows its state", async () => {
    const view = ok(
      await run(
        Effect.gen(function* () {
          const testCaller = yield* TestCaller;
          const doc = yield* issueProforma;
          const token = tokenOf((yield* share(doc.id)).url);
          yield* (yield* Documents).cancel(testCaller, doc.id, { reason: "chyba" });
          return yield* visit(token, open);
        }),
      ),
    );
    expect(view.status).toBe("cancelled");
    view.amountDue.amount.pipe(str, expect).toBe("0");
  });
});

describe("credited documents", () => {
  test("a storno-credited invoice stays viewable with nothing due; its Credit Note shows the original number", async () => {
    const [invoiceView, creditView] = ok(
      await run(
        Effect.gen(function* () {
          const testCaller = yield* TestCaller;
          const { doc, token } = yield* shared;
          const { creditNote } = yield* (yield* Documents).cancel(testCaller, doc.id, {
            reason: "chyba",
          });
          if (creditNote === null) return yield* Effect.die("expected a Credit Note");
          const creditToken = tokenOf((yield* share(creditNote.id)).url);
          return [yield* visit(token, open), yield* visit(creditToken, open)] as const;
        }),
      ),
    );
    expect(invoiceView.status).toBe("issued");
    expect(invoiceView.settlement).toBe("credited");
    invoiceView.amountDue.amount.pipe(str, expect).toBe("0");
    expect(creditView.kind).toBe("credit_note");
    expect(creditView.correctsNumber).toBe("2026-0001");
  });
});

describe("pdf and logo", () => {
  test("pdf renders the document and records a download (not deduplicated)", async () => {
    const [file, bytes, page] = ok(
      await run(
        Effect.gen(function* () {
          const { doc, token } = yield* shared;
          const pdf = Effect.flatMap(PublicShareLinks, (s) =>
            Effect.flatMap(TestCaller, (caller) => s.pdf(caller, { language: "en" })),
          );
          const fileResult = yield* visit(token, pdf);
          yield* visit(token, pdf);
          const bytesResult = yield* Stream.runCollect(fileResult.bytes);
          return [fileResult, bytesResult, yield* views(doc.id)] as const;
        }),
      ),
    );
    expect(file.contentType).toBe("application/pdf");
    expect(file.filename).toBe("2026-0001.pdf");
    expect(bytes.length).toBeGreaterThan(0);
    expect(EffectArray.map(page.items, (e) => e.kind)).toEqual(["download", "download"]);
  });

  test("a pdf that fails before rendering records no download", async () => {
    const [exit, page] = ok(
      await run(
        Effect.gen(function* () {
          const { doc, token } = yield* shared;
          yield* Ref.set((yield* ShareFixtures).unavailable, true);
          const exitResult = yield* Effect.exit(
            visit(
              token,
              Effect.flatMap(PublicShareLinks, (s) =>
                Effect.flatMap(TestCaller, (caller) => s.pdf(caller)),
              ),
            ),
          );
          yield* Ref.set((yield* ShareFixtures).unavailable, false);
          return [exitResult, yield* views(doc.id)] as const;
        }),
      ),
    );
    expect(exit.pipe(withoutStackTrace)).toEqual(
      Exit.fail(Unavailable.make({ dependency: "database" })),
    );
    expect(page.items).toHaveLength(0);
  });

  test("logo is NotFound without one and the Workspace logo with one; expired and revoked tokens fail", async () => {
    const [logoToken, missing, found, expired, revoked] = ok(
      await run(
        Effect.gen(function* () {
          const testCaller = yield* TestCaller;
          const { doc, token } = yield* shared;
          const logo = Effect.flatMap(PublicShareLinks, (s) =>
            Effect.flatMap(TestCaller, (caller) => s.logo(caller)),
          );
          const missingResult = yield* Effect.exit(visit(token, logo));
          yield* (yield* ShareFixtures).setLogo(WS, {
            contentType: "image/png",
            bytes: new Uint8Array([1, 2, 3]),
          });
          const foundResult = yield* visit(token, logo);
          const expiredResult = yield* Effect.exit(visit(token, logo)).pipe(
            Effect.provideService(ShareLinkKeys, shareLinkKeysTest(2)),
          );
          yield* (yield* PublicShareLinks).revoke(testCaller, doc.id);
          return [
            token,
            missingResult,
            foundResult,
            expiredResult,
            yield* Effect.exit(visit(token, logo)),
          ] as const;
        }),
      ),
    );
    expect(missing.pipe(withoutStackTrace)).toEqual(
      Exit.fail(NotFound.make({ entity: "BrandingImage", id: WS })),
    );
    expect(found.contentType).toBe("image/png");
    expect(expired.pipe(withoutStackTrace)).toEqual(Exit.fail(tokenNotFound(logoToken)));
    expect(revoked.pipe(withoutStackTrace)).toEqual(Exit.fail(tokenNotFound(logoToken)));
  });
});

describe("views", () => {
  test("pages newest first with a cursor bound to the document", async () => {
    const [first, second, foreignCursor, badLimit] = ok(
      await run(
        Effect.gen(function* () {
          const { doc, token } = yield* shared;
          const other = yield* shared;
          yield* visit(token, open);
          yield* TestClock.adjust("2 hours");
          yield* visit(token, open);
          const firstResult = yield* views(doc.id, { limit: 1 });
          const secondResult = yield* views(doc.id, {
            limit: 1,
            cursor: firstResult.nextCursor ?? "",
          });
          return [
            firstResult,
            secondResult,
            yield* Effect.exit(views(other.doc.id, { cursor: firstResult.nextCursor ?? "" })),
            yield* Effect.exit(views(doc.id, { limit: 0 })),
          ] as const;
        }),
      ),
    );
    expect(first.items[0]?.at).toBe("2026-11-23T11:00:00.000Z");
    expect(first.nextCursor).not.toBeNull();
    expect(second.items[0]?.at).toBe("2026-11-23T09:00:00.000Z");
    expect(second.nextCursor).toBeNull();
    expect(foreignCursor.pipe(withoutStackTrace)).toEqual(
      Exit.fail(Invalid.make({ issues: [{ path: ["cursor"], code: "page.cursor_mismatch" }] })),
    );
    expect(badLimit.pipe(withoutStackTrace)).toEqual(
      Exit.fail(Invalid.make({ issues: [{ path: ["limit"], code: "request.malformed" }] })),
    );
  });

  test("every Member role may read; a documents-only token is Forbidden; foreign is NotFound", async () => {
    const results = ok(
      await run(
        Effect.gen(function* () {
          const { doc } = yield* shared;
          const read = (caller: Caller) => Effect.exit(as(caller, views(doc.id)));
          return [
            yield* read(member("accountant")),
            yield* read(member("member", { scopes: ["share:read"] })),
            yield* read(member("owner", { scopes: ["documents:read"] })),
            yield* read(member("owner", { workspaceId: WORKSPACE_B })),
          ] as const;
        }),
      ),
    );
    expect(Exit.isSuccess(results[0])).toBe(true);
    expect(Exit.isSuccess(results[1])).toBe(true);
    expect(results[2].pipe(withoutStackTrace)).toEqual(
      Exit.fail(Forbidden.make({ action: "share.read" })),
    );
    expect(results[3].pipe(withoutStackTrace)).toEqual(Exit.fail(expect.any(NotFound)));
  });
});

describe("ShareLinks mutation gaps", () => {
  test("pdf on a revoked share link fails with typed NotFound", async () => {
    const err = ok(
      await run(
        Effect.gen(function* () {
          const testCaller = yield* TestCaller;
          const { doc, token } = yield* shared;
          yield* (yield* PublicShareLinks).revoke(testCaller, doc.id);
          return yield* Effect.flip(
            visit(
              token,
              Effect.flatMap(PublicShareLinks, (s) =>
                Effect.flatMap(TestCaller, (caller) => s.pdf(caller)),
              ),
            ),
          );
        }),
      ),
    );
    expect(err).toBeInstanceOf(NotFound);
  });
});

describe("share link failures and document history", () => {
  const down = () => Effect.fail(StoreUnavailable.make({}));
  const database = Unavailable.make({ dependency: "database" });
  const check = async <E>(body: Effect.Effect<void, E, ShareServices>) => {
    const exit = await run(body);
    ok(exit);
  };

  test("the public page shows the last edit after issue", () =>
    check(
      Effect.gen(function* () {
        const { doc, token } = yield* shared;
        const before = yield* visit(token, open);
        expect(before.updatedAt).toBeNull();
        const docs = yield* Documents;
        const owner = yield* TestCaller;
        yield* TestClock.adjust("1 minute");
        const edited = yield* docs.edit(owner, doc.id, { note: "First" }, doc.revision);
        const at = "2026-11-23T09:05:00.000Z";
        yield* TestClock.setTime(Date.parse(at));
        yield* docs.edit(owner, doc.id, { note: "Second" }, edited.revision);
        const after = yield* visit(token, open);
        expect(after.updatedAt).toBe(at);
        expect(after.note).toBe("Second");
      }),
    ));

  test("failed link writes and history reads surface database outages", () =>
    check(
      Effect.gen(function* () {
        const doc = yield* issueInvoice;
        const repo = yield* ShareLinksRepo;
        const links = yield* PublicShareLinks;
        const owner = yield* TestCaller;
        const create = yield* share(doc.id).pipe(
          Effect.provideService(ShareLinksRepo, { ...repo, insert: down }),
          Effect.flip,
        );
        expect(create).toEqual(database);
        const active = yield* repo.activeFor(WS, doc.id);
        expect(active).toEqual(Option.none());
        const { url } = yield* share(doc.id);
        const tables = yield* MemoryTables;
        const offline = Layer.succeed(MemoryTables, {
          collection: (def) => ({ ...tables.collection(def), list: down, lock: down }),
        });
        const failing = yield* ShareLinksRepo.pipe(
          Effect.provide(ShareLinksRepoMemory.pipe(Layer.provide(offline), Layer.fresh)),
        );
        const unavailable = Effect.provideService(ShareLinksRepo, failing);
        const revoke = yield* links.revoke(owner, doc.id).pipe(unavailable, Effect.flip);
        const history = yield* views(doc.id).pipe(unavailable, Effect.flip);
        const activity = yield* Effect.flip(
          failing.latestDocumentActivity(WS, "2026-11-24T00:00:00Z", 10),
        );
        expect(revoke).toEqual(database);
        expect(history).toEqual(database);
        expect(activity).toEqual(StoreUnavailable.make({}));
        const page = yield* visit(tokenOf(url), open);
        expect(doc.number).toBe(page.number);
      }),
    ));

  test("an invalid token is rejected before the active-link lookup", () =>
    check(
      Effect.gen(function* () {
        const { token } = yield* shared;
        const repo = yield* ShareLinksRepo;
        const offline = Effect.provideService(ShareLinksRepo, { ...repo, lockByTokenHash: down });
        const garbage = ShareToken.make("garbage");
        const invalid = yield* visit(garbage, open).pipe(offline, Effect.flip);
        const valid = yield* visit(token, open).pipe(offline, Effect.flip);
        expect(invalid).toEqual(tokenNotFound(garbage));
        expect(valid).toEqual(database);
      }),
    ));

  test("a missing document is hidden behind the token error while a read outage propagates", () =>
    check(
      Effect.gen(function* () {
        const { doc, token } = yield* shared;
        const reads = yield* DocumentDeliveryReads;
        const missing = NotFound.make({ entity: "Document", id: doc.id });
        const absent = yield* visit(token, open).pipe(
          Effect.provideService(DocumentDeliveryReads, {
            ...reads,
            load: () => Effect.fail(missing),
          }),
          Effect.flip,
        );
        const failed = yield* visit(token, open).pipe(
          Effect.provideService(DocumentDeliveryReads, { ...reads, load: down }),
          Effect.flip,
        );
        expect(absent).toEqual(tokenNotFound(token));
        expect(failed).toEqual(database);
      }),
    ));

  test("membership, view and audit outages cannot leave a counted visit", () =>
    check(
      Effect.gen(function* () {
        const { doc, token } = yield* shared;
        const workspaces = yield* ShareWorkspaces;
        const repo = yield* ShareLinksRepo;
        const store = yield* CoreStore;
        const membership = yield* visit(token, open, OTHER_USER).pipe(
          Effect.provideService(ShareWorkspaces, { ...workspaces, isMember: down }),
          Effect.flip,
        );
        const write = yield* visit(token, open).pipe(
          Effect.provideService(ShareLinksRepo, { ...repo, markViewed: down }),
          Effect.flip,
        );
        const audit = yield* visit(token, open).pipe(
          Effect.provideService(CoreStore, { ...store, audit: { ...store.audit, history: down } }),
          Effect.flip,
        );
        for (const error of [membership, write, audit]) expect(error).toEqual(database);
        const page = yield* views(doc.id);
        expect(page.items).toEqual([]);
        yield* visit(token, open);
        const retry = yield* views(doc.id);
        expect(retry.items).toHaveLength(1);
      }),
    ));

  test("a missing link at the first-view write rolls back its event", () =>
    check(
      Effect.gen(function* () {
        const { doc, token } = yield* shared;
        const tables = yield* MemoryTables;
        const missing = NotFound.make({ entity: "ShareLink", id: "missing" });
        const offline = Layer.succeed(MemoryTables, {
          collection: (def) => ({ ...tables.collection(def), update: () => Effect.fail(missing) }),
        });
        const repo = yield* ShareLinksRepo.pipe(
          Effect.provide(ShareLinksRepoMemory.pipe(Layer.provide(offline), Layer.fresh)),
        );
        const error = yield* visit(token, open).pipe(
          Effect.provideService(ShareLinksRepo, repo),
          Effect.flip,
        );
        expect(error).toEqual(missing);
        const page = yield* views(doc.id);
        expect(page.items).toEqual([]);
      }),
    ));

  test("logo lookup distinguishes database and blob outages", () =>
    check(
      Effect.gen(function* () {
        const { token } = yield* shared;
        const workspaces = yield* ShareWorkspaces;
        const links = yield* PublicShareLinks;
        const visitor = shareVisitor({ token });
        const db = yield* links
          .logo(visitor)
          .pipe(Effect.provideService(ShareWorkspaces, { ...workspaces, logo: down }), Effect.flip);
        const blob = yield* links.logo(visitor).pipe(
          Effect.provideService(ShareWorkspaces, {
            ...workspaces,
            logo: () => Effect.fail(BlobUnavailable.make({})),
          }),
          Effect.flip,
        );
        expect(db).toEqual(database);
        expect(blob).toEqual(Unavailable.make({ dependency: "blob_storage" }));
      }),
    ));
});
