import { describe, expect, test } from "bun:test";
import type { KeyValueService, LocalStoreService } from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Option from "effect/Option";

import type { PageCommand } from "../../src/app/commands";
import * as Android from "../../src/page/public/android.etsx";
import * as Onboarding from "../../src/page/public/onboarding.etsx";
import { anonymous, ctxFor, signedIn } from "../support";
import { testRunApi } from "../support/local-store";
import { mockWire, run } from "./wire";

const runWith = <M>(
  command: PageCommand<M> | undefined,
  store: Partial<LocalStoreService>,
): Promise<M> => {
  if (command?._tag !== "Effect") throw new Error("Expected a page effect command");
  return Effect.runPromise(
    command.effect.pipe(
      Effect.provide(testRunApi({ store })),
      Effect.provideService(FetchHttpClient.Fetch, globalThis.fetch),
    ),
  );
};

const release = {
  version: "1.2.3",
  versionCode: 10203,
  releasedAt: "2026-11-20T10:00:00Z",
  apkUrl: "/api/mobile/releases/1.2.3/apk",
  apkSha256: "aaaa1111bbbb2222",
  sizeBytes: 15_728_640,
  signingCertSha256: "cccc3333dddd4444",
  minAndroidSdk: 26,
  obtainiumUrl: "obtainium://add/https://kvitbit.com/api/mobile/releases/latest",
};

describe("Android release manifest over LocalStore.site", () => {
  const fetchRelease = async (response: Response) => {
    const requests: Array<string> = [];
    const fetch = mockWire((request) => {
      requests.push(
        `${request.method} ${new URL(request.url).pathname}${new URL(request.url).search}`,
      );
      return response;
    });
    try {
      const ctx = ctxFor({ route: { _tag: "AndroidDownload" }, locale: "en", session: anonymous });
      const message = await run(Android.init({ _tag: "AndroidDownload" }, ctx).commands?.[0]);
      return { message, requests };
    } finally {
      fetch.mockRestore();
    }
  };

  test("a 200 decodes the release", async () => {
    const { message, requests } = await fetchRelease(Response.json(release));
    expect(requests).toEqual(["GET /api/mobile/releases/latest?allowMissing=1"]);
    expect(message).toMatchObject({ _tag: "GotRelease", seq: 1, release: { version: "1.2.3" } });
  });

  test("a 404 means no release yet", async () => {
    const { message } = await fetchRelease(new Response(null, { status: 404 }));
    expect(message).toEqual(Android.Message.NoRelease({ seq: 1 }));
  });

  test("a 204 means no release yet", async () => {
    const { message } = await fetchRelease(new Response(null, { status: 204 }));
    expect(message).toEqual(Android.Message.NoRelease({ seq: 1 }));
  });

  test("other statuses and undecodable bodies fail", async () => {
    const failed = await fetchRelease(
      new Response("oops", { status: 503, headers: { "x-request-id": "req-503" } }),
    );
    expect(failed.message).toMatchObject({
      _tag: "FailedRelease",
      failure: { requestId: "req-503" },
    });
    const garbled = await fetchRelease(Response.json({ version: 1 }));
    expect(garbled.message._tag).toBe("FailedRelease");
  });
});

const memoryKeyValue = () => {
  const entries = new Map<string, string>();
  const keyValue: KeyValueService = {
    localPresence: (key) => Effect.sync(() => Option.some(entries.has(`local:${key}`))),
    get: (area, key) => Effect.sync(() => Option.fromNullishOr(entries.get(`${area}:${key}`))),
    set: (area, key, value) =>
      Effect.sync(() => {
        entries.set(`${area}:${key}`, value);
      }),
    remove: (area, key) =>
      Effect.sync(() => {
        entries.delete(`${area}:${key}`);
      }),
  };
  return { entries, keyValue };
};

describe("Onboarding draft in LocalStore.keyValue (session)", () => {
  const route: Onboarding.Route = { _tag: "Onboarding" };
  const ctx = ctxFor({ route, locale: "en", session: signedIn });
  const draftKey = `session:kb.onboarding.v1.${signedIn._tag === "SignedIn" ? signedIn.user.id : ""}`;

  test("an empty store restores no draft", async () => {
    const { keyValue } = memoryKeyValue();
    const restored = await runWith(Onboarding.init(route, ctx).commands?.[0], { keyValue });
    expect(restored).toEqual(Onboarding.Message.RestoredDraft({ draft: null }));
  });

  test("an unreadable stored draft restores nothing", async () => {
    const { entries, keyValue } = memoryKeyValue();
    entries.set(draftKey, "{not json");
    const restored = await runWith(Onboarding.init(route, ctx).commands?.[0], { keyValue });
    expect(restored).toEqual(Onboarding.Message.RestoredDraft({ draft: null }));
  });

  test("creating the workspace stores the draft, and the next visit restores it", async () => {
    const { entries, keyValue } = memoryKeyValue();
    const fetch = mockWire(() => Response.json({ code: "unavailable" }, { status: 503 }));
    try {
      let current = Onboarding.update(
        Onboarding.init(route, ctx).model,
        Onboarding.Message.RestoredDraft({ draft: null }),
        ctx,
      );
      for (const [field, value] of [
        ["legalName", "Draft Issuer"],
        ["workspaceName", "Draft Workspace"],
        ["street", "Main 1"],
        ["city", "Prague"],
        ["postalCode", "100 00"],
        ["iban", "CZ93 2010 0000 0020 0014 5399"],
        ["bic", "FIOBCZPPXXX"],
        ["invoicePattern", "INV-YYYY-NNNN"],
        ["invoiceStart", "42"],
      ] as const) {
        current = Onboarding.update(
          current.model,
          Onboarding.Message.ChangedField({ field, value }),
          ctx,
        );
      }
      const creating = Onboarding.update(
        current.model,
        Onboarding.Message.ClickedCreateWorkspace(),
        ctx,
      );
      const ready = Onboarding.update(creating.model, await run(creating.commands?.[0]), ctx);
      for (const command of ready.commands ?? []) await runWith(command, { keyValue });
      expect(entries.get(draftKey)).toContain("Draft Issuer");

      const restored = await runWith(Onboarding.init(route, ctx).commands?.[0], { keyValue });
      expect(restored).toMatchObject({
        _tag: "RestoredDraft",
        draft: { legalName: "Draft Issuer", workspaceName: "Draft Workspace" },
      });
    } finally {
      fetch.mockRestore();
    }
  });
});
