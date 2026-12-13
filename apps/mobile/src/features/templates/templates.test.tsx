import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import {
  IsoDate,
  TemplateId,
  type TemplateView,
  WorkspaceId,
  WorkspaceSlug,
  type WorkspaceSummary,
} from "@kvitbit/domain/contract";
import { idempotencyHeaders, ifMatchHeaders, uuidV7 } from "@kvitbit/ui-port/api";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { act, type ReactElement } from "react";
import { ApiProvider } from "../../runtime/api-provider-view";
import type { ApiRunner } from "../../runtime/api-runtime";
import { makeAuthFetch } from "../../session/auth-http";
import { type Session, SessionContext } from "../../session/session-context";
import { SessionProvider } from "../../session/session-provider";
import { backButtonsAt } from "../../testing/back-buttons";
import { clientRoot, waitForRender } from "../../testing/client-root";
import { allText, hostTree } from "../../testing/element-tree";
import { eventually } from "../../testing/eventually";
import { expoRouterStandIn } from "../../testing/expo-router-stand-in";
import { TestProviders } from "../../testing/providers";
import { recordedOverlay } from "../../testing/recorded-overlay";
import { WorkspaceProvider } from "../../workspace/workspace-provider";
import { TemplatesProbe } from "../test-probes";
import {
  buildScheduleEvery,
  buildTemplateInput,
  decodeTemplate,
  emptyTemplateForm,
  filterTemplates,
  occurrenceAt,
  previewOccurrences,
  type ScheduleFormState,
  scheduleStateOf,
  templateFormFromView,
} from "./model";
import type { useTemplateActions } from "./template-actions";
import type { TemplateFormActionsProbeState } from "./template-actions.test-probe";

mock.module("expo-router", () => ({
  ...expoRouterStandIn(),
  router: {
    back: () => undefined,
    canGoBack: () => true,
    push: () => undefined,
    replace: () => undefined,
  },
}));

const { TemplatesListScreen } = await import("./templates-list-screen");
const { TemplateDetailScreen } = await import("./template-detail-screen");
const { TemplateActionsProbe, TemplateFormActionsProbe } = await import(
  "./template-actions.test-probe"
);

const WS_ID = WorkspaceId.make("01937c7a-0000-7000-8000-000000000001");
const TPL_1 = TemplateId.make("01937c7a-0000-7000-8000-000000000401");
const TPL_2 = TemplateId.make("01937c7a-0000-7000-8000-000000000402");
const CONTACT_1 = "01937c7a-0000-7000-8000-000000000501";
const DOC_1 = "01937c7a-0000-7000-8000-000000000601";

const WORKSPACE: WorkspaceSummary = {
  id: WS_ID,
  slug: WorkspaceSlug.make("acme"),
  name: "Acme s.r.o.",
  role: "owner",
  memberCount: 1,
  taxRegime: "vat_payer",
  closed: false,
};

const TRAILING_SLASH_RE = /\/$/;

const activeTemplateWire = {
  id: TPL_1,
  name: "Monthly Hosting",
  revision: 2,
  archived: false,
  input: {
    name: "Monthly Hosting",
    kind: "invoice",
    contact: CONTACT_1,
    currency: "CZK",
    language: "cs",
    due: { inDays: 14 },
    paymentMethod: "bank_transfer",
    note: "Thank you",
    lines: [
      {
        description: "Cloud server",
        quantity: "1",
        unit: "month",
        unitPrice: "2500",
        vat: "standard",
      },
    ],
  },
  schedule: {
    id: "01937c7a-0000-7000-8000-000000000701",
    every: { months: 1 },
    startOn: "2026-11-01",
    endOn: null,
    issueAs: "invoice",
    autoSend: true,
    nextOccurrence: "2026-12-01",
    paused: false,
    pausedReason: null,
    pausedError: null,
  },
};

const refreshedTemplateWire: TemplateView = {
  ...activeTemplateWire,
  name: "Updated elsewhere",
  revision: 3,
  input: {
    ...activeTemplateWire.input,
    name: "Updated elsewhere",
    due: { inDays: 60 },
  },
};

const decodeTemplateWrite = Schema.decodeUnknownOption(
  Schema.Struct({
    name: Schema.String,
    due: Schema.optional(Schema.Struct({ inDays: Schema.Int })),
  }),
);

const makeTemplateUpdateServer = (initial: TemplateView) => {
  let template = initial;
  const updates: Array<{ readonly ifMatch: string | null; readonly payload: unknown }> = [];
  const server = Bun.serve({
    port: 0,
    fetch: async (req) => {
      const { pathname } = new URL(req.url);
      if (!Str.endsWith(`/templates/${TPL_1}`)(pathname) || req.method !== "PUT") {
        return Response.json({ _tag: "NotFound" }, { status: 404 });
      }
      const payload: unknown = await req.json();
      const ifMatch = req.headers.get("if-match");
      updates.push({ ifMatch, payload });
      if (ifMatch !== `"${template.revision}"`) {
        return Response.json(
          { _tag: "PreconditionFailed", currentRevision: template.revision },
          { status: 412 },
        );
      }
      const decoded = decodeTemplateWrite(payload);
      if (Option.isNone(decoded)) return Response.json({ _tag: "Invalid" }, { status: 400 });
      template = {
        ...template,
        revision: template.revision + 1,
      };
      return Response.json(template);
    },
  });
  return { server, updates };
};

const templateTestSession = (origin: string): Session => ({
  state: {
    status: "signed-in",
    user: {
      id: "template-test-user",
      name: "Template test",
      email: "template@example.test",
      emailVerified: true,
    },
    token: "tok",
  },
  origin,
  auth: makeAuthFetch(origin, () => "tok"),
  signedIn: async () => true,
  refresh: async () => undefined,
  clear: async () => undefined,
});

const pausedTemplateWire = {
  ...activeTemplateWire,
  id: TPL_2,
  name: "Quarterly Retainer",
  schedule: {
    ...activeTemplateWire.schedule,
    id: "01937c7a-0000-7000-8000-000000000702",
    every: { months: 3 },
    paused: true,
    pausedReason: "fx.rate_missing" as const,
  },
};

describe("templates & recurring model", () => {
  test("decodes template and classifies schedule states and filters", () => {
    const active = decodeTemplate(activeTemplateWire);
    const paused = decodeTemplate(pausedTemplateWire);
    const oneOff = decodeTemplate({ ...activeTemplateWire, schedule: null });

    if (active === null || paused === null || oneOff === null) {
      throw new Error("Expected all template fixtures to decode");
    }
    expect(scheduleStateOf(active.schedule)).toBe("active");
    expect(scheduleStateOf(paused.schedule)).toBe("paused");
    expect(scheduleStateOf(oneOff.schedule)).toBe("none");

    expect(filterTemplates([active, paused, oneOff], "active")).toHaveLength(1);
    expect(filterTemplates([active, paused, oneOff], "paused")).toHaveLength(1);
    expect(filterTemplates([active, paused, oneOff], "one_off")).toHaveLength(1);
  });

  test("previews only dates the schedule can represent", () => {
    expect(
      previewOccurrences({
        startOn: "9999-12-01",
        every: { months: 1 },
        endOn: "9999-12-31",
      }),
    ).toEqual([IsoDate.make("9999-12-01")]);
    expect(
      previewOccurrences({
        startOn: "9999-12-24",
        every: { weeks: 1 },
        endOn: "",
      }),
    ).toEqual([IsoDate.make("9999-12-24"), IsoDate.make("9999-12-31")]);
    expect(occurrenceAt(IsoDate.make("0001-01-31"), { months: 1 }, 1)).toBe(
      IsoDate.make("0001-02-28"),
    );
  });

  test("previews recurring dates with month-end clamping and endOn cutoff", () => {
    expect(occurrenceAt(IsoDate.make("2026-01-31"), { months: 1 }, 1)).toBe(
      IsoDate.make("2026-02-28"),
    );
    expect(occurrenceAt(IsoDate.make("2024-01-31"), { months: 1 }, 1)).toBe(
      IsoDate.make("2024-02-29"),
    );
    expect(occurrenceAt(IsoDate.make("2026-11-01"), { weeks: 2 }, 2)).toBe(
      IsoDate.make("2026-11-29"),
    );

    expect(
      previewOccurrences({
        startOn: "2026-01-31",
        every: { months: 1 },
        endOn: "2026-03-15",
        count: 3,
      }),
    ).toEqual([IsoDate.make("2026-01-31"), IsoDate.make("2026-02-28")]);
    expect(buildScheduleEvery("months", "3")).toEqual({ months: 3 });
    expect(buildScheduleEvery("weeks", "0")).toBeNull();
  });

  test("validates and builds TemplateInput", () => {
    const invalid = buildTemplateInput(emptyTemplateForm());
    expect(invalid.input).toBeNull();
    expect(invalid.errors["name"]).toBe("required");
    expect(invalid.errors["contact"]).toBe("required");

    const valid = buildTemplateInput({
      ...emptyTemplateForm(),
      name: "Hosting",
      contact: CONTACT_1,
      lines: [
        {
          id: "l1",
          description: "VPS",
          quantity: "2",
          unit: "ks",
          unitPrice: "500",
          vat: "standard",
        },
      ],
    });
    expect(valid.input).not.toBeNull();
    expect(valid.input?.name).toBe("Hosting");
    expect(valid.input?.lines).toHaveLength(1);
  });
});

describe("templates screens and API integration", () => {
  const root = clientRoot();
  let server: ReturnType<typeof Bun.serve>;

  beforeAll(() => {
    server = Bun.serve({
      port: 0,
      fetch: (req) => {
        const url = new URL(req.url);
        const path = Str.replace(TRAILING_SLASH_RE, "")(url.pathname);
        if (Str.endsWith("/templates")(path) && req.method === "GET") {
          return Response.json([activeTemplateWire, pausedTemplateWire]);
        }
        if (Str.endsWith(`/templates/${TPL_1}`)(path) && req.method === "GET") {
          return Response.json(activeTemplateWire);
        }
        if (Str.endsWith(`/templates/${TPL_2}`)(path) && req.method === "GET") {
          return Response.json(pausedTemplateWire);
        }
        if (Str.endsWith(`/templates/${TPL_2}/schedule`)(path) && req.method === "PUT") {
          return Response.json({ ...pausedTemplateWire, revision: 3 });
        }
        if (Str.endsWith(`/templates/${TPL_2}/resume`)(path) && req.method === "POST") {
          return Response.json({
            ...pausedTemplateWire,
            revision: 4,
            schedule: { ...pausedTemplateWire.schedule, paused: false, pausedReason: null },
          });
        }
        if (Str.endsWith(`/templates/${TPL_2}/runs`)(path) && req.method === "GET") {
          return Response.json({
            items: [
              {
                occurrence: "2026-11-01",
                outcome: "issued",
                at: "2026-11-01T08:00:00Z",
                document: { id: DOC_1, number: "2026-0042" },
                delivery: null,
                failure: null,
              },
              {
                occurrence: "2026-10-01",
                outcome: "failed",
                at: "2026-10-01T08:00:00Z",
                document: null,
                delivery: null,
                failure: "fx.rate_missing",
              },
            ],
            nextCursor: null,
          });
        }
        if (Str.endsWith("/contacts")(path) && req.method === "GET") {
          return Response.json({
            items: [{ id: CONTACT_1, name: "Client A" }],
            nextCursor: null,
          });
        }
        return Response.json({ _tag: "NotFound", entity: "Template" }, { status: 404 });
      },
    });
  });

  afterAll(() => {
    server.stop(true);
  });

  const within = (node: ReactElement) => (
    <TestProviders overlay={recordedOverlay()}>
      <ApiProvider token="tok" origin={server.url.origin}>
        <SessionProvider origin={server.url.origin}>
          <WorkspaceProvider
            workspace={WORKSPACE}
            workspaces={[WORKSPACE]}
            reload={() => undefined}
          >
            {node}
          </WorkspaceProvider>
        </SessionProvider>
      </ApiProvider>
    </TestProviders>
  );

  const withTemplateActions = (origin: string, node: ReactElement) => (
    <TestProviders overlay={recordedOverlay()}>
      <SessionContext.Provider value={templateTestSession(origin)}>
        <ApiProvider token="tok" origin={origin}>
          <WorkspaceProvider
            workspace={WORKSPACE}
            workspaces={[WORKSPACE]}
            reload={() => undefined}
          >
            {node}
          </WorkspaceProvider>
        </ApiProvider>
      </SessionContext.Provider>
    </TestProviders>
  );

  const createTemplateActionsProbe = (testRoot: ReturnType<typeof clientRoot>, origin: string) => {
    let state: TemplateFormActionsProbeState | null = null;
    const render = (loaded: NonNullable<ReturnType<typeof decodeTemplate>>) =>
      testRoot.render(
        withTemplateActions(
          origin,
          <TemplateFormActionsProbe
            templateId={TPL_1}
            loaded={loaded}
            sink={(next) => {
              state = next;
            }}
          />,
        ),
      );
    const current = () => {
      if (state === null) throw new Error("Template forms did not render");
      return state;
    };
    return { render, current };
  };

  const editTemplateName = (probe: ReturnType<typeof createTemplateActionsProbe>, name: string) =>
    act(() => {
      const forms = probe.current().forms;
      const next = { ...forms.form, name };
      forms.formRef.current = next;
      forms.setForm(next);
      forms.markBodyDirty();
    });

  test("phones reach templates from More, so the list offers Back; the wide rail lists it", () => {
    expect(backButtonsAt(390, <TemplatesListScreen />, within)).toBe(1);
    expect(backButtonsAt(600, <TemplatesListScreen />, within)).toBe(0);
    expect(backButtonsAt(1280, <TemplatesListScreen />, within)).toBe(0);
  });

  test("screens render expected controls via hostTree", () => {
    const listText = allText(hostTree(<TemplatesListScreen />, within));
    expect(listText).toContain("Invoice templates");
    expect(listText).toContain("Active");
    expect(listText).toContain("Paused after failure");

    const newTemplateId = "new";
    const newText = allText(
      hostTree(<TemplateDetailScreen id={newTemplateId} initialTab="template" />, within),
    );
    expect(newText).toContain("New template");
    expect(newText).toContain("Template name");
    expect(newText).toContain("Due in (days)");
  });

  test("puts Apply before the editor for an active schedule", async () => {
    await root.render(within(<TemplateDetailScreen key={TPL_1} id={TPL_1} />));
    const controls = () =>
      root.container().querySelectorAll('[testid="template-apply"], [testid="template-name"]');
    await waitForRender({
      check: () => controls().length === 2,
      attempts: 100,
      label: "scheduled template actions",
    });
    expect(controls()[0]?.getAttribute("testid")).toBe("template-apply");
  });

  test("loads a saved template into the editor", async () => {
    await root.render(within(<TemplateDetailScreen id={TPL_2} />));

    const nameValue = () =>
      root.container().querySelector('[testid="template-name"]')?.getAttribute("value");
    await waitForRender({
      check: () => Str.includes(pausedTemplateWire.name)(root.container().textContent ?? ""),
      attempts: 100,
      label: "the saved template editor",
    });
    expect(nameValue()).toBe(pausedTemplateWire.name);
    expect(root.container().querySelector('[testid="template-apply"]')).toBeNull();
    expect(root.container().querySelector('[testid="template-issue-now"]')).not.toBeNull();
  });

  test("end-to-end API runtime lists templates, updates schedule, resumes, and reads runs", async () => {
    const observed = { api: Option.none<ApiRunner>() };
    let count = 0;

    await root.render(
      within(
        <TemplatesProbe
          workspaceId={WS_ID}
          onReady={(a, n) => {
            observed.api = Option.some(a);
            count = n;
          }}
        />,
      ),
    );
    await Effect.runPromise(
      eventually(
        () => count === 2 && Option.isSome(observed.api),
        () => `count=${count} html=${root.container().innerHTML}`,
      ),
    );
    expect(count).toBe(2);

    const api = Option.getOrNull(observed.api);
    if (api === null) throw new Error("Templates API provider did not mount");

    // Set schedule with If-Match
    const scheduled = await api.run((c) =>
      c.templates.setSchedule({
        params: { workspaceId: WS_ID, templateId: TPL_2 },
        headers: ifMatchHeaders(2),
        payload: {
          every: { months: 3 },
          startOn: IsoDate.make("2026-11-01"),
          issueAs: "invoice",
          autoSend: true,
        },
      }),
    );
    expect(scheduled._tag).toBe("Ok");

    // Resume paused schedule
    const resumed = await api.run((c) =>
      c.templates.resume({ params: { workspaceId: WS_ID, templateId: TPL_2 } }),
    );
    if (resumed._tag !== "Ok") throw new Error("Expected schedule resume to succeed");
    expect(decodeTemplate(resumed.value)?.schedule?.paused).toBe(false);

    // Read run history
    const runs = await api.run((c) =>
      c.templates.runs({ params: { workspaceId: WS_ID, templateId: TPL_2 }, query: {} }),
    );
    if (runs._tag !== "Ok") throw new Error("Expected recurring run history");
    expect(runs.value.items).toHaveLength(2);
    expect(runs.value.items[0]?.document?.number).toBe("2026-0042");
    expect(String(runs.value.items[1]?.failure)).toBe("fx.rate_missing");

    const key = await Effect.runPromise(uuidV7);
    expect(idempotencyHeaders(key)["idempotency-key"]).toBe(key);
  });

  test("trailing body and schedule autosave edits use the updated revision in If-Match", async () => {
    const loaded = decodeTemplate(activeTemplateWire);
    if (loaded === null) throw new Error("Expected decoded template");
    const bodyIfMatches: Array<string | null> = [];
    const scheduleIfMatches: Array<string | null> = [];
    let releaseBody: (() => void) | null = null;
    let releaseSchedule: (() => void) | null = null;
    let rev = 2;

    const trailingServer = Bun.serve({
      port: 0,
      fetch: async (req) => {
        const path = new URL(req.url).pathname;
        if (Str.endsWith("/schedule")(path) && req.method === "PUT") {
          scheduleIfMatches.push(req.headers.get("if-match"));
          if (scheduleIfMatches.length === 1) {
            const gate = Promise.withResolvers<void>();
            releaseSchedule = gate.resolve;
            await gate.promise;
          }
          rev += 1;
          return Response.json({ ...activeTemplateWire, revision: rev });
        }
        if (req.method === "PUT") {
          bodyIfMatches.push(req.headers.get("if-match"));
          if (bodyIfMatches.length === 1) {
            const gate = Promise.withResolvers<void>();
            releaseBody = gate.resolve;
            await gate.promise;
          }
          rev += 1;
          return Response.json({ ...activeTemplateWire, revision: rev });
        }
        return Response.json({ _tag: "NotFound" }, { status: 404 });
      },
    });

    const formRef = { current: templateFormFromView(loaded) };
    const initialSchedule = {
      unit: "months",
      count: "1",
      startOn: "2026-11-01",
      endOn: "",
      issueAs: "invoice",
      autoSend: true,
    } satisfies ScheduleFormState;
    const scheduleFormRef = { current: initialSchedule };
    let actions: ReturnType<typeof useTemplateActions> | undefined;
    const current = () => {
      if (actions === undefined) throw new Error("actions not rendered");
      return actions;
    };

    try {
      await root.render(
        <TestProviders overlay={recordedOverlay()}>
          <SessionProvider origin={trailingServer.url.origin}>
            <ApiProvider token="tok" origin={trailingServer.url.origin}>
              <WorkspaceProvider
                workspace={WORKSPACE}
                workspaces={[WORKSPACE]}
                reload={() => undefined}
              >
                <TemplateActionsProbe
                  templateId={TPL_1}
                  loaded={loaded}
                  formRef={formRef}
                  scheduleFormRef={scheduleFormRef}
                  sink={(v) => {
                    actions = v;
                  }}
                />
              </WorkspaceProvider>
            </ApiProvider>
          </SessionProvider>
        </TestProviders>,
      );

      // Body trailing edit
      await act(() => {
        formRef.current = { ...formRef.current, name: "Body Edit 1" };
        current().templateAutosave.markDirty("text");
        current().templateAutosave.flush();
      });
      await waitForRender({ check: () => releaseBody !== null, attempts: 50 });
      await act(() => {
        formRef.current = { ...formRef.current, name: "Body Edit 2" };
        current().templateAutosave.markDirty("text");
      });
      await act(() => {
        releaseBody?.();
      });
      await waitForRender({
        check: () =>
          bodyIfMatches.length === 2 && current().templateAutosave.state.status._tag === "Saved",
        attempts: 50,
      });
      expect(bodyIfMatches).toEqual(['"2"', '"3"']);

      // Schedule trailing edit
      await act(() => {
        scheduleFormRef.current = { ...scheduleFormRef.current, count: "2" };
        current().scheduleAutosave.markDirty("text");
        current().scheduleAutosave.flush();
      });
      await waitForRender({ check: () => releaseSchedule !== null, attempts: 50 });
      await act(() => {
        scheduleFormRef.current = { ...scheduleFormRef.current, count: "3" };
        current().scheduleAutosave.markDirty("text");
      });
      await act(() => {
        releaseSchedule?.();
      });
      await waitForRender({
        check: () =>
          scheduleIfMatches.length === 2 &&
          current().scheduleAutosave.state.status._tag === "Saved",
        attempts: 50,
      });
      expect(scheduleIfMatches).toEqual(['"4"', '"5"']);
    } finally {
      trailingServer.stop(true);
    }
  });

  test("refreshes a clean template body and revision together before saving", async () => {
    const initial = decodeTemplate(activeTemplateWire);
    const refreshed = decodeTemplate(refreshedTemplateWire);
    if (initial === null || refreshed === null) throw new Error("Expected decoded templates");
    const fixture = makeTemplateUpdateServer(refreshedTemplateWire);
    const probe = createTemplateActionsProbe(root, fixture.server.url.origin);

    try {
      await probe.render(initial);
      await waitForRender({
        check: () => probe.current().forms.baseLoaded?.revision === 2,
        attempts: 100,
        label: "the initial template revision",
      });
      await probe.render(refreshed);
      await waitForRender({
        check: () =>
          probe.current().forms.baseLoaded?.revision === 3 &&
          probe.current().forms.form.name === "Updated elsewhere" &&
          probe.current().forms.form.dueInDays === "60",
        attempts: 100,
        label: "the refreshed template form and revision",
      });
      await act(() => probe.current().actions.save());
      await waitForRender({ check: () => fixture.updates.length === 1, attempts: 100 });

      const update = fixture.updates[0];
      if (update === undefined) throw new Error("Template update was not captured");
      const payload = decodeTemplateWrite(update.payload);
      expect(update.ifMatch).toBe('"3"');
      expect(Option.isSome(payload) && payload.value.name).toBe("Updated elsewhere");
      expect(Option.isSome(payload) && payload.value.due).toEqual({ inDays: 60 });
      await waitForRender({
        check: () => probe.current().forms.baseLoaded?.revision === 4,
        attempts: 100,
      });
      // A list read dispatched before the save completes arrives after its receipt.
      await probe.render(initial);
      expect(probe.current().forms.baseLoaded?.revision).toBe(4);
      expect(probe.current().forms.form.dueInDays).toBe("60");
    } finally {
      await root.render(null);
      fixture.server.stop(true);
    }
  });

  test("keeps a dirty manual template form on its previous revision through refresh", async () => {
    const initial = decodeTemplate(activeTemplateWire);
    const refreshed = decodeTemplate(refreshedTemplateWire);
    if (initial === null || refreshed === null) throw new Error("Expected decoded templates");
    const fixture = makeTemplateUpdateServer(refreshedTemplateWire);
    const probe = createTemplateActionsProbe(root, fixture.server.url.origin);

    try {
      await probe.render(initial);
      await waitForRender({
        check: () => probe.current().forms.baseLoaded?.revision === 2,
        attempts: 100,
        label: "the initial template revision",
      });
      editTemplateName(probe, "My local draft");
      await probe.render(refreshed);
      await waitForRender({
        check: () =>
          probe.current().forms.baseLoaded?.revision === 2 &&
          probe.current().forms.form.name === "My local draft",
        attempts: 100,
        label: "the retained manual draft and revision",
      });
      await act(() => probe.current().actions.save());
      await waitForRender({ check: () => fixture.updates.length === 1, attempts: 100 });

      const update = fixture.updates[0];
      if (update === undefined) throw new Error("Template update was not captured");
      const payload = decodeTemplateWrite(update.payload);
      expect(update.ifMatch).toBe('"2"');
      expect(Option.isSome(payload) && payload.value.name).toBe("My local draft");
    } finally {
      await root.render(null);
      fixture.server.stop(true);
    }
  });

  test("keeps a dirty autosaved template form on its previous revision through refresh", async () => {
    const initial = decodeTemplate(activeTemplateWire);
    const refreshed = decodeTemplate(refreshedTemplateWire);
    if (initial === null || refreshed === null) throw new Error("Expected decoded templates");
    const fixture = makeTemplateUpdateServer(refreshedTemplateWire);
    const probe = createTemplateActionsProbe(root, fixture.server.url.origin);

    try {
      await probe.render(initial);
      await waitForRender({
        check: () => probe.current().forms.baseLoaded?.revision === 2,
        attempts: 100,
        label: "the initial template revision",
      });
      editTemplateName(probe, "My autosave draft");
      await probe.render(refreshed);
      await waitForRender({
        check: () =>
          probe.current().forms.baseLoaded?.revision === 2 &&
          probe.current().forms.form.name === "My autosave draft",
        attempts: 100,
        label: "the retained autosave draft and revision",
      });
      await act(() => {
        const autosave = probe.current().actions.templateAutosave;
        autosave.markDirty("text");
        autosave.flush();
      });
      await waitForRender({ check: () => fixture.updates.length === 1, attempts: 150 });

      const update = fixture.updates[0];
      if (update === undefined) throw new Error("Template autosave was not captured");
      const payload = decodeTemplateWrite(update.payload);
      expect(update.ifMatch).toBe('"2"');
      expect(Option.isSome(payload) && payload.value.name).toBe("My autosave draft");
    } finally {
      await root.render(null);
      fixture.server.stop(true);
    }
  });
});
