import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  NotificationPage,
  NotificationPreferences,
  type NotificationPreferencesPatch,
  WorkspaceNotificationPreferences,
  type WorkspaceNotificationPreferencesPatch,
} from "@kvitbit/api-contract";
import { CoreStore, NotificationsRepo } from "@kvitbit/core";
import { AlertEventId, NotificationId, UserId, WorkspaceId } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as SqlClient from "effect/sql/SqlClient";
import { as, type Harness, json, makeHarness, type TestUser } from "./harness";

const NOTICE_VERSION_RE = /^[0-9a-f]{16}$/;
const decodeNoticeVersions = Fn.flow(
  Schema.decodeUnknownEffect(
    Schema.Struct({
      notices: Schema.Array(Schema.Struct({ id: Schema.String, version: Schema.String })),
    }),
  ),
  Effect.runSync,
);
const decodePage = Fn.flow(Schema.decodeUnknownEffect(NotificationPage), Effect.runSync);
const decodeWorkspacePreferences = Fn.flow(
  Schema.decodeUnknownEffect(WorkspaceNotificationPreferences),
  Effect.runSync,
);
const decodePreferences = Fn.flow(
  Schema.decodeUnknownEffect(NotificationPreferences),
  Effect.runSync,
);

const findPref = (
  prefs: ReadonlyArray<{ readonly topic: string; readonly channel: string }>,
  pred: (p: { readonly topic: string; readonly channel: string }) => boolean,
) => Option.getOrUndefined(Arr.findFirst(prefs, pred));

let h: Harness;
let olga: TestUser;
let workspaceId: string;

const OTHER_WORKSPACE = "01900000-0000-7000-8000-00000000ff01";
const id = (n: number) => `01900000-0000-7000-8000-${Str.padStart(12, "0")(String(n))}`;

const insert = (n: number, user: TestUser, workspace: string, createdAt: string) =>
  h.run(
    Effect.flatMap(
      Effect.all([CoreStore, NotificationsRepo], { concurrency: 1 }),
      ([store, repo]) =>
        store.transaction(
          repo.insertNotification({
            id: NotificationId.make(id(n)),
            workspaceId: WorkspaceId.make(workspace),
            revision: 1,
            alertEventId: AlertEventId.make(id(100 + n)),
            userId: UserId.make(user.id),
            topic: "member.joined",
            severity: "info",
            params: { topic: "member.joined" },
            resourceType: null,
            resourceId: null,
            inAppVisible: true,
            digestedAt: null,
            readAt: null,
            archivedAt: null,
            createdAt,
          }),
        ),
    ),
  );

const get = (path: string, headers: Record<string, string> = as.mobile(olga)) =>
  h.fetch(`/api/v1${path}`, { headers });
const post = (path: string) =>
  h.fetch(`/api/v1${path}`, { method: "POST", headers: as.mobile(olga) });

beforeEach(async () => {
  h = makeHarness();
  olga = h.addUser("Olga");
  workspaceId = (await h.createWorkspace(olga)).workspaceId;
  await insert(1, olga, workspaceId, "2026-11-20T10:00:00.000Z");
  await insert(2, olga, workspaceId, "2026-11-21T10:00:00.000Z");
  await insert(3, olga, workspaceId, "2026-11-22T10:00:00.000Z");
  // Not a member of this Workspace: never visible.
  await insert(4, olga, OTHER_WORKSPACE, "2026-11-23T10:00:00.000Z");
});
afterEach(async () => {
  await h.dispose();
});

describe("notifications group", () => {
  test("lists newest first with keyset paging, only live memberships", async () => {
    const first = await get("/notifications?limit=2");
    expect(first.status).toBe(200);
    const page1 = decodePage(await first.json());
    expect(Arr.map(page1.items, (i): string => i.id)).toEqual([id(3), id(2)]);
    const second = await get(
      `/notifications?limit=2&cursor=${encodeURIComponent(page1.nextCursor ?? "")}`,
    );
    expect(await second.json()).toMatchObject({ items: [{ id: id(1) }], nextCursor: null });
  });

  test("malformed cursor is 422", async () => {
    expect((await get("/notifications?cursor=nope")).status).toBe(422);
    for (const cursor of [`x~${id(1)}`, "2026-11-20T10:00:00.000Z~y"]) {
      expect((await get(`/notifications?cursor=${encodeURIComponent(cursor)}`)).status).toBe(422);
    }
  });

  test("unread count honours If-None-Match and changes after markRead", async () => {
    const res = await get("/notifications/unread-count");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ count: 3 });
    const etag = res.headers.get("etag") ?? "";
    expect(etag).not.toBe("");
    const same = await get("/notifications/unread-count", {
      ...as.mobile(olga),
      "if-none-match": etag,
    });
    expect(same.status).toBe(304);

    expect((await post(`/notifications/${id(2)}/read`)).status).toBe(204);
    const after = await get("/notifications/unread-count", {
      ...as.mobile(olga),
      "if-none-match": etag,
    });
    expect(after.status).toBe(200);
    expect(await after.json()).toEqual({ count: 2 });
    const unread = await (await get("/notifications?unread=true")).json();
    expect(unread).toMatchObject({ items: [{ id: id(3) }, { id: id(1) }] });
  });

  test("markRead of another Workspace's row is 404; read-all reports updates", async () => {
    expect((await post(`/notifications/${id(4)}/read`)).status).toBe(404);
    const res = await post("/notifications/read-all");
    expect(await res.json()).toEqual({ updated: 3 });
    expect(await (await get("/notifications/unread-count")).json()).toEqual({ count: 0 });
  });

  test("operational preferences default on, business topics opt-in; mandatory in-app cannot be disabled", async () => {
    const initial = decodePreferences(
      await (await get("/account/notification-preferences")).json(),
    );
    expect(
      findPref(initial.preferences, (p) => p.topic === "member.joined" && p.channel === "email"),
    ).toMatchObject({ enabled: true, mandatory: false });
    expect(
      findPref(initial.preferences, (p) => p.topic === "document.issued" && p.channel === "email"),
    ).toMatchObject({ enabled: false, mandatory: false });
    expect(
      findPref(
        initial.preferences,
        (p) => p.topic === "document.delivery_failed" && p.channel === "in_app",
      ),
    ).toMatchObject({ enabled: true, mandatory: true });

    const patchPrefs = (body: typeof NotificationPreferencesPatch.Encoded) =>
      h.fetch("/api/v1/account/notification-preferences", {
        ...json(body),
        method: "PATCH",
        headers: { "content-type": "application/json", ...as.mobile(olga) },
      });
    const refused = await patchPrefs({
      preferences: [{ topic: "document.delivery_failed", channel: "in_app", enabled: false }],
    });
    expect(refused.status).toBe(422);
    const ok = await patchPrefs({
      preferences: [{ topic: "member.joined", channel: "email", enabled: false }],
    });
    expect(ok.status).toBe(200);
    const saved = decodePreferences(await ok.json());
    expect(
      findPref(saved.preferences, (p) => p.topic === "member.joined" && p.channel === "email"),
    ).toMatchObject({ enabled: false, mandatory: false });
  });

  test("timing round-trips; unknown zone is 422; webhook and push stay instant", async () => {
    const patch = (body: typeof NotificationPreferencesPatch.Encoded) =>
      h.fetch("/api/v1/account/notification-preferences", {
        ...json(body),
        method: "PATCH",
        headers: { "content-type": "application/json", ...as.mobile(olga) },
      });
    const initial = decodePreferences(
      await (await get("/account/notification-preferences")).json(),
    );
    expect(initial.timeZone).toBe("Europe/Prague");
    expect(initial.quietHours.enabled).toBe(false);

    const quietHours = { enabled: true, start: "21:30", end: "06:45" };
    const ok = await patch({ timeZone: "America/New_York", quietHours });
    expect(ok.status).toBe(200);
    const reread = decodePreferences(await (await get("/account/notification-preferences")).json());
    expect(reread).toMatchObject({ timeZone: "America/New_York", quietHours });

    expect((await patch({ timeZone: "Mars/Olympus_Mons" })).status).toBe(422);
    const webhook = await patch({
      preferences: [
        { topic: "member.joined", channel: "webhook", enabled: true, digestMode: "daily" },
      ],
    });
    expect(webhook.status).toBe(200);

    const digests = await patch({
      preferences: [
        { topic: "member.joined", channel: "email", enabled: true, digestMode: "daily" },
        { topic: "member.joined", channel: "push", enabled: true, digestMode: "daily" },
      ],
    });
    expect(digests.status).toBe(200);
    const saved = decodePreferences(
      await (await get("/account/notification-preferences")).json(),
    ).preferences;
    const of = (channel: string) =>
      findPref(saved, (p) => p.topic === "member.joined" && p.channel === channel);
    expect(of("email")).toMatchObject({ digestMode: "daily" });
    expect(of("push")).toMatchObject({ digestMode: "instant" });
    expect(of("webhook")).toMatchObject({ enabled: true, digestMode: "instant" });
  });

  test("workspace overrides: override, inherit, mandatory in-app disable is 422", async () => {
    const path = `/api/v1/workspaces/${workspaceId}/notification-preferences`;
    const headers = as.mobile(olga);
    const read = async () => {
      const res = await h.fetch(path, { headers });
      expect(res.status).toBe(200);
      const body: unknown = await res.json();
      return decodeWorkspacePreferences(body).preferences;
    };
    const patch = (body: typeof WorkspaceNotificationPreferencesPatch.Encoded) =>
      h.fetch(path, {
        ...json(body),
        method: "PATCH",
        headers: { "content-type": "application/json", ...headers },
      });
    const isJoinedEmail = (p: { readonly topic: string; readonly channel: string }) =>
      p.topic === "member.joined" && p.channel === "email";

    expect(findPref(await read(), isJoinedEmail)).toMatchObject({ inherited: true, enabled: true });

    const overridden = await patch({
      preferences: [
        { topic: "member.joined", channel: "email", enabled: false, digestMode: "weekly" },
      ],
    });
    expect(overridden.status).toBe(200);
    expect(findPref(await read(), isJoinedEmail)).toMatchObject({
      inherited: false,
      enabled: false,
      digestMode: "weekly",
    });

    const inherited = await patch({
      preferences: [{ topic: "member.joined", channel: "email", inherit: true }],
    });
    expect(inherited.status).toBe(200);
    expect(findPref(await read(), isJoinedEmail)).toMatchObject({ inherited: true, enabled: true });

    const refused = await patch({
      preferences: [{ topic: "document.delivery_failed", channel: "in_app", enabled: false }],
    });
    expect(refused.status).toBe(422);
  });

  test("API keys are refused (session only)", async () => {
    const res = await get("/notifications", as.apiKey(olga, workspaceId, ["documents:read"]));
    expect(res.status).toBe(401);
  });

  test("web cookie sessions work; no system notice by default", async () => {
    const res = await get("/system-notices", as.web(olga));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ notices: [] });
  });

  test("a failed System Notices read falls back to no notices", async () => {
    await h.run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`DROP TABLE system_notices`;
      }),
    );
    const res = await get("/system-notices");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ notices: [] });
  });

  test("active system notices are read live from the table", async () => {
    await h.run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`
          INSERT INTO system_notices (id, severity, body_cs, body_en, starts_at, ends_at, dismissible)
          VALUES
            ('00000000-0000-4000-8000-000000000001', 'warning', 'Údržba', 'Maintenance', now() - interval '1 hour', NULL, false),
            ('00000000-0000-4000-8000-000000000002', 'critical', 'Výpadek', 'Outage', now() - interval '1 hour', now() + interval '1 hour', true),
            ('00000000-0000-4000-8000-000000000003', 'info', 'Konec', 'Ended', now() - interval '2 hours', now() - interval '1 hour', true),
            ('00000000-0000-4000-8000-000000000004', 'info', 'Později', 'Later', now() + interval '1 hour', NULL, true)`;
      }),
    );
    const first = await (await get("/system-notices")).json();
    expect(first).toEqual({
      notices: [
        {
          id: "00000000-0000-4000-8000-000000000002",
          version: expect.stringMatching(NOTICE_VERSION_RE),
          severity: "critical",
          dismissible: true,
          text: { cs: "Výpadek", en: "Outage" },
        },
        {
          id: "00000000-0000-4000-8000-000000000001",
          version: expect.stringMatching(NOTICE_VERSION_RE),
          severity: "warning",
          dismissible: false,
          text: { cs: "Údržba", en: "Maintenance" },
        },
      ],
    });
    // Deterministic across reads; editing body or severity rotates the version.
    const second = await (await get("/system-notices")).json();
    expect(second).toEqual(first);
    await h.run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`
          UPDATE system_notices
          SET body_en = 'Updated outage'
          WHERE id = '00000000-0000-4000-8000-000000000002'`;
      }),
    );
    const updated = await (await get("/system-notices")).json();
    const beforeVersions = decodeNoticeVersions(first).notices;
    const afterVersions = decodeNoticeVersions(updated).notices;
    expect(afterVersions[0]?.version).not.toBe(beforeVersions[0]?.version);
    expect(afterVersions[1]?.version).toBe(beforeVersions[1]?.version);
  });
});
