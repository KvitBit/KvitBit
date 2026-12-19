import { describe, expect, test } from "bun:test";
import { ContactId, TemplateId, WorkspaceId } from "@kvitbit/domain/contract";
import { replyOf } from "@kvitbit/local-adapters/remote";
import { ifMatchHeaders, UiError } from "@kvitbit/ui-port/api";
import type { Intent, Reply } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import type * as Schema from "effect/Schema";
import {
  CONTACT,
  contactJson,
  DOC,
  documentJson,
  intent,
  json,
  KEY,
  type Responder,
  USER,
  WS,
  withRemote,
} from "./harness";

const send = async (respond: Responder, sent: Intent, targetId: string | null = null) => {
  const remote = withRemote(respond);
  const result = await remote.run((r) => r.send(sent, targetId, Effect.succeed(true)));
  return { ...result, calls: remote.calls };
};

const update = (overrides: Partial<Intent> = {}) =>
  intent("contacts.update")({ payload: { name: "Acme" }, ...overrides });

/** `contacts.update` against one scripted response. */
const replyTo = async (status: number, body: Schema.Json): Promise<Reply> =>
  (await send(() => json(status)(body), update(), CONTACT)).reply;

describe("LocalRemote.send routes each kind to its endpoint", () => {
  const cases = [
    {
      create: "priceList.create" as const,
      edit: "priceList.update" as const,
      path: "price-list-items",
      method: "PUT",
      payload: { name: "Design", unitPrice: "100", currency: "CZK" },
      body: {
        id: CONTACT,
        name: "Design",
        description: null,
        unit: null,
        unitPrice: "100",
        currency: "CZK",
        vat: null,
        archived: false,
        revision: 4,
      },
      expectedFragment: '"name":"Design"',
    },
    {
      create: "expenses.record" as const,
      edit: "expenses.edit" as const,
      path: "expenses",
      method: "PATCH",
      payload: { status: "incomplete", note: "offline" },
      body: {
        id: CONTACT,
        revision: 4,
        status: "incomplete",
        supplier: null,
        supplierDocumentNumber: null,
        variableSymbol: null,
        issuedOn: null,
        taxableSupplyOn: null,
        dueOn: null,
        currency: null,
        total: null,
        vat: null,
        totals: null,
        selfAssessed: [],
        fx: null,
        totalCzk: null,
        deductibility: "full",
        deductibleVat: null,
        deductibleVatCzk: null,
        category: null,
        tags: [],
        note: "offline",
        attachments: [],
        payment: { settlement: "unpaid", paid: null, payments: 0 },
        createdAt: "2026-12-01T00:00:00Z",
        updatedAt: "2026-12-01T00:00:00Z",
      },
      expectedFragment: '"note":"offline"',
    },
  ];
  for (const { create, edit, path, method, payload, body, expectedFragment } of cases) {
    test(`${create} and ${edit} preserve the key, body and revision`, async () => {
      const created = await send(
        () => json(201)(body),
        intent(create)({ payload, expectedRevision: null }),
      );
      expect(created.reply).toEqual({ _tag: "Ok", id: CONTACT, revision: 4, body });
      expect(created.calls[0]?.headers.get("idempotency-key")).toBe(KEY);
      expect(created.calls[0]?.url.pathname).toBe(`/api/v1/workspaces/${WS}/${path}`);
      const updated = await send(() => json(200)(body), intent(edit)({ payload }), CONTACT);
      expect(updated.calls[0]?.method).toBe(method);
      expect(updated.calls[0]?.url.pathname).toBe(`/api/v1/workspaces/${WS}/${path}/${CONTACT}`);
      expect(updated.calls[0]?.headers.get("if-match")).toBe('"3"');
      expect(updated.calls[0]?.body).toContain(expectedFragment);
    });
  }

  test("contacts.create posts with the intent's Idempotency-Key and takes the new id", async () => {
    const result = await send(
      () => json(201)(contactJson),
      intent("contacts.create")({ payload: { name: "Acme s.r.o." }, expectedRevision: null }),
    );
    expect(result.reply).toEqual({ _tag: "Ok", id: CONTACT, revision: 4, body: contactJson });
    expect(result.error).toBeNull();
    const [call] = result.calls;
    expect(call?.method).toBe("POST");
    expect(call?.url.pathname).toBe(`/api/v1/workspaces/${WS}/contacts`);
    expect(call?.headers.get("idempotency-key")).toBe(KEY);
    expect(call?.headers.get("if-match")).toBeNull();
    expect(call?.body).toBe('{"name":"Acme s.r.o."}');
  });

  test("contacts.update puts with If-Match and names the target", async () => {
    const result = await send(() => json(200)(contactJson), update(), CONTACT);
    expect(result.reply).toEqual({ _tag: "Ok", id: CONTACT, revision: 4, body: contactJson });
    const [call] = result.calls;
    expect(call?.method).toBe("PUT");
    expect(call?.url.pathname).toBe(`/api/v1/workspaces/${WS}/contacts/${CONTACT}`);
    expect(call?.headers.get("if-match")).toBe('"3"');
    expect(call?.headers.get("idempotency-key")).toBeNull();
  });

  test("documents.createDraft posts the input and takes the draft's id", async () => {
    const payload = { kind: "proforma", contact: CONTACT, lines: [{ description: "Design" }] };
    const result = await send(
      () => json(201)(documentJson),
      intent("documents.createDraft")({ payload, expectedRevision: null }),
    );
    expect(result.reply).toEqual({ _tag: "Ok", id: DOC, revision: 6, body: documentJson });
    expect(result.calls[0]?.url.pathname).toBe(`/api/v1/workspaces/${WS}/documents`);
    expect(result.calls[0]?.headers.get("idempotency-key")).toBe(KEY);
  });

  test("documents.editDraft patches the draft with If-Match", async () => {
    const result = await send(
      () => json(200)(documentJson),
      intent("documents.editDraft")({ payload: { note: "x" }, expectedRevision: 5 }),
      DOC,
    );
    expect(result.reply).toEqual({ _tag: "Ok", id: DOC, revision: 6, body: documentJson });
    expect(result.calls[0]?.method).toBe("PATCH");
    expect(result.calls[0]?.url.pathname).toBe(`/api/v1/workspaces/${WS}/documents/${DOC}`);
    expect(result.calls[0]?.headers.get("if-match")).toBe('"5"');
  });

  test("documents.discardDraft deletes and a 204 is Ok with a null body", async () => {
    const result = await send(
      () => new Response(null, { status: 204 }),
      intent("documents.discardDraft")(),
      DOC,
    );
    expect(result.reply).toEqual({ _tag: "Ok", id: DOC, revision: null, body: null });
    expect(result.calls[0]?.method).toBe("DELETE");
  });

  test("workspace.updateSettings patches the Workspace settings", async () => {
    const result = await send(
      () => json(412)({ _tag: "PreconditionFailed", currentRevision: 9 }),
      intent("workspace.updateSettings")({ payload: { name: "Novák" } }),
    );
    expect(result.reply).toEqual({ _tag: "Http", status: 412, code: null, lostWorkspace: false });
    expect(result.error?._tag).toBe("PreconditionFailed");
    expect(result.calls[0]?.method).toBe("PATCH");
    expect(result.calls[0]?.url.pathname).toBe(`/api/v1/workspaces/${WS}/settings`);
    expect(result.calls[0]?.headers.get("if-match")).toBe('"3"');
  });

  test("branding.updateBranding patches the branding", async () => {
    const result = await send(
      () => json(409)({ _tag: "Conflict", reason: "revision_changed" }),
      intent("branding.updateBranding")({ payload: { footerText: null } }),
    );
    expect(result.reply).toEqual({
      _tag: "Http",
      status: 409,
      code: "revision_changed",
      lostWorkspace: false,
    });
    expect(result.calls[0]?.url.pathname).toBe(`/api/v1/workspaces/${WS}/branding`);
  });

  test("account.updatePreferences patches /me/preferences and is Ok for the user", async () => {
    const preferences = {
      locale: "en",
      theme: {
        mode: "system",
        style: "elegant",
        contrast: "standard",
        dynamicColor: true,
        source: null,
      },
      resolvedTheme: null,
      revision: 8,
    };
    const result = await send(
      () => json(200)(preferences),
      intent("account.updatePreferences")({
        scope: { _tag: "Account", userId: USER },
        payload: { locale: "en" },
      }),
    );
    expect(result.calls[0]?.method).toBe("PATCH");
    expect(result.calls[0]?.url.pathname).toBe("/api/v1/me/preferences");
    expect(result.reply).toMatchObject({ _tag: "Ok", id: USER, revision: 8 });
  });

  test("an update without a revision is refused locally as a 428", async () => {
    const result = await send(
      () => json(200)(contactJson),
      update({ expectedRevision: null }),
      CONTACT,
    );
    expect(result.calls).toHaveLength(0);
    expect(result.reply).toEqual({
      _tag: "Http",
      status: 428,
      code: "local.revision_missing",
      lostWorkspace: false,
    });
    expect(result.error?._tag).toBe("PreconditionRequired");
  });

  test("an Account kind outside the Account scope is undecodable", async () => {
    const result = await send(
      () => json(200)({}),
      intent("account.updatePreferences")({ payload: { locale: "en" } }),
    );
    expect(result.reply).toMatchObject({ code: "local.payload_undecodable" });
    expect(result.calls).toHaveLength(0);
  });

  test("the revision falls back to the ETag when the body has none", async () => {
    const result = await send(
      () => new Response(null, { status: 204, headers: { etag: '"11"' } }),
      intent("documents.discardDraft")(),
      DOC,
    );
    expect(result.reply).toEqual({ _tag: "Ok", id: DOC, revision: 11, body: null });
  });
});

describe("LocalRemote.send classifies every reply", () => {
  test("404 NotFound{Workspace} is lost access", async () => {
    expect(await replyTo(404, { _tag: "NotFound", entity: "Workspace", id: WS })).toEqual({
      _tag: "Http",
      status: 404,
      code: null,
      lostWorkspace: true,
    });
  });

  test("404 on the record is not lost access", async () => {
    expect(await replyTo(404, { _tag: "NotFound", entity: "Contact", id: CONTACT })).toEqual({
      _tag: "Http",
      status: 404,
      code: null,
      lostWorkspace: false,
    });
  });

  test("422 carries the first issue code", async () => {
    const issues = [{ path: ["ico"], code: "ico.checksum" }];
    expect(await replyTo(422, { _tag: "Invalid", issues })).toEqual({
      _tag: "Http",
      status: 422,
      code: "ico.checksum",
      lostWorkspace: false,
    });
  });

  test("401 carries the Unauthorized reason", async () => {
    expect(await replyTo(401, { _tag: "Unauthorized", reason: "expired" })).toEqual({
      _tag: "Http",
      status: 401,
      code: "expired",
      lostWorkspace: false,
    });
  });

  test("403 and 413 are Http", async () => {
    expect(await replyTo(403, { _tag: "Forbidden", action: "contact.write" })).toMatchObject({
      _tag: "Http",
      status: 403,
    });
    expect(await replyTo(413, { _tag: "PayloadTooLarge", limitBytes: 10 })).toMatchObject({
      _tag: "Http",
      status: 413,
    });
  });

  test("an undeclared 4xx is Http without a code", async () => {
    expect(await replyTo(418, { message: "teapot" })).toEqual({
      _tag: "Http",
      status: 418,
      code: null,
      lostWorkspace: false,
    });
  });

  test("429, 503 and 500 are Network", async () => {
    expect(await replyTo(429, { _tag: "RateLimited", retryAfterSeconds: 5 })).toEqual({
      _tag: "Network",
    });
    expect(await replyTo(503, { _tag: "Unavailable", dependency: "database" })).toEqual({
      _tag: "Network",
    });
    expect(
      await replyTo(500, { _tag: "InternalError", requestId: "req-1", message: "boom" }),
    ).toEqual({ _tag: "Network" });
  });

  test("a transport failure is Network with the Offline error", async () => {
    const result = await send(
      () => Promise.reject(new TypeError("fetch failed")),
      update(),
      CONTACT,
    );
    expect(result.reply).toEqual({ _tag: "Network" });
    expect(result.error?._tag).toBe("Offline");
  });

  test("a 2xx whose body does not decode is Http unexpected_body with that status", async () => {
    expect(await replyTo(200, { nonsense: true })).toEqual({
      _tag: "Http",
      status: 200,
      code: "unexpected_body",
      lostWorkspace: false,
    });
  });

  test("a create whose body has no id is unexpected_body", async () => {
    const { id: _, ...withoutId } = contactJson;
    const result = await send(
      () => json(201)(withoutId),
      intent("contacts.create")({ payload: { name: "Acme" } }),
    );
    expect(result.reply).toEqual({
      _tag: "Http",
      status: 201,
      code: "unexpected_body",
      lostWorkspace: false,
    });
  });

  test("an undecodable stored payload is sent nowhere", async () => {
    const result = await send(
      () => json(200)(contactJson),
      intent("contacts.create")({ payload: 5 }),
    );
    expect(result.reply).toEqual({
      _tag: "Http",
      status: 422,
      code: "local.payload_undecodable",
      lostWorkspace: false,
    });
    expect(result.calls).toHaveLength(0);
  });

  test("an update without a target id, or a Workspace kind in the Account scope, is undecodable", async () => {
    const noTarget = await send(() => json(200)(contactJson), update(), null);
    expect(noTarget.reply).toMatchObject({ code: "local.payload_undecodable" });
    const wrongScope = await send(
      () => json(200)(contactJson),
      update({ scope: { _tag: "Account", userId: USER } }),
      CONTACT,
    );
    expect(wrongScope.reply).toMatchObject({ code: "local.payload_undecodable" });
    expect(wrongScope.calls).toHaveLength(0);
  });
});

describe("replyOf", () => {
  test("no response is Network; a request the client could not build blocks", () => {
    expect(replyOf(UiError.offline)).toEqual({ _tag: "Network" });
    expect(replyOf(UiError.timeout)).toEqual({ _tag: "Network" });
    expect(replyOf(UiError.unexpected())).toEqual({
      _tag: "Http",
      status: 422,
      code: "local.request_unsendable",
      lostWorkspace: false,
    });
  });
});

describe("offline template and inbox writes", () => {
  const payload = {
    name: "Monthly",
    kind: "invoice",
    contact: CONTACT,
    lines: [{ description: "Service" }] as const,
  };
  const schedule = {
    id: "0193a000-0000-7000-8000-000000000811",
    every: { months: 1 },
    startOn: "2026-01-01",
    endOn: null,
    issueAs: "invoice",
    autoSend: true,
    nextOccurrence: "2026-12-01",
    paused: false,
    pausedReason: null,
    pausedError: null,
  };
  const saved = {
    id: DOC,
    revision: 4,
    archived: false,
    schedule: null,
    name: payload.name,
    input: payload,
  };
  const scheduledRequest = {
    params: { workspaceId: WorkspaceId.make(WS), templateId: TemplateId.make(DOC) },
    headers: ifMatchHeaders(3),
    payload: { ...payload, kind: "invoice" as const, contact: ContactId.make(CONTACT) },
  };
  test("the online facade refuses unscheduled template edits before PUT", async () => {
    const remote = withRemote(() => json(200)(saved));
    const outcome = await remote.run((r) =>
      r
        .online(() => Effect.void)
        .templates.update(scheduledRequest)
        .pipe(Effect.exit),
    );
    expect(Arr.map(remote.calls, (call) => call.method)).toEqual(["GET"]);
    expect(outcome._tag).toBe("Failure");
  });
  test("scheduled edits repeat the guard after reading and preserve If-Match", async () => {
    const remote = withRemote(() => json(200)({ ...saved, schedule }));
    let guards = 0;
    await remote.run((r) =>
      r
        .online(() =>
          Effect.sync(() => {
            guards++;
          }),
        )
        .templates.update(scheduledRequest),
    );
    expect(guards).toBe(2);
    expect(Arr.map(remote.calls, (call) => call.method)).toEqual(["GET", "PUT"]);
    expect(remote.calls[1]?.headers.get("if-match")).toBe('"3"');
  });
  test("creates only a template with the original key, then updates against the queued revision", async () => {
    const created = await send(
      () => json(201)(saved),
      intent("templates.create")({ payload, expectedRevision: null }),
    );
    expect(created.reply).toMatchObject({ _tag: "Ok", id: DOC, revision: 4 });
    expect(created.calls[0]?.headers.get("idempotency-key")).toBe(KEY);
    const updated = await send(
      () => json(200)(saved),
      intent("templates.update")({ payload }),
      DOC,
    );
    expect(Arr.map(updated.calls, (call) => call.method)).toEqual(["GET", "PUT"]);
    expect(updated.calls[1]?.headers.get("if-match")).toBe('"3"');
    expect(updated.reply).toMatchObject({ _tag: "Ok", id: DOC, revision: 4 });
  });
  test("a session change during preflight cancels the write", async () => {
    const remote = withRemote(() => json(200)(saved));
    const result = await remote.run((r) =>
      r.send(intent("templates.update")({ payload }), DOC, Effect.succeed(false)),
    );
    expect(result.error).toEqual(UiError.cancelled);
    expect(Arr.map(remote.calls, (call) => call.method)).toEqual(["GET"]);
  });
  test("a schedule attached before reconnect stops even a user-retried edit", async () => {
    const result = await send(
      () => json(200)({ ...saved, schedule }),
      intent("templates.update")({ payload, expectedRevision: 4 }),
      DOC,
    );
    expect(result.reply).toMatchObject({ _tag: "Http", status: 412 });
    expect(Arr.map(result.calls, (call) => call.method)).toEqual(["GET"]);
  });
  test("removal only detaches by revision, never sets or resumes a schedule", async () => {
    const result = await send(() => json(200)(saved), intent("templates.removeSchedule")(), DOC);
    expect(result.reply).toMatchObject({ _tag: "Ok", revision: 4 });
    expect(Arr.map(result.calls, (call) => call.method)).toEqual(["DELETE"]);
    expect(result.calls[0]?.headers.get("if-match")).toBe('"3"');
    expect(result.calls[0]?.url.pathname).toEndWith("/templates/" + DOC + "/schedule");
  });
  test("a read acknowledgement targets one notification in account scope", async () => {
    const result = await send(
      () => new Response(null, { status: 204 }),
      intent("notifications.markRead")({
        scope: { _tag: "Account", userId: USER },
        payload: DOC,
        expectedRevision: null,
      }),
    );
    expect(result.reply).toMatchObject({ _tag: "Ok", body: null });
    expect(result.calls[0]?.url.pathname).toEndWith("/notifications/" + DOC + "/read");
  });

  test("idempotent config writes route to their PATCH endpoints without If-Match", async () => {
    const accountPrefs = {
      preferences: [],
      timeZone: "Europe/Prague",
      quietHours: { enabled: false, start: "22:00", end: "07:00" },
    };
    const accountResult = await send(
      () => json(200)(accountPrefs),
      intent("notifications.updatePreferences")({
        scope: { _tag: "Account", userId: USER },
        payload: { timeZone: "Europe/Prague" },
        expectedRevision: null,
      }),
    );
    expect(accountResult.reply).toMatchObject({ _tag: "Ok" });
    expect(accountResult.calls[0]?.method).toBe("PATCH");
    expect(accountResult.calls[0]?.url.pathname).toEndWith("/account/notification-preferences");

    const wsPrefs = { preferences: [] };
    const wsPrefsResult = await send(
      () => json(200)(wsPrefs),
      intent("workspaceNotifications.updatePreferences")({
        payload: { preferences: [{ topic: "member.joined", channel: "email", enabled: false }] },
        expectedRevision: null,
      }),
    );
    expect(wsPrefsResult.reply).toMatchObject({ _tag: "Ok" });
    expect(wsPrefsResult.calls[0]?.method).toBe("PATCH");
    expect(wsPrefsResult.calls[0]?.url.pathname).toEndWith("/notification-preferences");

    const webhook = {
      id: DOC,
      name: "Hook",
      url: "https://hooks.example.test/v1",
      topics: ["member.joined"],
      enabled: false,
      lastDeliveredAt: null,
      lastError: null,
      previousSecretExpiresAt: null,
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    const webhookResult = await send(
      () => json(200)(webhook),
      intent("workspaceWebhooks.updateWebhook")({
        payload: { enabled: false },
        expectedRevision: null,
      }),
      DOC,
    );
    expect(webhookResult.reply).toMatchObject({ _tag: "Ok" });
    expect(webhookResult.calls[0]?.method).toBe("PATCH");
    expect(webhookResult.calls[0]?.url.pathname).toEndWith(`/webhooks/${DOC}`);

    const feed = {
      id: DOC,
      bankAccountId: DOC,
      configured: true,
      enabled: true,
      address: "bank.token12345678901234567890abcd@kvitbit.com",
      tokenEpoch: 1,
      allowForwarded: false,
      allowedSenders: [],
      lastReceivedAt: null,
      lastOutcome: null,
      revision: 2,
    };
    const feedResult = await send(
      () => json(200)(feed),
      intent("bankMovements.updateFeed")({
        payload: { enabled: true },
        expectedRevision: null,
      }),
      DOC,
    );
    expect(feedResult.reply).toMatchObject({ _tag: "Ok", revision: 2 });
    expect(feedResult.calls[0]?.method).toBe("PATCH");
    expect(feedResult.calls[0]?.url.pathname).toEndWith(`/bank-mail/feeds/${DOC}`);
  });
});
