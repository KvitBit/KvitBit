import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  IsoDate,
  TemplateId,
  TemplateView,
  WorkspaceId,
  WorkspaceSlug,
  type WorkspaceSummary,
} from "@kvitbit/domain/contract";
import { idempotencyHeaders, ifMatchHeaders, uuidV7 } from "@kvitbit/ui-port/api";
import { sessionCookie } from "@kvitbit/ui-port/api/transport";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { act, type ReactElement } from "react";
import { makeSessionApiRunner } from "../../runtime/api-client-runtime";
import { ApiProvider } from "../../runtime/api-provider-view";
import { ApiContext, type ApiRunner } from "../../runtime/api-runtime";
import { makeAuthFetch } from "../../session/auth-http";
import { type Session, SessionContext } from "../../session/session-context";
import { backButtonsAt } from "../../testing/back-buttons";
import { clientRoot, waitForRender } from "../../testing/client-root";
import { allText, hostTree } from "../../testing/element-tree";
import { eventually } from "../../testing/eventually";
import { expoRouterStandIn, installExpoRouterStandIn } from "../../testing/expo-router-stand-in";
import { lookupResponse } from "../../testing/lookups";
import { SignedInTestSession, TestProviders } from "../../testing/providers";
import { recordedOverlay } from "../../testing/recorded-overlay";
import { TemplatesProbe } from "../../testing/test-probes";
import { WorkspaceProvider } from "../../workspace/workspace-provider";
import {
  buildScheduleEvery,
  buildTemplateInput,
  decodeTemplate,
  emptyTemplateForm,
  filterTemplates,
  occurrenceAt,
  previewOccurrences,
  type ScheduleFormState,
  scheduleFormFromView,
  scheduleStateOf,
  templateFormFromView,
} from "./model";
import type { useTemplateActions } from "./template-actions";
import type { TemplateFormActionsProbeState } from "./template-actions.test-probe";

installExpoRouterStandIn(() => ({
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
const { SyncScreen } = await import("../sync/sync-screen");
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

const TemplateViewJson = Schema.toCodecJson(TemplateView);
const activeScheduleWire = {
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
};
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
  schedule: activeScheduleWire,
};

const decodeTemplateWire = (wire: Schema.Json): TemplateView =>
  Effect.runSync(Schema.decodeEffect(TemplateViewJson)(wire));

const activeTemplate = decodeTemplateWire(activeTemplateWire);

const refreshedTemplateWire = {
  ...activeTemplateWire,
  name: "Updated elsewhere",
  revision: 3,
  input: {
    ...activeTemplateWire.input,
    name: "Updated elsewhere",
    due: { inDays: 60 },
  },
};
const refreshedTemplate = decodeTemplateWire(refreshedTemplateWire);

const decodeTemplateWrite = Schema.decodeUnknownOption(
  Schema.Struct({
    name: Schema.String,
    due: Schema.optional(Schema.Struct({ inDays: Schema.Int })),
  }),
);

const makeTemplateUpdateServer = (initial: typeof activeTemplateWire) => {
  let template = initial;
  const updates: Array<{ readonly ifMatch: string | null; readonly payload: unknown }> = [];
  const server = Bun.serve({
    port: 0,
    fetch: async (req) => {
      const { pathname } = new URL(req.url);
      if (Str.endsWith(`/templates/${TPL_1}`)(pathname) && req.method === "GET")
        return Response.json(template);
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
    ...activeScheduleWire,
    id: "01937c7a-0000-7000-8000-000000000702",
    every: { months: 3 },
    paused: true,
    pausedReason: "fx.rate_missing" as const,
  },
};
const pausedTemplate = decodeTemplateWire(pausedTemplateWire);

describe("templates & recurring model", () => {
  test("decodes template and classifies schedule states and filters", () => {
    const active = decodeTemplate(activeTemplate);
    const paused = decodeTemplate(pausedTemplate);
    const oneOff = decodeTemplate({ ...activeTemplate, schedule: null });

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

const nativeHandler = (host: Element | null, event: "onChangeText" | "onBlur" | "onPress") => {
  if (host === null) throw new Error("Missing native control");
  const key = Option.getOrUndefined(Arr.findFirst(Rec.keys(host), Str.startsWith("__reactProps$")));
  const props: unknown = key === undefined ? undefined : Reflect.get(host, key);
  const handler: unknown = Predicate.isObject(props) ? Reflect.get(props, event) : undefined;
  if (!Predicate.isFunction(handler)) throw new Error(`Missing ${event}`);
  return handler;
};

describe("templates screens and API integration", () => {
  const root = clientRoot();
  let server: ReturnType<typeof Bun.serve>;

  beforeAll(() => {
    server = Bun.serve({
      port: 0,
      fetch: (req) => {
        const url = new URL(req.url);
        const path = Str.replace(TRAILING_SLASH_RE, "")(url.pathname);
        if (path === `/api/v1/workspaces/${WS_ID}/lookups` && req.method === "GET") {
          return lookupResponse({ templates: [activeTemplateWire, pausedTemplateWire] });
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
      <SignedInTestSession origin={server.url.origin}>
        <ApiProvider token="tok" origin={server.url.origin}>
          <WorkspaceProvider
            workspace={WORKSPACE}
            workspaces={[WORKSPACE]}
            reload={() => undefined}
          >
            {node}
          </WorkspaceProvider>
        </ApiProvider>
      </SignedInTestSession>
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

  test("an older write acknowledgement preserves a newer synchronized template", async () => {
    const local = {
      ...activeTemplateWire,
      name: "Local edit",
      revision: 3,
      input: { ...activeTemplateWire.input, name: "Local edit" },
    };
    const newer = {
      ...local,
      name: "Updated from another device",
      revision: 4,
      input: { ...local.input, name: "Updated from another device" },
    };
    const pendingWrite = Promise.withResolvers<void>();
    let current = activeTemplateWire;
    let writeRevision: string | null | undefined;
    const delayedServer = Bun.serve({
      port: 0,
      fetch: async (req) => {
        const url = new URL(req.url);
        if (req.method === "GET" && Str.endsWith(`/templates/${TPL_1}`)(url.pathname))
          return Response.json(current);
        if (req.method === "PUT") {
          writeRevision = req.headers.get("if-match");
          current = local;
          await pendingWrite.promise;
          return Response.json(local);
        }
        if (Str.endsWith("/changes")(url.pathname))
          return Response.json({
            changes: [],
            nextCursor: "0",
            hasMore: false,
            tag: "v1",
            viewTag: "0",
          });
        if (Str.endsWith("/lookups")(url.pathname)) {
          const tag = String(current.revision);
          return Response.json({
            ...(await lookupResponse({ templates: [current] }).json()),
            templates:
              url.searchParams.get("templates") === tag
                ? { _tag: "Current" }
                : { _tag: "Fresh", tag, value: [current] },
          });
        }
        return Response.json({ items: [], nextCursor: null });
      },
    });
    const api = makeSessionApiRunner({
      origin: delayedServer.url.origin,
      credentials: sessionCookie,
      acceptLanguage: () => "en",
      userId: "template-test-owner",
    });
    const field = () => root.container().querySelector('[testid="template-name"]');
    const apply = () => root.container().querySelector('[testid="template-apply"]');
    const conflict = () => Str.includes("Someone else changed")(root.container().textContent ?? "");
    const overlay = recordedOverlay();
    try {
      await api.store((store) => store.lookup({ kind: "templates", workspaceId: WS_ID }));
      await api.session((session) => session.sync(WS_ID));
      await root.render(
        <ApiContext.Provider value={api}>
          <SessionContext.Provider value={templateTestSession(delayedServer.url.origin)}>
            <TestProviders overlay={overlay}>
              <WorkspaceProvider
                workspace={WORKSPACE}
                workspaces={[WORKSPACE]}
                reload={() => undefined}
              >
                <TemplateDetailScreen id={TPL_1} />
              </WorkspaceProvider>
            </TestProviders>
          </SessionContext.Provider>
        </ApiContext.Provider>,
      );
      await waitForRender({
        check: () => field()?.getAttribute("value") === activeTemplateWire.name,
        attempts: 150,
        label: "initial value",
      });
      await act(() => {
        nativeHandler(field(), "onChangeText")(local.name);
      });
      await act(() => {
        nativeHandler(apply(), "onPress")();
      });
      await waitForRender({
        check: () => writeRevision !== undefined,
        attempts: 150,
        label: "write in flight",
      });
      expect(writeRevision).toBe('"2"');
      current = newer;
      await act(async () => {
        await api.session((session) => session.sync(WS_ID));
      });
      await waitForRender({ check: conflict, attempts: 150, label: "cross-device conflict" });
      expect(field()?.getAttribute("value")).toBe(local.name);
      await act(() => {
        pendingWrite.resolve();
      });
      await waitForRender({
        check: () => overlay.toasts.length > 0 && field()?.getAttribute("value") === newer.name,
        attempts: 150,
        label: "write acknowledged and newer revision rendered",
      });
      expect(field()?.getAttribute("value")).toBe(newer.name);
      expect(conflict()).toBe(false);
    } finally {
      pendingWrite.resolve();
      await root.render(null);
      await api.dispose();
      delayedServer.stop(true);
    }
  });

  for (const [tab, testId, original, edit, latest] of [
    ["template", "template-name", pausedTemplateWire.name, "Local edit", "Remote change"],
    ["schedule", "schedule-count", "3", "5", "6"],
  ] as const) {
    test(`${tab} keeps its draft revision through sync and clears conflicts only after server validation`, async () => {
      let current = pausedTemplateWire;
      let offline = false;
      const writes: Array<string | null> = [];
      const overlay = recordedOverlay();
      const conflictServer = Bun.serve({
        port: 0,
        fetch: (req) => {
          const path = new URL(req.url).pathname;
          if (req.method === "GET" && Str.endsWith(`/templates/${TPL_2}`)(path))
            return Response.json(current);
          if (req.method === "PUT") {
            writes.push(req.headers.get("if-match"));
            return Response.json(
              { _tag: "PreconditionFailed", currentRevision: current.revision },
              { status: 412 },
            );
          }
          if (Str.endsWith("/changes")(path))
            return Response.json({ changes: [], nextCursor: "0", hasMore: false, tag: "v1" });
          if (Str.endsWith("/lookups")(path))
            return offline
              ? new Response(null, { status: 503 })
              : lookupResponse({ templates: [current] });
          return Response.json({ items: [], nextCursor: null });
        },
      });
      const api = makeSessionApiRunner({
        origin: conflictServer.url.origin,
        credentials: sessionCookie,
        acceptLanguage: () => "en",
        userId: `template-${tab}`,
      });
      const field = () => root.container().querySelector(`[testid="${testId}"]`);
      const value = () => field()?.getAttribute("value");
      const reload = () => root.container().querySelector('[testid="autosave-reload"]');
      const pressReload = () =>
        act(() => {
          nativeHandler(reload(), "onPress")();
        });
      const sync = () => api.session((session) => session.sync(WS_ID));
      try {
        await api.store((store) => store.lookup({ kind: "templates", workspaceId: WS_ID }));
        await sync();
        await root.render(
          within(
            <ApiContext.Provider value={api}>
              <TestProviders overlay={overlay}>
                <TemplateDetailScreen id={TPL_2} initialTab={tab} />
              </TestProviders>
            </ApiContext.Provider>,
          ),
        );
        await waitForRender({
          check: () => value() === original,
          attempts: 150,
          label: "initial draft",
        });
        await act(() => {
          nativeHandler(field(), "onChangeText")(edit);
        });
        current = {
          ...pausedTemplateWire,
          revision: 3,
          name: "Remote change",
          input: { ...pausedTemplateWire.input, name: "Remote change", note: "Remote note" },
          schedule: { ...pausedTemplateWire.schedule, every: { months: 6 } },
        };
        await act(async () => {
          await sync();
        });
        await waitForRender({
          check: () => Str.includes("Someone else changed")(root.container().textContent ?? ""),
          attempts: 150,
          label: "concurrent update",
        });
        expect(value()).toBe(edit);
        await act(() => {
          nativeHandler(field(), "onBlur")();
        });
        await waitForRender({ check: () => reload() !== null, attempts: 150, label: "conflict" });
        expect(writes).toEqual(['"2"']);

        offline = true;
        await pressReload();
        await waitForRender({
          check: () => overlay.toasts.length > 0,
          attempts: 150,
          label: "failed reload",
        });
        expect(value()).toBe(edit);
        expect(reload()).not.toBeNull();

        offline = false;
        await pressReload();
        await waitForRender({
          check: () => value() === latest && reload() === null,
          attempts: 150,
          label: "validated reload",
        });
        await act(() => {
          nativeHandler(field(), "onChangeText")(edit);
        });
        await act(() => {
          nativeHandler(field(), "onBlur")();
        });
        await waitForRender({ check: () => writes.length === 2, attempts: 150 });
        expect(writes).toEqual(['"2"', '"3"']);
      } finally {
        await root.render(null);
        await api.dispose();
        conflictServer.stop(true);
      }
    });
  }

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

  for (const [operation, expectedFeedback] of [
    ["create", "Waiting to sync"],
    ["update", "WaitingToSync"],
    ["removeSchedule", "Waiting to sync"],
    ["paused", "Failed"],
  ] as const) {
    test(`unavailable template server handles ${operation} without a false save`, async () => {
      const unavailable = Bun.serve({
        port: 0,
        fetch: () => Response.json({ _tag: "Unavailable" }, { status: 503 }),
      });
      const origin = unavailable.url.origin;
      const api = makeSessionApiRunner({
        origin,
        credentials: sessionCookie,
        acceptLanguage: () => "en",
        userId: `template-${operation}`,
      });
      const loaded = decodeTemplate(
        operation === "paused"
          ? pausedTemplate
          : {
              ...activeTemplate,
              schedule: operation === "removeSchedule" ? activeTemplate.schedule : null,
            },
      );
      if (loaded === null) throw new Error("Missing template");
      const overlay = recordedOverlay();
      let actions: ReturnType<typeof useTemplateActions> | undefined;
      try {
        await root.render(
          <ApiContext.Provider value={api}>
            <SessionContext.Provider value={templateTestSession(origin)}>
              <TestProviders overlay={overlay}>
                <WorkspaceProvider
                  workspace={WORKSPACE}
                  workspaces={[WORKSPACE]}
                  reload={() => undefined}
                >
                  <TemplateActionsProbe
                    templateId={operation === "create" ? null : loaded.id}
                    loaded={loaded}
                    formRef={{ current: templateFormFromView(loaded) }}
                    scheduleFormRef={{
                      current: scheduleFormFromView(
                        loaded.schedule,
                        loaded.kind,
                        IsoDate.make("2026-11-01"),
                      ),
                    }}
                    sink={(next) => {
                      actions = next;
                    }}
                  />
                </WorkspaceProvider>
              </TestProviders>
            </SessionContext.Provider>
          </ApiContext.Provider>,
        );
        await act(() => {
          if (operation === "create") actions?.save();
          else if (operation === "removeSchedule") actions?.removeSchedule();
          else actions?.templateAutosave.commitNow();
        });
        const status = () => actions?.templateAutosave.state.status._tag;
        await waitForRender({
          check: () =>
            overlay.toasts.length > 0 || status() === "WaitingToSync" || status() === "Failed",
          attempts: 200,
          label: operation,
        });
        const rows = await api.store((store) =>
          store.outbox({ _tag: "Workspace", workspaceId: WS_ID }),
        );
        if (rows._tag === "Err") throw new Error(rows.error._tag);
        expect(Arr.map(rows.value, (row) => row.kind)).toEqual(
          operation === "paused" ? [] : [`templates.${operation}`],
        );
        expect(overlay.toasts[0] ?? status()).toBe(expectedFeedback);
        if (operation === "paused") return;
        await root.render(
          <ApiContext.Provider value={api}>
            <TestProviders overlay={overlay}>
              <WorkspaceProvider
                workspace={WORKSPACE}
                workspaces={[WORKSPACE]}
                reload={() => undefined}
              >
                <SyncScreen />
              </WorkspaceProvider>
            </TestProviders>
          </ApiContext.Provider>,
        );
        await waitForRender({
          check: () => Str.includes(root.container().textContent ?? "", "Waiting to sync"),
          attempts: 100,
          label: "durable pending row",
        });
        expect(root.container().textContent).toContain("Discard");
      } finally {
        await root.render(null);
        await api.dispose();
        unavailable.stop(true);
      }
    });
  }

  test("a stale removal shows the current schedule and an explicit retry", async () => {
    const live = Bun.serve({
      port: 0,
      fetch: () => lookupResponse({ templates: [activeTemplateWire] }),
    });
    const api = makeSessionApiRunner({
      origin: live.url.origin,
      credentials: sessionCookie,
      acceptLanguage: () => "en",
      userId: "conflicted-removal",
    });
    const conflicted: ApiRunner = {
      ...api,
      store: (call) =>
        api.store((store) =>
          call({
            ...store,
            outbox: (scope) =>
              Effect.succeed(
                scope._tag === "Account"
                  ? []
                  : [
                      {
                        id: "detach",
                        kind: "templates.removeSchedule",
                        scope: {
                          _tag: "Workspace",
                          workspaceId: WS_ID,
                          userId: "conflicted-removal",
                        },
                        aggregate: `template:${TPL_1}`,
                        target: { _tag: "Server", id: TPL_1 },
                        requestKey: "detach",
                        expectedRevision: 1,
                        payload: null,
                        attempts: 1,
                        firstSentAt: 1,
                        createdAt: 1,
                        seq: 1,
                        state: { _tag: "Stale", reason: "revisionChanged" },
                      },
                    ],
              ),
          }),
        ),
    };
    try {
      await root.render(
        <ApiContext.Provider value={conflicted}>
          <TestProviders overlay={recordedOverlay()}>
            <WorkspaceProvider
              workspace={WORKSPACE}
              workspaces={[WORKSPACE]}
              reload={() => undefined}
            >
              <SyncScreen />
            </WorkspaceProvider>
          </TestProviders>
        </ApiContext.Provider>,
      );
      await waitForRender({
        check: () => Str.includes(root.container().textContent ?? "", "Current server version"),
        attempts: 100,
        label: "current schedule",
      });
      const text = root.container().textContent;
      expect(text).toContain("Monthly Hosting");
      expect(text).toContain("Stop repeating");
      expect(text).toContain("Try again");
      expect(text).toContain("Discard");
    } finally {
      await root.render(null);
      await api.dispose();
      live.stop(true);
    }
  });

  test("trailing body and schedule autosave edits use the updated revision in If-Match", async () => {
    const loaded = decodeTemplate(activeTemplate);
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
        if (req.method === "GET") return Response.json({ ...activeTemplateWire, revision: rev });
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
          <SignedInTestSession origin={trailingServer.url.origin}>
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
          </SignedInTestSession>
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
    const initial = decodeTemplate(activeTemplate);
    const refreshed = decodeTemplate(refreshedTemplate);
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
    const initial = decodeTemplate(activeTemplate);
    const refreshed = decodeTemplate(refreshedTemplate);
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
    const initial = decodeTemplate(activeTemplate);
    const refreshed = decodeTemplate(refreshedTemplate);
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
