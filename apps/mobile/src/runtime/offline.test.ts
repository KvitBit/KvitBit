import { expect, spyOn, test } from "bun:test";
import { WorkspaceId } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Str from "effect/String";
import * as Network from "expo-network";
import { credentialsFor, makeSessionApiRunner, type SessionApiRunner } from "./api-client-runtime";

const workspaceId = WorkspaceId.make("01930000-0000-7000-8000-000000000716");
const scope = { _tag: "Workspace", workspaceId } as const;
const recent = {
  id: "01930000-0000-7000-8000-000000000101",
  roles: ["customer"],
  name: "Recent",
  ico: null,
  dic: null,
  legalForm: null,
  address: { street: null, city: null, postalCode: null, country: "CZ" },
  billingEmails: [],
  phone: null,
  note: null,
  defaults: {},
  registryFetchedAt: null,
  archived: false,
  revision: 1,
};
const older = { ...recent, id: "01930000-0000-7000-8000-000000000102", name: "Older" };
const read = (runner: SessionApiRunner, id: string) =>
  runner.store((store) => store.get({ workspaceId, collection: "contacts", id }));

// A cursor separates the older detail from the bootstrap page. Only an explicit visit warms it.
const fixture = (creates: string[]) =>
  Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname;
      if (Str.endsWith(path, "/changes"))
        return Response.json({ changes: [], nextCursor: "0", hasMore: false, tag: "feed-v1" });
      if (Str.endsWith(path, "/contacts") && request.method === "POST") {
        creates.push(request.headers.get("idempotency-key") ?? "");
        return Response.json(
          { ...recent, id: "01930000-0000-7000-8000-000000000103", name: "Queued" },
          { status: 201 },
        );
      }
      if (Str.endsWith(path, "/contacts"))
        return Response.json({ items: [recent], nextCursor: "more" });
      if (Str.endsWith(path, `/contacts/${older.id}`)) return Response.json(older);
      if (Str.endsWith(path, "/price-list-items")) return Response.json([]);
      if (Str.endsWith(path, "/expenses") || Str.endsWith(path, "/documents"))
        return Response.json({ items: [], nextCursor: null });
      return new Response(null, { status: 404 });
    },
  });

test("native restart keeps visited details and edits, then drains only for the same account", async () => {
  const creates: string[] = [];
  using live = fixture(creates);
  using offline = fixture(creates);
  const disconnected = offline.url.origin;
  await offline.stop(true);
  const runners: SessionApiRunner[] = [];
  const open = (origin: string, userId = "native-716") => {
    const runner = makeSessionApiRunner({
      origin,
      userId,
      credentials: credentialsFor("fixture"),
      acceptLanguage: () => "en",
    });
    runners.push(runner);
    return runner;
  };
  try {
    const cold = open(disconnected);
    expect(await read(cold, recent.id)).toMatchObject({ _tag: "Err", error: { _tag: "Offline" } });
    await cold.dispose();
    const first = open(live.url.origin);
    await first.session((s) => s.activate("native-716"));
    await first.session((s) => s.sync(workspaceId));
    expect(await read(first, older.id)).toMatchObject({
      _tag: "Ok",
      value: { source: "server", value: older },
    });
    await first.dispose();
    const restarted = open(disconnected);
    for (const row of [recent, older]) {
      expect(await read(restarted, row.id)).toMatchObject({
        _tag: "Ok",
        value: { source: "cache", value: row },
      });
    }
    expect(await read(restarted, "01930000-0000-7000-8000-000000000104")).toMatchObject({
      _tag: "Err",
      error: { _tag: "Offline" },
    });
    using network = spyOn(Network, "getNetworkStateAsync").mockResolvedValue({
      isConnected: false,
      isInternetReachable: false,
    });
    const queued = await restarted.store((store) =>
      store.write("contacts.create", { workspaceId, payload: { name: "Queued" } }),
    );
    if (queued._tag !== "Ok" || queued.value._tag !== "Queued")
      throw new Error("Expected a durable offline create");
    await restarted.dispose();
    expect(creates).toEqual([]);
    network.mockRestore();
    const recovered = open(live.url.origin);
    const drained = await recovered.store((store) =>
      store.outbox(scope).pipe(
        Effect.repeat({
          schedule: Schedule.spaced("10 millis"),
          until: (rows) => rows.length === 0,
        }),
        Effect.timeout("3 seconds"),
      ),
    );
    expect(drained).toMatchObject({ _tag: "Ok", value: [] });
    expect(creates).toEqual([queued.value.intent.requestKey]);
    // Switch accounts without signing out. The next principal must not see the
    // old cache or submit the previous user's pending write.
    using disconnectedAgain = spyOn(Network, "getNetworkStateAsync").mockResolvedValue({
      isConnected: false,
      isInternetReachable: false,
    });
    const privateEdit = await recovered.store((store) =>
      store.write("contacts.create", {
        workspaceId,
        payload: { name: "Private" },
      }),
    );
    expect(privateEdit).toMatchObject({ _tag: "Ok", value: { _tag: "Queued" } });
    await recovered.dispose();
    disconnectedAgain.mockRestore();
    const connected = open(live.url.origin, "native-other");
    expect(await connected.session((s) => s.activate("native-other"))).toMatchObject({
      _tag: "Ok",
    });
    expect(await connected.session((s) => s.sync(workspaceId))).toMatchObject({ _tag: "Ok" });
    expect(await connected.store((store) => store.outbox(scope))).toMatchObject({
      _tag: "Ok",
      value: [],
    });
    expect(creates).toEqual([queued.value.intent.requestKey]);
    await connected.dispose();

    const other = open(disconnected, "native-other");
    expect(await read(other, older.id)).toMatchObject({ _tag: "Err", error: { _tag: "Offline" } });
    expect(await read(other, recent.id)).toMatchObject({
      _tag: "Ok",
      value: { source: "cache", value: recent },
    });
    expect(await other.session((s) => s.signOut("discardUnsynced"))).toMatchObject({ _tag: "Ok" });
  } finally {
    await Promise.all(Arr.map(runners, (runner) => runner.dispose()));
  }
});
