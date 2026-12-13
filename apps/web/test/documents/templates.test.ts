import { describe, expect, test } from "bun:test";
import { Html, HtmlServer } from "@effect/ui/html";
import { Forbidden, IsoDate, TemplateId, Unavailable } from "@kvitbit/domain";
import { createSend, renderActions } from "@kvitbit/effect-ui-jsx/runtime";
import { Api } from "@kvitbit/ui-port";
import type { LookupKind, LookupRequest, LookupValue } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { failureFromUnknown } from "../../src/app/api";
import { routes as demoRoutes } from "../../src/demo/documents";
import { match } from "../../src/demo/router";
import { DEMO_WORKSPACE } from "../../src/demo/shell";
import { TemplateViewData } from "../../src/page/documents/shared.etsx";
import * as Templates from "../../src/page/documents/templates.etsx";
import { ctxFor, renderPath, WS } from "../support";
import {
  jsonDocument,
  queuingStore,
  type RecordedWrite,
  runCommand,
  sampleProforma,
  sessionWithRole,
} from "./fixtures";

const requestKeyPattern = /^[0-9a-f-]{36}$/;

const TPL_ID = TemplateId.make("0193a000-0000-7000-8000-000000000801");

const sampleTemplate = Effect.runSync(
  Schema.decodeEffect(TemplateViewData)({
    id: TPL_ID,
    name: "Měsíční podpora webu",
    revision: 2,
    archived: false,
    input: {
      name: "Měsíční podpora webu",
      kind: "invoice",
      contact: "0193a000-0000-7000-8000-000000000201",
      currency: "CZK",
      due: { inDays: 14 },
      paymentMethod: "bank_transfer",
      pricesIncludeVat: false,
      lines: [
        {
          description: "Podpora",
          quantity: BigDecimal.fromBigInt(1n),
          unit: "měs",
          unitPrice: BigDecimal.fromBigInt(12000n),
          vat: "standard",
        },
      ],
    },
    schedule: {
      id: "0193a000-0000-7000-8000-000000000811",
      every: { months: 1 },
      startOn: "2026-01-01",
      endOn: null,
      issueAs: "invoice",
      autoSend: true,
      nextOccurrence: "2026-12-01",
      paused: true,
      pausedReason: "fx.rate_missing",
      pausedError: null,
    },
  }),
);

function offlineWithCachedTemplate<K extends LookupKind>(
  request: LookupRequest<K>,
): Effect.Effect<LookupValue<K>, Api.UiError>;
function offlineWithCachedTemplate(request: LookupRequest): Effect.Effect<unknown, Api.UiError> {
  if (request.kind !== "templates" || request.policy === "serverOnly")
    return Effect.fail(Api.UiError.offline);
  return Effect.succeed([sampleTemplate]);
}

const renderTemplates = (model: Templates.Model, ctx: ReturnType<typeof ctxFor>) => {
  const send = createSend<Templates.Message>(Symbol("TemplatesTest"));
  const component = Html.component({
    name: "TemplatesTest",
    model: Templates.Model,
    message: Templates.Message,
  }).make({
    init: () => model,
    update: ($) => $.model,
    view: (h, current) => renderActions(h, Templates.view(current, ctx, send)),
  });
  return Effect.runPromise(HtmlServer.renderToHtml(component, {}));
};

describe("Templates & Recurring page (Screen 12)", () => {
  const listRoute: Templates.Route = { _tag: "Templates", ws: WS };
  const editRoute: Templates.Route = { _tag: "Template", ws: WS, id: TPL_ID, tab: "schedule" };

  test("template and schedule reloads require server validation, including a failed reload retry", async () => {
    const ctx = ctxFor({ route: editRoute, locale: "en" });
    const { model } = Templates.init(editRoute, ctx);
    for (const message of [
      Templates.Message.ClickedReloadTemplateAutosave(),
      Templates.Message.ClickedReloadScheduleAutosave(),
      Templates.Message.ClickedRetry(),
      Templates.Message.MutationSucceeded({ toast: "Schedule removed", reload: true }),
    ]) {
      const reload = Templates.update(model, message, ctx);
      const load = reload.commands?.[0];
      if (load === undefined) throw new Error("Missing reload command");
      const policies: string[] = [];
      const reply = await runCommand({
        commands: [load],
        store: {
          lookup: (request) => {
            policies.push(request.policy ?? "cacheFirst");
            return Effect.fail(Api.UiError.offline);
          },
        },
      });
      expect(policies).toEqual(["serverOnly"]);
      expect(reply._tag).toBe("Failed");
    }
  });

  test("create and archive destinations revalidate the template list before displaying it", async () => {
    for (const route of [editRoute, listRoute]) {
      const open = Templates.init(route, ctxFor({ route, locale: "en" }));
      const load = open.commands?.[0];
      if (load === undefined) throw new Error("Missing destination lookup");
      const policies: string[] = [];
      await runCommand({
        commands: [load],
        store: {
          lookup: (request) => {
            policies.push(request.policy ?? "cacheFirst");
            return Effect.fail(Api.UiError.offline);
          },
        },
      });
      expect(policies).toEqual(["networkFirst"]);
    }
  });

  test("a conflict reload locks both forms until the server response arrives", async () => {
    const ctx = ctxFor({ route: editRoute, locale: "en" });
    const reply = (seq: number, activeTemplate: TemplateViewData) =>
      Templates.Message.Loaded({
        seq,
        data: { activeTemplate, templates: [activeTemplate], contacts: [], sourceDoc: null },
      });
    const original = Templates.update(
      Templates.init(editRoute, ctx).model,
      reply(1, sampleTemplate),
      ctx,
    ).model;
    const waiting = Templates.update(
      original,
      Templates.Message.ClickedReloadScheduleAutosave(),
      ctx,
    ).model;
    expect((await renderTemplates(waiting, ctx)).html).toContain("disabled");
    for (const edit of [
      Templates.Message.ChangedName({ value: "After reload" }),
      Templates.Message.ChangedCadenceCount({ value: "12" }),
    ]) {
      expect(Templates.update(waiting, edit, ctx).model).toBe(waiting);
    }
    const failed = Templates.update(
      waiting,
      Templates.Message.Failed({
        seq: 2,
        failure: failureFromUnknown(new Error("Offline")),
      }),
      ctx,
    ).model;
    const retry = Templates.update(failed, Templates.Message.ClickedRetry(), ctx).model;
    expect(retry.data._tag).toBe("Loading");
    expect((await renderTemplates(retry, ctx)).html).toContain("disabled");
    expect(
      Templates.update(retry, Templates.Message.ChangedName({ value: "During retry" }), ctx).model,
    ).toBe(retry);
    const current = Templates.update(
      retry,
      reply(3, { ...sampleTemplate, name: "Remote", schedule: null, revision: 3 }),
      ctx,
    ).model;
    expect(current.data).toMatchObject({
      _tag: "Loaded",
      data: { activeTemplate: { revision: 3, schedule: null } },
    });
    expect(
      Templates.update(current, Templates.Message.ChangedName({ value: "Updated" }), ctx).model
        .name,
    ).toBe("Updated");
  });

  test("init loads templates list and localizes titles", () => {
    const ctxCs = ctxFor({ route: listRoute, locale: "cs" });
    const ctxEn = ctxFor({ route: listRoute, locale: "en" });
    const res = Templates.init(listRoute, ctxCs);
    expect(res.model.data._tag).toBe("Loading");
    expect(res.commands?.length).toBe(1);
    expect(Templates.title(res.model, ctxCs)).toBe("Šablony a pravidelná fakturace");
    expect(Templates.title(res.model, ctxEn)).toBe("Templates & Recurring");
  });

  test("a warmed template lookup supplies the editor and its schedule without a detail request", async () => {
    const ctx = ctxFor({ route: editRoute, locale: "en" });
    const open = Templates.init(editRoute, ctx);
    const paths: string[] = [];
    const reply = await runCommand({
      commands: open.commands?.slice(0, 1),
      store: { lookup: offlineWithCachedTemplate },
      fetch: (req) => {
        paths.push(new URL(req.url).pathname);
        return Response.json({ items: [], nextCursor: null });
      },
    });
    const loaded = Templates.update(open.model, reply, ctx);
    expect(loaded.model.name).toBe(sampleTemplate.name);
    expect(loaded.model.data).toMatchObject({
      _tag: "Loaded",
      data: { activeTemplate: { id: TPL_ID, schedule: sampleTemplate.schedule } },
    });
    expect(paths).toEqual([`/api/v1/workspaces/${DEMO_WORKSPACE.id}/contacts`]);
  });

  test("a new template from a document prefills the form and opens the chosen tab", () => {
    const route: Templates.Route = {
      _tag: "Template",
      ws: WS,
      id: "new",
      tab: "schedule",
      from: sampleProforma.id,
    };
    const ctx = ctxFor({ route, locale: "en" });
    const { model } = Templates.init(route, ctx);
    const loaded = Templates.update(
      model,
      Templates.Message.Loaded({
        seq: 1,
        data: {
          templates: [],
          contacts: [],
          activeTemplate: null,
          sourceDoc: sampleProforma,
        },
      }),
      ctx,
    ).model;
    expect(loaded.name).toBe("ZF-2026-0011");
    expect(loaded.kind).toBe("proforma");
    expect(loaded.issueAs).toBe("proforma");
    expect(loaded.contactId).toBe("0193a000-0000-7000-8000-000000000201");
    expect(loaded.dueDays).toBe("14");
    expect(loaded.currency).toBe("CZK");
  });

  test("stale-seq safety, template hydration, schedule update and resume", async () => {
    const ctx = ctxFor({ route: editRoute, locale: "en" });
    const { model } = Templates.init(editRoute, ctx);
    const stale = Templates.update(
      model,
      Templates.Message.Loaded({
        seq: 5,
        data: {
          templates: [sampleTemplate],
          contacts: [],
          activeTemplate: sampleTemplate,
          sourceDoc: null,
        },
      }),
      ctx,
    );
    expect(stale.model.data._tag).toBe("Loading");
    expect(stale.model.name).toBe(model.name);

    const loaded = Templates.update(
      stale.model,
      Templates.Message.Loaded({
        seq: 1,
        data: {
          templates: [sampleTemplate],
          contacts: [],
          activeTemplate: sampleTemplate,
          sourceDoc: null,
        },
      }),
      ctx,
    );
    expect(loaded.model.name).toBe("Měsíční podpora webu");
    expect(loaded.model.cadenceUnit).toBe("months");
    expect(loaded.model.autoSend).toBe(true);

    const schedule = await renderTemplates(loaded.model, ctx);
    expect(schedule.html).toContain("fx.rate_missing");
    expect(schedule.html).toContain("Resume schedule");
    expect(schedule.html).toContain("Remove schedule");
    expect(schedule.html).toContain('value="2026-01-01"');

    const form = await renderTemplates(
      {
        ...loaded.model,
        route: { ...editRoute, tab: "template" },
      },
      ctx,
    );
    expect(form.html).toContain('value="Měsíční podpora webu"');
    expect(form.html).toContain('value="Podpora"');
    expect(form.html).not.toContain("Save template");

    const resumed = Templates.update(
      loaded.model,
      Templates.Message.ClickedResumeSchedule({ templateId: TPL_ID }),
      ctx,
    );
    expect(resumed.model.busy).toBe(true);
    expect(resumed.commands?.length).toBe(1);

    const openArchive = Templates.update(
      loaded.model,
      Templates.Message.OpenedArchiveDialog(),
      ctx,
    );
    expect(openArchive.model.archiveDialogOpen).toBe(true);
  });

  test("run history loads separately, retries failures and pages with the cursor", async () => {
    const route: Templates.Route = { ...editRoute, tab: "runs" };
    const ctx = ctxFor({ route, locale: "en" });
    const opened = Templates.init(route, ctx);
    expect(opened.commands?.length).toBe(2);
    expect(opened.model.runs._tag).toBe("Loading");
    const loading = await renderTemplates(opened.model, ctx);
    expect(loading.html).toContain('aria-busy="true"');

    const runsCommand = opened.commands?.slice(1);
    const queries: Array<string> = [];
    const run = (occurrence: string) => ({
      occurrence,
      outcome: "issued",
      at: `${occurrence}T07:00:12Z`,
      document: { id: sampleProforma.id, number: `FV-${occurrence}` },
      delivery: null,
      failure: null,
    });
    const pages = [
      () => Response.json({ _tag: "Unavailable", message: "down" }, { status: 503 }),
      () => Response.json({ items: [run("2026-11-01")], nextCursor: "c2" }),
      () => Response.json({ items: [run("2026-10-01")], nextCursor: null }),
    ];
    const fetch = (request: Request) => {
      queries.push(new URL(request.url).search);
      return (pages[queries.length - 1] ?? (() => Response.json({}, { status: 500 })))();
    };

    const failed = Templates.update(
      opened.model,
      await runCommand({ commands: runsCommand, fetch }),
      ctx,
    );
    expect(failed.model.runs._tag).toBe("Failed");
    expect((await renderTemplates(failed.model, ctx)).html).toContain("Retry");

    const retry = Templates.update(failed.model, Templates.Message.ClickedRetryRuns(), ctx);
    const first = Templates.update(
      retry.model,
      await runCommand({ commands: retry.commands, fetch }),
      ctx,
    );
    const firstHtml = (await renderTemplates(first.model, ctx)).html;
    expect(firstHtml).toContain("FV-2026-11-01");
    expect(firstHtml).toContain(`/documents/${sampleProforma.id}`);
    expect(firstHtml).toContain("Load more");
    expect(firstHtml).toContain("Run history (1+)");

    const more = Templates.update(first.model, Templates.Message.ClickedLoadMoreRuns(), ctx);
    expect(more.model.runsLoadingMore).toBe(true);
    const all = Templates.update(
      more.model,
      await runCommand({ commands: more.commands, fetch }),
      ctx,
    );
    expect(queries[2]).toContain("cursor=c2");
    const allHtml = (await renderTemplates(all.model, ctx)).html;
    expect(allHtml).toContain("FV-2026-11-01");
    expect(allHtml).toContain("FV-2026-10-01");
    expect(allHtml).not.toContain("Load more");

    const empty = Templates.update(
      retry.model,
      Templates.Message.RunsLoaded({
        seq: 2,
        page: { items: [], nextCursor: null, confirmedAt: null },
        append: false,
      }),
      ctx,
    );
    expect((await renderTemplates(empty.model, ctx)).html).toContain("No scheduled runs yet.");
  });

  test("demo routes cover dashboard, documents, payments, share links, and templates", () => {
    const wsId = DEMO_WORKSPACE.id;
    expect(match(demoRoutes, "GET", `/api/v1/workspaces/${wsId}/reports/dashboard`)).toBeDefined();
    expect(match(demoRoutes, "GET", `/api/v1/workspaces/${wsId}/documents`)).toBeDefined();
    expect(match(demoRoutes, "POST", `/api/v1/workspaces/${wsId}/payments`)).toBeDefined();
    expect(match(demoRoutes, "GET", `/api/v1/workspaces/${wsId}/templates`)).toBeDefined();
    expect(match(demoRoutes, "POST", `/api/v1/workspaces/${wsId}/contacts/from-ico`)).toBeDefined();
  });

  test("using a template as a draft preserves its request key when the first reply is lost", async () => {
    const ctx = ctxFor({ route: listRoute });
    const open = Templates.init(listRoute, ctx);
    const message = Templates.Message.ClickedUseTemplate({ templateId: TPL_ID });
    const accountant = ctxFor({ route: listRoute, session: sessionWithRole("accountant") });
    expect(Templates.update(open.model, message, accountant).commands).toBeUndefined();

    const mint = Templates.update(open.model, message, ctx);
    const first = Templates.update(mint.model, await runCommand({ commands: mint.commands }), ctx);
    const requests: Array<{ path: string; key: string | null; body: unknown }> = [];
    const fetch = async (request: Request) => {
      requests.push({
        path: new URL(request.url).pathname,
        key: request.headers.get("idempotency-key"),
        body: await request.json(),
      });
      if (requests.length === 1) throw new TypeError("lost template reply");
      return jsonDocument({ ...sampleProforma, status: "draft", number: null }, 201);
    };
    const failed = Templates.update(
      first.model,
      await runCommand({ commands: first.commands, fetch }),
      ctx,
    );
    const retry = Templates.update(failed.model, message, ctx);
    const done = Templates.update(
      retry.model,
      await runCommand({ commands: retry.commands, fetch }),
      ctx,
    );
    expect(requests[0]?.path).toEndWith(`/${TPL_ID}/documents`);
    expect(requests[0]?.key).toMatch(requestKeyPattern);
    expect(requests[0]?.body).toEqual({ as: "draft" });
    expect(requests[1]).toEqual(requests[0]);
    expect(done.outMessage?._tag).toBe("Navigate");
  });

  test("a recurring template created from a document loads the source and opens the schedule tab", async () => {
    const route: Templates.Route = {
      _tag: "Template",
      ws: WS,
      id: "new",
      tab: "schedule",
      from: sampleProforma.id,
    };
    const ctx = ctxFor({ route, locale: "en" });
    const paths: Array<string> = [];
    const templateWire = Effect.runSync(
      Schema.encodeEffect(Schema.toCodecJson(TemplateViewData))(sampleTemplate),
    );
    let created = false;
    const fetch = (request: Request) => {
      const path = new URL(request.url).pathname;
      paths.push(`${request.method} ${path}`);
      if (Fn.pipe(path, Str.endsWith(`/documents/${sampleProforma.id}`))) {
        return jsonDocument(sampleProforma);
      }
      if (request.method === "POST") {
        created = true;
        return Response.json(templateWire, { status: 201 });
      }
      return Fn.pipe(path, Str.endsWith("/templates"))
        ? Response.json(created ? [templateWire] : [])
        : Response.json({ items: [], nextCursor: null });
    };
    const open = Templates.init(route, ctx);
    const loaded = Templates.update(
      open.model,
      await runCommand({ commands: open.commands, fetch }),
      ctx,
    );
    expect(loaded.model.contactId).toBe("0193a000-0000-7000-8000-000000000201");
    const withLine = Templates.update(
      loaded.model,
      Templates.Message.UpdatedLine({
        key: loaded.model.lines[0]?.key ?? "",
        field: "description",
        value: "Support",
      }),
      ctx,
    );
    const save = Templates.update(withLine.model, Templates.Message.SubmittedTemplate(), ctx);
    const saved = Templates.update(
      save.model,
      await runCommand({ commands: save.commands, fetch }),
      ctx,
    );
    expect(paths).toContain(
      `GET /api/v1/workspaces/${DEMO_WORKSPACE.id}/documents/${sampleProforma.id}`,
    );
    expect(saved.outMessage).toBeUndefined();
    const validated = Templates.update(
      saved.model,
      await runCommand({ commands: saved.commands, fetch }),
      ctx,
    );
    expect(validated.outMessage).toMatchObject({
      _tag: "Navigate",
      path: expect.stringContaining(`/templates/${TPL_ID}?tab=schedule`),
    });
    const destination = ctxFor({ route: editRoute, locale: "en" });
    const editor = Templates.init(editRoute, destination);
    const opened = Templates.update(
      editor.model,
      await runCommand({ commands: editor.commands?.slice(0, 1), fetch }),
      destination,
    );
    expect(opened.model.name).toBe(sampleTemplate.name);
    expect((await renderTemplates(opened.model, destination)).html).toContain("Remove schedule");
  });

  test("an acknowledged archive cannot navigate to stale cached data when validation goes offline", async () => {
    const ctx = ctxFor({ route: editRoute, locale: "en" });
    const open = Templates.init(editRoute, ctx);
    const loaded = Templates.update(
      open.model,
      Templates.Message.Loaded({
        seq: 1,
        data: {
          templates: [sampleTemplate],
          contacts: [],
          activeTemplate: sampleTemplate,
          sourceDoc: null,
        },
      }),
      ctx,
    );
    const archive = Templates.update(loaded.model, Templates.Message.ConfirmedArchive(), ctx);
    const writes: string[] = [];
    const fetch = (request: Request) => {
      if (request.method === "POST") {
        writes.push(request.method);
        return new Response(null, { status: 204 });
      }
      return Response.json(
        Str.endsWith("/templates")(new URL(request.url).pathname)
          ? []
          : { items: [], nextCursor: null },
      );
    };
    const accepted = Templates.update(
      archive.model,
      await runCommand({ commands: archive.commands, fetch }),
      ctx,
    );
    expect(accepted.outMessage).toBeUndefined();
    const offline = Templates.update(
      accepted.model,
      await runCommand({
        commands: accepted.commands,
        store: { lookup: offlineWithCachedTemplate },
        fetch,
      }),
      ctx,
    );
    expect(offline.outMessage).toBeUndefined();
    expect(offline.model.data._tag).toBe("Failed");
    const html = (await renderTemplates(offline.model, ctx)).html;
    expect(html).toContain("Retry");
    expect(html).not.toContain(sampleTemplate.name);
    const retry = Templates.update(offline.model, Templates.Message.ClickedRetry(), ctx);
    const validated = Templates.update(
      retry.model,
      await runCommand({ commands: retry.commands, fetch }),
      ctx,
    );
    const listCtx = ctxFor({ route: listRoute, locale: "en" });
    expect(validated.outMessage).toMatchObject({ _tag: "Navigate", path: listCtx.path });
    const list = Templates.init(listRoute, listCtx);
    const current = Templates.update(
      list.model,
      await runCommand({ commands: list.commands, fetch }),
      listCtx,
    );
    expect((await renderTemplates(current.model, listCtx)).html).not.toContain(sampleTemplate.name);
    expect(writes).toEqual(["POST"]);
  });

  test("renders cs and en via SSR", async () => {
    const cs = await renderPath(`/w/${WS}/templates`, { locale: "cs" });
    expect(cs.html).toContain("Šablony a pravidelná fakturace");
    const en = await renderPath(`/w/${WS}/templates`, { locale: "en" });
    expect(en.html).toContain("Templates");
  });

  const openTemplate = (template: TemplateViewData) => {
    const route = { ...editRoute, tab: "template" } as const;
    const ctx = ctxFor({ route, locale: "en" });
    const { model } = Templates.update(
      Templates.init(route, ctx).model,
      Templates.Message.Loaded({
        seq: 1,
        data: { templates: [template], contacts: [], activeTemplate: template, sourceDoc: null },
      }),
      ctx,
    );
    return { model, ctx };
  };

  test("unscheduled autosave waits for sync without inventing a revision and refreshes on drain", async () => {
    const { model, ctx } = openTemplate({ ...sampleTemplate, schedule: null });
    const edited = Templates.update(
      model,
      Templates.Message.ChangedName({ value: "Offline" }),
      ctx,
    );
    const save = Templates.update(edited.model, Templates.Message.BlurredTemplateForm(), ctx);
    const writes: Array<RecordedWrite> = [];
    const reply = await runCommand({ commands: save.commands, store: queuingStore({ writes }) });
    expect(writes).toMatchObject([
      {
        kind: "templates.update",
        input: {
          workspaceId: DEMO_WORKSPACE.id,
          templateId: TPL_ID,
          expectedRevision: 2,
          payload: { name: "Offline" },
        },
      },
    ]);
    const queued = Templates.update(save.model, reply, ctx);
    expect(queued.model.templateAutosave.status).toEqual({
      _tag: "WaitingToSync",
      reason: "Queued",
    });
    expect(queued.model.data).toMatchObject({ data: { activeTemplate: { revision: 2 } } });
    expect((await renderTemplates(queued.model, ctx)).html).toContain(
      'data-autosave="WaitingToSync"',
    );
    const pending = Templates.update(
      queued.model,
      Templates.Message.ReadTemplateOutbox({
        pending: [
          {
            intentId: "intent-1",
            kind: "templates.update",
            targetId: TPL_ID,
            attention: false,
          },
        ],
      }),
      ctx,
    );
    expect(pending.model.templateAutosave.status._tag).toBe("WaitingToSync");
    const drained = Templates.update(
      pending.model,
      Templates.Message.ReadTemplateOutbox({ pending: [] }),
      ctx,
    );
    expect(drained.model.data._tag).toBe("Refreshing");
  });

  for (const [name, revision, attention, expectedRevision] of [
    ["First edit", 3, false, 3],
    ["Someone else's edit", 3, false, 2],
    ["First edit", 4, false, 2],
    ["First edit", 3, true, 2],
  ] as const) {
    test(`trailing autosave after replay of "${name}" at r${revision} (attention=${attention}) uses r${expectedRevision}`, async () => {
      const { model, ctx } = openTemplate({ ...sampleTemplate, schedule: null });
      const update = (current: Templates.Model, message: Templates.Message) =>
        Templates.update(current, message, ctx);
      const first = update(model, Templates.Message.ChangedName({ value: "First edit" }));
      const saving = update(first.model, Templates.Message.BlurredTemplateForm());
      const queued = await runCommand({
        commands: saving.commands,
        store: queuingStore({ writes: [] }),
      });
      const waiting = update(saving.model, queued);
      const pending = update(
        waiting.model,
        Templates.Message.ReadTemplateOutbox({
          pending: [
            {
              intentId: "intent-1",
              kind: "templates.update",
              targetId: TPL_ID,
              attention: false,
            },
          ],
        }),
      );
      const edited = update(pending.model, Templates.Message.ChangedName({ value: "Second edit" }));
      const observed = attention
        ? update(
            edited.model,
            Templates.Message.ReadTemplateOutbox({
              pending: Arr.map(pending.model.pending, (row) => ({ ...row, attention: true })),
            }),
          )
        : edited;
      const drained = update(observed.model, Templates.Message.ReadTemplateOutbox({ pending: [] }));
      const changed = update(drained.model, Templates.Message.CacheChanged());
      const second = update(changed.model, Templates.Message.BlurredTemplateForm());
      const saved = {
        ...sampleTemplate,
        schedule: null,
        name,
        revision,
        input: { ...sampleTemplate.input, name },
      };
      function lookup<K extends LookupKind>(
        request: LookupRequest<K>,
      ): Effect.Effect<LookupValue<K>>;
      function lookup(_request: LookupRequest): Effect.Effect<unknown> {
        return Effect.succeed([saved]);
      }
      const writes: Array<RecordedWrite> = [];
      const result = await runCommand({
        commands: second.commands,
        store: { ...queuingStore({ writes, id: "intent-2" }), lookup },
      });
      expect(writes).toMatchObject([
        {
          kind: "templates.update",
          input: { expectedRevision, payload: { name: "Second edit" } },
        },
      ]);
      expect(update(second.model, result).model).toMatchObject({
        name: "Second edit",
        data: { data: { activeTemplate: { revision: expectedRevision } } },
      });
    });
  }

  test("paused templates autosave online and schedule removal queues with the original revision", async () => {
    const { model, ctx } = openTemplate(sampleTemplate);
    const writes: Array<RecordedWrite> = [];
    const store = queuingStore({ writes });
    const edited = Templates.update(model, Templates.Message.ChangedName({ value: "Paused" }), ctx);
    const save = Templates.update(edited.model, Templates.Message.BlurredTemplateForm(), ctx);
    const requests: Array<string | null> = [];
    await runCommand({
      commands: save.commands,
      store,
      fetch: (req) => {
        requests.push(req.headers.get("if-match"));
        return new Response(null, { status: 503 });
      },
    });
    expect(requests).toEqual(['"2"']);
    const remove = Templates.update(model, Templates.Message.ClickedRemoveSchedule(), ctx);
    const queued = Templates.update(
      remove.model,
      await runCommand({ commands: remove.commands, store }),
      ctx,
    );
    expect(writes).toEqual([
      {
        kind: "templates.removeSchedule",
        input: {
          workspaceId: DEMO_WORKSPACE.id,
          templateId: TPL_ID,
          expectedRevision: 2,
        },
      },
    ]);
    expect(queued.outMessage).toMatchObject({ _tag: "Toast", text: "Waiting to sync" });
    expect(queued.model.data._tag).toBe("Refreshing");
    const schedule = await renderTemplates({ ...queued.model, route: editRoute }, ctx);
    expect(schedule.html).toContain("The schedule can still issue documents");
    expect(schedule.html).not.toContain("Resume schedule");
  });

  test("a queued create goes back to the list without a server ID or server validation", async () => {
    const route = { _tag: "Template", id: "new", tab: "template", ws: WS } as const;
    const ctx = ctxFor({ route, locale: "en" });
    const { model } = openTemplate(sampleTemplate);
    const save = Templates.update(
      { ...model, route, data: { _tag: "Idle" } },
      Templates.Message.SubmittedTemplate(),
      ctx,
    );
    const writes: Array<RecordedWrite> = [];
    const queued = Templates.update(
      save.model,
      await runCommand({ commands: save.commands, store: queuingStore({ writes }) }),
      ctx,
    );
    expect(writes).toMatchObject([
      {
        kind: "templates.create",
        input: {
          workspaceId: DEMO_WORKSPACE.id,
          payload: { name: sampleTemplate.name },
        },
      },
    ]);
    expect(queued.outMessage).toMatchObject({ _tag: "Navigate", path: `/w/${WS}/templates` });
    expect(queued.commands).toBeUndefined();
  });

  test("non-active templates and existing schedules use Autosave, skip unchanged blur, preserve trailing edits, and do not block Remove schedule", () => {
    const pausedTemplate: TemplateViewData = {
      ...sampleTemplate,
      schedule:
        sampleTemplate.schedule === null ? null : { ...sampleTemplate.schedule, paused: true },
    };
    const route: Templates.Route = {
      _tag: "Template",
      ws: WS,
      id: pausedTemplate.id,
      tab: "template",
    };
    const ctx = ctxFor({ route, locale: "en" });
    const model = Templates.update(
      Templates.init(route, ctx).model,
      Templates.Message.Loaded({
        seq: 1,
        data: {
          templates: [pausedTemplate],
          contacts: [],
          activeTemplate: pausedTemplate,
          sourceDoc: null,
        },
      }),
      ctx,
    ).model;

    // Unchanged blur emits no commands for template or schedule
    expect(
      Templates.update(model, Templates.Message.BlurredTemplateForm(), ctx).commands ?? [],
    ).toHaveLength(0);
    expect(
      Templates.update(model, Templates.Message.BlurredScheduleForm(), ctx).commands ?? [],
    ).toHaveLength(0);

    // Editing a non-active template schedules autosave and confirms in-place without clobbering trailing edits
    const edited = Templates.update(
      model,
      Templates.Message.ChangedName({ value: "Renamed" }),
      ctx,
    );
    expect(edited.commands?.length).toBe(1);
    const refresh = Templates.update(edited.model, Templates.Message.CacheChanged(), ctx);
    expect(refresh.commands ?? []).toHaveLength(0);
    expect(refresh.model.name).toBe("Renamed");
    const flushed = Templates.update(edited.model, Templates.Message.BlurredTemplateForm(), ctx);
    expect(flushed.commands?.length).toBe(1);
    expect(flushed.model.busy).toBe(false);
    const tplSeq = flushed.model.templateAutosave.seq;

    // Trailing edit while template autosave is in flight
    const trailing = Templates.update(
      flushed.model,
      Templates.Message.ChangedName({ value: "Renamed v2" }),
      ctx,
    ).model;
    const confirmedTpl = Templates.update(
      trailing,
      Templates.Message.TemplateAutosaveConfirmed({
        seq: tplSeq,
        template: { ...pausedTemplate, name: "Renamed", revision: pausedTemplate.revision + 1 },
      }),
      ctx,
    );
    expect(confirmedTpl.model.name).toBe("Renamed v2");
    expect(confirmedTpl.commands?.length).toBe(1);

    // Existing schedule edits route through scheduleAutosave and do not block ClickedRemoveSchedule
    const schedEdited = Templates.update(
      confirmedTpl.model,
      Templates.Message.ChangedCadenceCount({ value: "2" }),
      ctx,
    );
    const schedFlushed = Templates.update(
      schedEdited.model,
      Templates.Message.BlurredScheduleForm(),
      ctx,
    );
    expect(schedFlushed.commands?.length).toBe(1);
    expect(schedFlushed.model.busy).toBe(false);

    const removed = Templates.update(
      schedFlushed.model,
      Templates.Message.ClickedRemoveSchedule(),
      ctx,
    );
    expect(removed.commands?.length).toBe(1);

    // Active-schedule template does NOT autosave template fields (explicit Save changes)
    const activeTemplate: TemplateViewData = {
      ...sampleTemplate,
      schedule:
        sampleTemplate.schedule === null ? null : { ...sampleTemplate.schedule, paused: false },
    };
    const activeRoute: Templates.Route = {
      _tag: "Template",
      ws: WS,
      id: activeTemplate.id,
      tab: "template",
    };
    const activeModel = Templates.update(
      Templates.init(activeRoute, ctx).model,
      Templates.Message.Loaded({
        seq: 1,
        data: {
          templates: [activeTemplate],
          contacts: [],
          activeTemplate,
          sourceDoc: null,
        },
      }),
      ctx,
    ).model;
    const activeEdit = Templates.update(
      activeModel,
      Templates.Message.ChangedName({ value: "Active edit" }),
      ctx,
    );
    expect(activeEdit.commands ?? []).toHaveLength(0);
    const background = Templates.update(activeModel, Templates.Message.CacheChanged(), ctx);
    const during = Templates.update(
      background.model,
      Templates.Message.ChangedName({ value: "In progress" }),
      ctx,
    );
    if (background.model.data._tag !== "Refreshing") throw new Error("expected background refresh");
    const received = Templates.update(
      during.model,
      Templates.Message.Loaded({
        seq: background.model.data.seq,
        data: background.model.data.data,
      }),
      ctx,
    );
    expect(received.model.name).toBe("In progress");
    expect(
      Templates.update(activeEdit.model, Templates.Message.CacheChanged(), ctx).commands ?? [],
    ).toHaveLength(0);
  });

  test("scheduleAutosaveHandlers covers due, blur, confirm, settle, retry, reload, and guards", () => {
    const ctx = ctxFor({ route: editRoute, locale: "en" });
    const noWsCtx = { ...ctx, workspace: null };
    const initModel = Templates.init(editRoute, ctx).model;
    const loaded = Templates.update(
      initModel,
      Templates.Message.Loaded({
        seq: 1,
        data: {
          templates: [sampleTemplate],
          contacts: [],
          activeTemplate: sampleTemplate,
          sourceDoc: null,
        },
      }),
      ctx,
    ).model;

    // Trigger schedule edit to move scheduleAutosave to Pending
    const edited = Templates.update(
      loaded,
      Templates.Message.ChangedStartOn({ value: "2026-02-01" }),
      ctx,
    ).model;
    const seq1 = edited.scheduleAutosave.seq;

    // ScheduleAutosaveDue -> Saving
    const due = Templates.update(edited, Templates.Message.ScheduleAutosaveDue({ seq: seq1 }), ctx);
    expect(due.commands?.length).toBe(1);

    // ScheduleAutosaveConfirmed -> Clean and updates template in data
    const confirmed = Templates.update(
      due.model,
      Templates.Message.ScheduleAutosaveConfirmed({
        seq: seq1,
        template: { ...sampleTemplate, revision: 3 },
      }),
      ctx,
    );
    expect(confirmed.model.scheduleAutosave.status._tag).toBe("Saved");

    // ScheduleAutosaveConfirmed with workspace: null still updates data
    const confirmedNoWs = Templates.update(
      due.model,
      Templates.Message.ScheduleAutosaveConfirmed({
        seq: seq1,
        template: { ...sampleTemplate, revision: 4 },
      }),
      noWsCtx,
    );
    expect(confirmedNoWs.commands ?? []).toHaveLength(0);

    // Edit again and flush on blur
    const edited2 = Templates.update(
      confirmed.model,
      Templates.Message.ChangedEndOn({ value: "2027-01-01" }),
      ctx,
    ).model;
    const blurred = Templates.update(edited2, Templates.Message.BlurredScheduleForm(), ctx);
    expect(blurred.commands?.length).toBe(1);
    const seq2 = blurred.model.scheduleAutosave.seq;

    // ScheduleAutosaveSettled with failure
    const failOutcome = {
      _tag: "Failed",
      error: failureFromUnknown(new Error("network")),
    } as const;
    const settled = Templates.update(
      blurred.model,
      Templates.Message.ScheduleAutosaveSettled({
        seq: seq2,
        outcome: failOutcome,
      }),
      ctx,
    );
    expect(settled.model.scheduleAutosave.status._tag).toBe("Failed");

    // ClickedRetryScheduleAutosave
    const retried = Templates.update(
      settled.model,
      Templates.Message.ClickedRetryScheduleAutosave(),
      ctx,
    );
    expect(retried.commands?.length).toBe(1);

    // ClickedReloadScheduleAutosave
    const reloaded = Templates.update(
      settled.model,
      Templates.Message.ClickedReloadScheduleAutosave(),
      ctx,
    );
    expect(reloaded.commands?.length ?? 0).toBeGreaterThan(0);

    // Guard paths with workspace: null
    expect(
      Templates.update(edited, Templates.Message.ScheduleAutosaveDue({ seq: seq1 }), noWsCtx)
        .commands ?? [],
    ).toHaveLength(0);
    expect(
      Templates.update(edited, Templates.Message.BlurredScheduleForm(), noWsCtx).commands ?? [],
    ).toHaveLength(0);
    expect(
      Templates.update(
        blurred.model,
        Templates.Message.ScheduleAutosaveSettled({
          seq: seq2,
          outcome: failOutcome,
        }),
        noWsCtx,
      ).commands ?? [],
    ).toHaveLength(0);
    expect(
      Templates.update(settled.model, Templates.Message.ClickedRetryScheduleAutosave(), noWsCtx)
        .commands ?? [],
    ).toHaveLength(0);
  });

  test("defaults template line VAT to outside_scope in non-VAT workspaces (J20)", () => {
    const route: Templates.Route = { _tag: "Template", ws: WS, id: "new", tab: "template" };
    const nonVatWs = { ...DEMO_WORKSPACE, taxRegime: "non_vat_payer" as const };
    const vatCtx = ctxFor({ route, locale: "en" });
    const nonVatCtx = { ...vatCtx, workspace: nonVatWs };

    const vatInit = Templates.init(route, vatCtx).model;
    expect(vatInit.lines[0]?.vat).toBe("standard");

    let model = Templates.init(route, nonVatCtx).model;
    expect(model.lines[0]?.vat).toBe("outside_scope");

    model = Templates.update(model, Templates.Message.AddedLine(), nonVatCtx).model;
    expect(model.lines).toHaveLength(2);
    expect(model.lines[1]?.vat).toBe("outside_scope");

    // Removing the only remaining line replaces it with an outside_scope line.
    const firstLine = model.lines[0];
    expect(firstLine).toBeDefined();
    if (firstLine === undefined) return;
    const singleLine = { ...model, lines: [firstLine] };
    const afterRemove = Templates.update(
      singleLine,
      Templates.Message.RemovedLine({ key: firstLine.key }),
      nonVatCtx,
    ).model;
    expect(afterRemove.lines[0]?.vat).toBe("outside_scope");
  });

  test("maps vat.not_allowed_for_regime in run history to localized copy and edit link (J21)", async () => {
    const route: Templates.Route = { _tag: "Template", ws: WS, id: TPL_ID, tab: "runs" };
    const ctxEn = ctxFor({ route, locale: "en" });
    const ctxCs = ctxFor({ route, locale: "cs" });
    let model = Templates.init(route, ctxEn).model;
    model = Templates.update(
      model,
      Templates.Message.Loaded({
        seq: 1,
        data: {
          templates: [sampleTemplate],
          contacts: [],
          activeTemplate: sampleTemplate,
          sourceDoc: null,
        },
      }),
      ctxEn,
    ).model;
    model = Templates.update(
      model,
      Templates.Message.RunsLoaded({
        seq: 1,
        append: false,
        page: {
          items: [
            {
              occurrence: IsoDate.make("2026-12-01"),
              outcome: "failed",
              at: "2026-12-01T08:00:00Z",
              document: null,
              delivery: null,
              failure: "vat.not_allowed_for_regime",
            },
            {
              occurrence: IsoDate.make("2026-11-01"),
              outcome: "failed",
              at: "2026-11-01T08:00:00Z",
              document: null,
              delivery: null,
              failure: "fx.rate_missing",
            },
          ],
          nextCursor: null,
          confirmedAt: null,
        },
      }),
      ctxEn,
    ).model;

    const { html: htmlEn } = await renderTemplates(model, ctxEn);
    expect(htmlEn).toContain("This VAT treatment is not available for your tax regime.");
    expect(htmlEn).toContain("Edit template");
    expect(htmlEn).toContain(`/w/${WS}/templates/${TPL_ID}`);
    expect(htmlEn).not.toContain("vat.not_allowed_for_regime");
    expect(htmlEn).toContain("fx.rate_missing");

    const { html: htmlCs } = await renderTemplates(model, ctxCs);
    expect(htmlCs).toContain("Tento režim DPH není pro váš daňový režim dostupný.");
    expect(htmlCs).toContain("Upravit šablonu");
  });

  test("a trailing manual edit uses the revision returned by the first save", async () => {
    const active: TemplateViewData = {
      ...sampleTemplate,
      schedule:
        sampleTemplate.schedule === null
          ? null
          : { ...sampleTemplate.schedule, paused: false, pausedReason: null },
    };
    const route: Templates.Route = { ...editRoute, tab: "template" };
    const ctx = ctxFor({ route, locale: "en" });
    const data = (template: TemplateViewData) => ({
      templates: [template],
      contacts: [],
      activeTemplate: template,
      sourceDoc: null,
    });
    const opened = Templates.update(
      Templates.init(route, ctx).model,
      Templates.Message.Loaded({ seq: 1, data: data(active) }),
      ctx,
    ).model;
    const edited = Templates.update(opened, Templates.Message.ChangedName({ value: "First" }), ctx);
    const save = Templates.update(edited.model, Templates.Message.SubmittedTemplate(), ctx);
    const trailing = Templates.update(
      save.model,
      Templates.Message.ChangedName({ value: "Second" }),
      ctx,
    );
    const confirmed: TemplateViewData = {
      ...active,
      revision: 3,
      name: "First",
      input: { ...active.input, name: "First" },
    };
    const headers: Array<string | null> = [];
    const wire = await Effect.runPromise(
      Schema.encodeEffect(Schema.toCodecJson(TemplateViewData))(confirmed),
    );
    const firstReply = await runCommand({
      commands: save.commands,
      fetch: (request) => {
        headers.push(request.headers.get("if-match"));
        return Response.json(wire);
      },
    });
    expect(firstReply._tag).toBe("MutationSucceeded");
    const clean = Templates.update(save.model, firstReply, ctx).model;
    if (clean.data._tag !== "Refreshing") throw new Error("expected post-save refresh");
    const offline = Templates.update(
      clean,
      Templates.Message.Loaded({
        seq: clean.data.seq,
        data: data(active),
      }),
      ctx,
    ).model;
    expect(offline.name).toBe("First");
    expect(offline.data).toMatchObject({
      _tag: "Loaded",
      data: { activeTemplate: { revision: 3 } },
    });
    const reloading = Templates.update(trailing.model, firstReply, ctx);
    if (reloading.model.data._tag !== "Refreshing") throw new Error("expected post-save refresh");
    const afterReload = Templates.update(
      reloading.model,
      Templates.Message.Loaded({ seq: reloading.model.data.seq, data: data(confirmed) }),
      ctx,
    );
    expect(afterReload.model.name).toBe("Second");
    const submitAgain = (model: Templates.Model) =>
      runCommand({
        commands: Templates.update(model, Templates.Message.SubmittedTemplate(), ctx).commands,
        fetch: (request) => {
          headers.push(request.headers.get("if-match"));
          return Response.json(wire);
        },
      });
    const afterOffline = Templates.update(
      offline,
      Templates.Message.ChangedName({ value: "After offline fallback" }),
      ctx,
    );
    await submitAgain(afterOffline.model);
    await submitAgain(afterReload.model);
    expect(headers).toEqual(['"2"', '"3"', '"3"']);
  });

  test("edits during schedule creation enter autosave with the confirmed revision", async () => {
    const route: Templates.Route = { ...editRoute, tab: "schedule" };
    const ctx = ctxFor({ route, locale: "en" });
    const update = (model: Templates.Model, message: Templates.Message) =>
      Templates.update(model, message, ctx);
    const reply = (seq: number, activeTemplate: TemplateViewData) =>
      Templates.Message.Loaded({
        seq,
        data: {
          templates: [activeTemplate],
          contacts: [],
          activeTemplate,
          sourceDoc: null,
        },
      });
    const initial = update(
      Templates.init(route, ctx).model,
      reply(1, { ...sampleTemplate, schedule: null }),
    );
    const first = update(initial.model, Templates.Message.ChangedCadenceCount({ value: "2" }));
    const save = update(first.model, Templates.Message.SubmittedSchedule());
    const trailing = update(save.model, Templates.Message.ChangedCadenceCount({ value: "3" }));
    if (sampleTemplate.schedule === null) throw new Error("missing fixture schedule");
    const saved: TemplateViewData = {
      ...sampleTemplate,
      revision: 3,
      schedule: { ...sampleTemplate.schedule, every: { months: 2 } },
    };
    const body = await Effect.runPromise(
      Schema.encodeEffect(Schema.toCodecJson(TemplateViewData))(saved),
    );
    const receipt = await runCommand({ commands: save.commands, fetch: () => Response.json(body) });
    const refresh = update(trailing.model, receipt);
    if (refresh.model.data._tag !== "Refreshing") throw new Error("expected refresh");
    const final = update(refresh.model, reply(refresh.model.data.seq, saved));
    expect(final.model.cadenceCount).toBe("3");
    expect(final.model.scheduleAutosave.status._tag).toBe("Dirty");
    const load = (error: Api.UiError) =>
      runCommand({
        commands: refresh.commands?.slice(0, 1),
        store: {
          lookup: () => Effect.fail(error),
        },
      });
    const denied = update(refresh.model, await load(Forbidden.make({ action: "document.read" })));
    expect(denied.model.data).toMatchObject({ _tag: "Failed", failure: { tag: "Forbidden" } });
    expect(
      update(denied.model, Templates.Message.BlurredScheduleForm()).commands ?? [],
    ).toHaveLength(0);

    const unavailable = await load(Unavailable.make({ dependency: "database" }));
    expect(unavailable).toMatchObject({ _tag: "Failed", failure: { tag: "Unavailable" } });
    const interrupted = update(refresh.model, unavailable);
    const due = await runCommand({ commands: refresh.commands?.slice(2, 3) });
    expect(due._tag).toBe("ScheduleAutosaveDue");
    const retry = update(interrupted.model, Templates.Message.ClickedRetry());
    if (retry.model.data._tag !== "Refreshing")
      throw new Error("expected retry with confirmed data");
    const recovered = update(retry.model, reply(retry.model.data.seq, saved));
    expect(recovered.model.cadenceCount).toBe("3");

    const submit = async (model: Templates.Model, message: Templates.Message) => {
      const requests: Request[] = [];
      await runCommand({
        commands: update(model, message).commands,
        fetch: (req) => {
          requests.push(req.clone());
          return Response.json(body);
        },
      });
      expect(requests[0]?.headers.get("if-match")).toBe('"3"');
      expect(await requests[0]?.json()).toMatchObject({ every: { months: 3 } });
    };
    await submit(final.model, Templates.Message.BlurredScheduleForm());
    await submit(interrupted.model, due);
    await submit(recovered.model, due);
  });
});

test("a workspace update during a refresh loads the newer template once the first reply arrives", async () => {
  const route: Templates.Route = { _tag: "Template", ws: WS, id: TPL_ID, tab: "template" };
  const ctx = ctxFor({ route, locale: "en" });
  const update = (model: Templates.Model, message: Templates.Message) =>
    Templates.update(model, message, ctx);
  const loaded = (seq: number, row: TemplateViewData) =>
    Templates.Message.Loaded({
      seq,
      data: { activeTemplate: row, templates: [row], contacts: [], sourceDoc: null },
    });
  const open = update(Templates.init(route, ctx).model, loaded(1, sampleTemplate));
  const first = update(open.model, Templates.Message.CacheChanged());
  const second = update(first.model, Templates.Message.CacheChanged());
  const queued = update(second.model, Templates.Message.CacheChanged());
  expect(queued.commands ?? []).toHaveLength(0);
  const followUp = update(queued.model, loaded(2, { ...sampleTemplate, revision: 3 }));
  const name = "Second device change";
  const newer = { ...sampleTemplate, revision: 4, name, input: { ...sampleTemplate.input, name } };
  const wire = await Effect.runPromise(
    Schema.encodeEffect(Schema.toCodecJson(TemplateViewData))(newer),
  );
  const reply = await runCommand({
    commands: followUp.commands?.slice(0, 1),
    fetch: (request) =>
      Response.json(
        Str.endsWith("/templates")(new URL(request.url).pathname)
          ? [wire]
          : { items: [], nextCursor: null },
      ),
  });
  const final = update(followUp.model, reply);
  expect(final.model.name).toBe(name);
  expect(final.commands ?? []).toHaveLength(0);
});

for (const notice of ["before edit", "during save"] as const) {
  for (const first of ["load", "save"] as const) {
    test(`cache notice ${notice} survives autosave when the ${first} settles first`, async () => {
      const route: Templates.Route = { _tag: "Template", ws: WS, id: TPL_ID, tab: "template" };
      const ctx = ctxFor({ route, locale: "en" });
      const update = (model: Templates.Model, message: Templates.Message) =>
        Templates.update(model, message, ctx);
      const loaded = (seq: number) =>
        Templates.Message.Loaded({
          seq,
          data: {
            activeTemplate: sampleTemplate,
            templates: [sampleTemplate],
            contacts: [],
            sourceDoc: null,
          },
        });
      const open = update(Templates.init(route, ctx).model, loaded(1));
      const refresh = update(open.model, Templates.Message.CacheChanged());
      const initial =
        notice === "before edit"
          ? update(refresh.model, Templates.Message.CacheChanged())
          : refresh;
      const name = "First device save";
      const edited = update(initial.model, Templates.Message.ChangedName({ value: name }));
      const saving = update(edited.model, Templates.Message.BlurredTemplateForm());
      const saved = {
        ...sampleTemplate,
        revision: 3,
        name,
        input: { ...sampleTemplate.input, name },
      };
      const wire = await Effect.runPromise(
        Schema.encodeEffect(Schema.toCodecJson(TemplateViewData))(saved),
      );
      const receipt = await runCommand({
        commands: saving.commands,
        fetch: () => Response.json(wire),
      });
      expect(receipt._tag).toBe("TemplateAutosaveConfirmed");
      const pending =
        notice === "during save" ? update(saving.model, Templates.Message.CacheChanged()) : saving;
      const midway = update(pending.model, first === "load" ? loaded(2) : receipt);
      expect(midway.model.name).toBe(name);
      expect(midway.commands ?? []).toHaveLength(0);
      const settled = update(midway.model, first === "load" ? receipt : loaded(2));
      expect(settled.model.name).toBe(name);
      expect(settled.model.templateAutosave.status._tag).toBe("Saved");
      const newerName = "Second device save";
      const newer = {
        ...saved,
        revision: 4,
        name: newerName,
        input: { ...saved.input, name: newerName },
      };
      const newerWire = await Effect.runPromise(
        Schema.encodeEffect(Schema.toCodecJson(TemplateViewData))(newer),
      );
      const reply = await runCommand({
        commands: settled.commands?.slice(0, 1),
        fetch: (request) =>
          Response.json(
            Str.endsWith("/templates")(new URL(request.url).pathname)
              ? [newerWire]
              : { items: [], nextCursor: null },
          ),
      });
      const final = update(settled.model, reply);
      expect(final.model.name).toBe(newerName);
      expect(final.commands ?? []).toHaveLength(0);
    });
  }
}
