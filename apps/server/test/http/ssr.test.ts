import { describe, expect, test } from "bun:test";
import * as BunFileSystem from "@effect/platform-bun/BunFileSystem";
import * as BunPath from "@effect/platform-bun/BunPath";
import type { ReleaseInfo } from "@kvitbit/api-contract";
import { InvitationPeek, SharedDocumentView } from "@kvitbit/domain";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { RateLimiter, RateLimiterMemory } from "../../src/http/edge/RateLimiter";
import {
  loadSsrRenderer,
  renderSsrIntoTemplate,
  resolveSsrSession,
  SsrError,
  type SsrRenderInput,
  type SsrRenderResult,
  type SsrSessionDeps,
  spliceSsrHtml,
} from "../../src/http/site/ssr";
import { preloadSsrPageData, type SsrPreloadDeps } from "../../src/http/site/ssrPreload";

const TEMPLATE = `<!doctype html>
<html lang="cs" data-style="elegant">
  <head>
    <meta charset="utf-8" />
    <title>Kvitbit</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/assets/index.js"></script>
  </body>
</html>`;

const emptyDeps: SsrSessionDeps = {
  principalResolver: Option.none(),
  workspaces: Option.none(),
  sql: Option.none(),
  feedback: undefined,
};

const sampleRelease: ReleaseInfo = {
  version: "1.2.3",
  versionCode: 10203,
  releasedAt: "2026-11-29T10:00:00.000Z",
  apkUrl: "/api/mobile/releases/1.2.3/apk",
  apkSha256: Str.repeat(64)("a"),
  sizeBytes: 123456,
  signingCertSha256: "AA:BB:CC",
  minAndroidSdk: 28,
  obtainiumUrl: "https://apps.obtainium.imranr.dev/redirect?r=obtainium%3A%2F%2Fapp%2Ftest",
};

const decodeInvite = Schema.decodeEffect(InvitationPeek);
const decodeShare = Schema.decodeEffect(Schema.toCodecJson(SharedDocumentView));

const makeSampleInvitePeek = () =>
  decodeInvite({
    workspaceName: "Acme s.r.o.",
    inviterName: "Alice",
    role: "member",
    email: "invitee@example.test",
    status: "pending",
    expiresAt: "2026-12-31T00:00:00Z",
  });

const makeSampleSharedDoc = () =>
  decodeShare({
    kind: "invoice",
    number: "2026-0001",
    status: "issued",
    settlement: "unpaid",
    taxDocument: true,
    dates: {
      issuedOn: "2026-11-20",
      taxableSupplyOn: "2026-11-20",
      dueOn: "2026-12-04",
    },
    issuer: {
      workspaceId: "0196f8f5-0000-7000-8000-000000000001",
      name: "Acme s.r.o.",
      ico: "12345678",
      dic: null,
      address: { street: "Main 1", city: "Prague", postalCode: "11000", country: "CZ" },
      registerEntry: null,
      email: "billing@acme.test",
      phone: null,
      web: null,
      regime: "non_vat_payer",
      bankAccount: null,
    },
    branding: {
      pdfTemplate: "classic",
      accentColor: "#0F5D42",
      footerText: null,
      theme: null,
      logo: null,
      stamp: null,
    },
    contact: {
      contactId: "0196f8f5-0000-7000-8000-000000000002",
      name: "Buyer s.r.o.",
      ico: null,
      dic: null,
      legalForm: null,
      address: { street: "Second 2", city: "Brno", postalCode: "60200", country: "CZ" },
      billingEmails: [],
    },
    lines: [],
    totals: {
      buckets: [],
      net: { amount: "1000.00", currency: "CZK" },
      vat: { amount: "0.00", currency: "CZK" },
      roundingAdjustment: { amount: "0.00", currency: "CZK" },
      gross: { amount: "1000.00", currency: "CZK" },
      vatCzk: null,
    },
    statutoryNotes: [],
    paymentQr: null,
    language: "en",
    amountDue: { amount: "1000.00", currency: "CZK" },
    correctsNumber: null,
    note: null,
    updatedAt: null,
    pdfUrl: "/api/v1/share/tok-123/pdf",
    viewerIsIssuer: false,
  });

const runFs = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>) =>
  Effect.runPromise(effect.pipe(Effect.provide([BunFileSystem.layer, BunPath.layer])));

describe("SSR HTML splicing and fallback", () => {
  test("splices locale, style, head, markup, and XSS-escaped #kb-state", () => {
    const rendered: SsrRenderResult = {
      html: '<div class="kb-root" data-slot="public">Hello</div>',
      head: "<title data-eui>Landing · Kvitbit</title>",
      hydration: '{"flags":{"path":"/"},"state":{"evil":"</script><img onerror=1>"}}',
      locale: "en",
      style: "cozy",
    };

    const result = spliceSsrHtml(TEMPLATE, rendered);
    expect(result).toContain('<html lang="en" data-style="cozy">');
    expect(result).toContain("<title data-eui>Landing · Kvitbit</title>");
    expect(result).not.toContain("<title>Kvitbit</title>");
    expect(result).toContain(
      '<div id="root"><div class="kb-root" data-slot="public">Hello</div></div>',
    );
    expect(result).toContain('id="kb-state"');
    expect(result).toContain("\\u003c/script>\\u003cimg onerror=1>");
    expect(result).not.toContain("</script><img onerror=1>");
  });

  test("falls back to template HTML when renderer fails", async () => {
    const request = HttpServerRequest.fromWeb(new Request("http://localhost/sign-in"));
    const failing = Option.some(() => Effect.fail(SsrError.make({ cause: "boom" })));

    const result = await Effect.runPromise(
      renderSsrIntoTemplate(failing, TEMPLATE, request, emptyDeps),
    );
    expect(result.html).toBe(TEMPLATE);
    expect(result.personalized).toBe(false);
  });

  test("marks requests with Cookie header as personalized and forwards android release", async () => {
    const request = HttpServerRequest.fromWeb(
      new Request("http://localhost/android", {
        headers: { cookie: "kb_prefs=%7B%7D", "accept-language": "en-US,en;q=0.9" },
      }),
    );
    const captured: Array<string | null> = [];
    const ok = Option.some((input: SsrRenderInput) => {
      if (input.initialData?._tag === "AndroidRelease") {
        captured.push(input.initialData.release?.version ?? null);
      }
      return Effect.succeed({
        html: `<main>${input.path}</main>`,
        head: "<title data-eui>Kvitbit</title>",
        hydration: '{"flags":{},"state":{}}',
        locale: "en",
        style: "elegant",
      });
    });

    const result = await Effect.runPromise(
      renderSsrIntoTemplate(ok, TEMPLATE, request, emptyDeps, sampleRelease),
    );
    expect(result.personalized).toBe(true);
    expect(captured).toEqual(["1.2.3"]);
    expect(result.html).toContain("<main>/android</main>");
    expect(result.html).toContain('id="kb-state"');
  });
});

describe("SSR bundle loader", () => {
  test("returns None when no sibling SSR bundle exists", async () => {
    const loaded = await runFs(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectory({ prefix: "kvitbit-ssr-empty-" });
        try {
          return yield* loadSsrRenderer(fs, path, `${dir}/dist`);
        } finally {
          yield* fs.remove(dir, { recursive: true, force: true });
        }
      }),
    );
    expect(Option.isNone(loaded)).toBe(true);
  });

  test("loads a valid sibling dist-ssr/entry-server.js and validates its result", async () => {
    const rendered = await runFs(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectory({ prefix: "kvitbit-ssr-valid-" });
        try {
          yield* fs.makeDirectory(`${dir}/dist-ssr`, { recursive: true });
          yield* fs.writeFileString(
            `${dir}/dist-ssr/entry-server.js`,
            `export const renderSsr = async (input) => ({
              html: "<main>" + input.path + "</main>",
              head: "<title data-eui>Loaded</title>",
              hydration: "{}",
              locale: "en",
              style: "elegant",
            });`,
          );
          const renderer = yield* loadSsrRenderer(fs, path, `${dir}/dist`);
          if (Option.isNone(renderer)) return;
          return yield* renderer.value({
            path: "/docs/mcp",
            today: "2026-11-29",
            session: { _tag: "Anonymous" },
          });
        } finally {
          yield* fs.remove(dir, { recursive: true, force: true });
        }
      }),
    );
    expect(rendered).toEqual({
      html: "<main>/docs/mcp</main>",
      head: "<title data-eui>Loaded</title>",
      hydration: "{}",
      locale: "en",
      style: "elegant",
    });
  });

  test("ignores invalid sibling modules without renderSsr export", async () => {
    const loaded = await runFs(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectory({ prefix: "kvitbit-ssr-invalid-" });
        try {
          yield* fs.makeDirectory(`${dir}/web-ssr`, { recursive: true });
          yield* fs.writeFileString(`${dir}/web-ssr/entry-server.js`, "export const x = 1;");
          return yield* loadSsrRenderer(fs, path, `${dir}/web`);
        } finally {
          yield* fs.remove(dir, { recursive: true, force: true });
        }
      }),
    );
    expect(Option.isNone(loaded)).toBe(true);
  });
});

describe("SSR session resolution and Phase 2 data preloading", () => {
  test("returns Anonymous without cookie and Unknown when session deps are absent", async () => {
    const anon = await Effect.runPromise(resolveSsrSession(undefined, emptyDeps, undefined));
    expect(anon).toEqual({ _tag: "Anonymous" });

    const unknown = await Effect.runPromise(
      resolveSsrSession("better-auth.session=abc", emptyDeps, "pl"),
    );
    expect(unknown).toEqual({ _tag: "Unknown" });
  });

  test("preloads /android, /i/:token, and /invite/:token in-process with rate limiting", async () => {
    const sampleInvitePeek = await Effect.runPromise(makeSampleInvitePeek());
    const sampleSharedDoc = await Effect.runPromise(makeSampleSharedDoc());
    let openedEvents = 0;
    const limiter = await Effect.runPromise(
      RateLimiter.use((service) => Effect.succeed(service)).pipe(Effect.provide(RateLimiterMemory)),
    );
    const preloadDeps: SsrPreloadDeps = {
      shareLinks: Option.some({
        open: () => Effect.succeed(sampleSharedDoc),
      }),
      workspaces: Option.some({
        peekInvitation: () => Effect.succeed(sampleInvitePeek),
      }),
      limiter: Option.some(limiter),
      analytics: Option.some({
        capture: () =>
          Effect.sync(() => {
            openedEvents += 1;
          }),
      }),
      trustedProxyHops: 0,
      edge: { provider: "gcp" },
      visitorSecret: Redacted.make("test-visitor-secret"),
    };

    const androidReq = HttpServerRequest.fromWeb(new Request("http://localhost/android"));
    const androidData = await Effect.runPromise(
      preloadSsrPageData(
        "/android",
        "2026-11-29",
        undefined,
        androidReq,
        preloadDeps,
        sampleRelease,
      ),
    );
    expect(androidData).toEqual({ _tag: "AndroidRelease", release: sampleRelease });

    const shareReq = HttpServerRequest.fromWeb(
      new Request("http://localhost/i/tok-123", {
        headers: { "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X)" },
      }),
    );
    const shareData = await Effect.runPromise(
      preloadSsrPageData("/i/tok-123", "2026-11-29", undefined, shareReq, preloadDeps),
    );
    expect(shareData).toEqual({
      _tag: "Share",
      token: "tok-123",
      doc: expect.objectContaining({ number: "2026-0001" }),
    });
    expect(openedEvents).toBe(1);

    const inviteReq = HttpServerRequest.fromWeb(new Request("http://localhost/invite/inv-456"));
    const inviteData = await Effect.runPromise(
      preloadSsrPageData("/invite/inv-456", "2026-11-29", undefined, inviteReq, preloadDeps),
    );
    expect(inviteData).toEqual({
      _tag: "Invitation",
      token: "inv-456",
      peek: sampleInvitePeek,
    });

    const deniedDeps: SsrPreloadDeps = {
      ...preloadDeps,
      limiter: Option.some({
        consume: () =>
          Effect.succeed({
            allowed: false,
            limit: 120,
            remaining: 0,
            resetSeconds: 60,
            retryAfterSeconds: 60,
          }),
      }),
    };
    expect(
      await Effect.runPromise(
        preloadSsrPageData("/i/tok-123", "2026-11-29", undefined, shareReq, deniedDeps),
      ),
    ).toBeUndefined();
    expect(
      await Effect.runPromise(
        preloadSsrPageData("/invite/inv-456", "2026-11-29", undefined, inviteReq, deniedDeps),
      ),
    ).toBeUndefined();

    const otherData = await Effect.runPromise(
      preloadSsrPageData("/legal/terms", "2026-11-29", undefined, androidReq, preloadDeps),
    );
    expect(otherData).toBeUndefined();
  });
});
