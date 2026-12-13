import { afterAll, beforeAll, beforeEach, expect, mock, test } from "bun:test";
import {
  ContactId,
  WorkspaceId,
  WorkspaceSlug,
  type WorkspaceSummary,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import { act, type ReactNode } from "react";
import { ApiProvider } from "../../runtime/api-provider-view";
import type { ApiRunner } from "../../runtime/api-runtime";
import { makeAuthFetch } from "../../session/auth-http";
import { SessionContext } from "../../session/session-context";
import { clientRoot, waitForRender } from "../../testing/client-root";
import { expoRouterStandIn } from "../../testing/expo-router-stand-in";
import { TestProviders } from "../../testing/providers";
import { WorkspaceProvider } from "../../workspace/workspace-provider";
import { reactEventHandler } from "../documents/react-event.test-utils";
import { uiShim } from "../documents/test-ui-shim";

interface MountedApi {
  current?: ApiRunner;
}

const createdId = "01937c7a-0000-7000-8000-000000000009";
let fixtureId = "";
let openId: string | null = null;
const replaced: string[] = [];
const pushed: string[] = [];
const mockRouter = () => ({
  ...expoRouterStandIn({
    useLocalSearchParams: (): Record<string, string> =>
      openId === null ? {} : { id: openId, mode: "edit" },
  }),
  router: {
    ...expoRouterStandIn().router,
    push: (href: string) => pushed.push(href),
    replace: (href: string) => replaced.push(href),
  },
});
mock.module("expo-router", mockRouter);
const realUi = { ...(await import("../../ui")) };
const { ContactDetailScreen } = await import("./contact-detail-screen");
const root = clientRoot();
const workspace: WorkspaceSummary = {
  id: WorkspaceId.make("01937c7a-0000-7000-8000-000000000001"),
  slug: WorkspaceSlug.make("acme"),
  name: "Acme",
  role: "member",
  memberCount: 1,
  taxRegime: "vat_payer",
  closed: false,
};

const created = {
  id: createdId,
  name: "Registry s.r.o.",
  revision: 1,
  roles: ["customer"],
  ico: "27074358",
  dic: "CZ27074358",
  legalForm: "s.r.o.",
  address: { street: "Main 1", city: "Praha", postalCode: "11000", country: "CZ" },
  billingEmails: [],
  phone: null,
  note: null,
  defaults: {},
  archived: false,
};
const fromIcoCalls: unknown[] = [];
let release: (() => void) | null = null;
let server: ReturnType<typeof Bun.serve>;
let conflict = false;
let failedReads = 0;
let offline = false;

beforeAll(() => {
  mock.module("../../ui", () => uiShim);
  mock.module("expo-router", mockRouter);
  server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (Str.endsWith("/contacts/from-ico")(url.pathname)) {
        const payload: { readonly ico?: string } = await req.json();
        fromIcoCalls.push(payload);
        if (payload.ico === "00000027") {
          return Response.json(
            { _tag: "NotFound", entity: "Contact", id: "00000027" },
            { status: 404 },
          );
        }
        const pending = Promise.withResolvers<void>();
        release = pending.resolve;
        await pending.promise;
        return Response.json(created);
      }
      if (Str.endsWith("/workspaces")(url.pathname)) return Response.json([workspace]);
      if (Str.endsWith("/changes")(url.pathname))
        return Response.json({ changes: [], nextCursor: "0", hasMore: false, tag: "feed-v1" });
      if (Str.endsWith(`/contacts/${createdId}`)(url.pathname)) {
        if (!conflict) return Response.json(created);
        if (req.method === "PUT")
          return Response.json({ _tag: "PreconditionFailed", currentRevision: 2 }, { status: 412 });
        if (offline) {
          failedReads += 1;
          return new Response(null, { status: 503 });
        }
        return Response.json({ ...created, revision: 2, phone: "+420 777 000 222" });
      }
      if (Str.includes("/contacts")(url.pathname))
        return Response.json({ items: [], nextCursor: null });
      return new Response(null, { status: 404 });
    },
  });
});

beforeEach(() => {
  fixtureId = Bun.randomUUIDv7();
  openId = null;
  conflict = false;
  offline = false;
  failedReads = 0;
  replaced.length = 0;
  pushed.length = 0;
  fromIcoCalls.length = 0;
  release = null;
});

afterAll(() => {
  server.stop(true);
  mock.module("../../ui", () => realUi);
});

const container = () => root.container();
const button = (label: string) =>
  Option.getOrNull(
    Arr.findFirst(container().querySelectorAll("button"), (node) => node.textContent === label),
  );
const field = (label: string) =>
  Option.getOrNull(
    Arr.findFirst(
      container().querySelectorAll("input"),
      (node) => node.previousElementSibling?.textContent === label,
    ),
  ) ?? null;
const icoInput = () => container().querySelector('[data-testid="contact-ico-input"]');
const type = (input: Element | null, value: string) =>
  act(async () => reactEventHandler(input, "onChange")({ target: { value } }));
const click = (label: string) => act(async () => reactEventHandler(button(label), "onClick")());
const waitFor = (check: () => boolean, label: string) =>
  waitForRender({ check, attempts: 200, label });
const inputValue = (input: Element | null) => (input === null ? null : Reflect.get(input, "value"));

function renderScreen(screen: ReactNode) {
  const origin = server.url.origin;
  const session = {
    state: {
      status: "signed-in",
      user: { id: fixtureId, name: "Test", email: "t@example.test", emailVerified: true },
      token: null,
    } as const,
    origin,
    auth: makeAuthFetch(origin, () => null),
    signedIn: () => Promise.resolve(true),
    refresh: () => Promise.resolve(),
    clear: () => Promise.resolve(),
  };
  return root.render(
    <TestProviders>
      <SessionContext.Provider value={session}>
        <ApiProvider token="test-token" origin={origin}>
          <WorkspaceProvider
            workspace={workspace}
            workspaces={[workspace]}
            reload={() => undefined}
          >
            {screen}
          </WorkspaceProvider>
        </ApiProvider>
      </SessionContext.Provider>
    </TestProviders>,
  );
}

test("an invalid IČO is rejected locally and keeps the typed values", async () => {
  await renderScreen(<ContactDetailScreen key="invalid" />);
  await type(field("Phone"), "+420 777 000 111");
  await type(icoInput(), "27074359");
  await click("Look up");
  expect(fromIcoCalls).toEqual([]);
  expect(inputValue(icoInput())).toBe("27074359");
  expect(inputValue(field("Phone"))).toBe("+420 777 000 111");
});

test("no registry result shows a notice and keeps the typed values", async () => {
  await renderScreen(<ContactDetailScreen key="missing" />);
  await type(field("Phone"), "+420 777 000 111");
  await type(icoInput(), "00000027");
  await click("Look up");
  await waitFor(
    () => Str.includes("No company with this IČO was found in ARES.")(container().textContent),
    "not-found notice",
  );
  expect(fromIcoCalls).toEqual([{ ico: "00000027", role: "customer" }]);
  expect(replaced).toEqual([]);
  expect(inputValue(field("Phone"))).toBe("+420 777 000 111");
});

test("a result arriving after the IČO changed is not applied", async () => {
  await renderScreen(<ContactDetailScreen key="race" />);
  await type(icoInput(), "27074358");
  await click("Look up");
  await waitFor(() => release !== null, "pending lookup");
  await type(icoInput(), "00000019");
  await act(async () => release?.());
  await waitFor(() => button("Look up") !== null, "idle lookup");
  expect(replaced).toEqual([]);
  expect(inputValue(icoInput())).toBe("00000019");
});

test("a found company opens the saved contact in the editor with typed values kept", async () => {
  await renderScreen(<ContactDetailScreen key="found" />);
  await type(field("Phone"), "+420 777 000 111");
  await type(icoInput(), "27074358");
  await click("Look up");
  await waitFor(() => release !== null, "pending lookup");
  await act(async () => release?.());
  await waitFor(() => replaced.length === 1, "navigation to the contact");
  expect(replaced[0]).toContain(`/contacts/${createdId}`);

  openId = createdId;
  await renderScreen(<ContactDetailScreen key="opened" />);
  await waitFor(() => inputValue(icoInput()) === "27074358", "contact editor");
  expect(inputValue(field("Phone"))).toBe("+420 777 000 111");
  expect(
    Arr.some(
      Arr.fromIterable(container().querySelectorAll("input")),
      (input) => input.value === "Registry s.r.o.",
    ),
  ).toBe(true);
  expect(button("Save")).toBeNull();
  expect(button("Cancel")).toBeNull();
});

test("a remounted device reminder rechecks access, opens the editor and clears after discard", async () => {
  const { EditReminders } = await import("../shared/edit-reminders");
  const { CaptureApi } = await import("../expenses/expenses-probe");
  const clients: MountedApi = {};
  await renderScreen(<CaptureApi clients={clients} />);
  const api = clients.current;
  if (api === undefined) throw new Error("Missing mounted API");
  await api.session((session) => session.sync(workspace.id));
  conflict = true;
  const response = await api.store((store) =>
    store.write("contacts.update", {
      workspaceId: workspace.id,
      contactId: ContactId.make(createdId),
      expectedRevision: 1,
      payload: { phone: "+420 777 000 111" },
    }),
  );
  expect(response._tag).toBe("Ok");
  await api.session((session) => session.sync(workspace.id));
  await renderScreen(<EditReminders workspace={workspace} />);
  await waitFor(() => button("Discard") !== null, "pending reminder");
  expect(container().textContent).not.toContain("777");
  const open = () =>
    act(async () => reactEventHandler(container().querySelector("button"), "onClick")());
  offline = true;
  await open();
  await waitFor(() => failedReads > 0, "offline reminder check");
  expect(pushed).toEqual([]);
  offline = false;
  await open();
  await waitFor(() => pushed.length === 1, "checked contact navigation");
  expect(pushed[0]).toContain(`/contacts/${createdId}`);
  expect(pushed[0]).not.toContain("777");
  await click("Discard");
  await waitFor(() => button("Discard") === null, "discarded reminder");
  expect(
    await api.store((store) => store.outbox({ _tag: "Workspace", workspaceId: workspace.id })),
  ).toMatchObject({ _tag: "Ok", value: [] });
});

test("contact conflict reload keeps the typed phone until a validated response", async () => {
  openId = createdId;
  const clients: MountedApi = {};
  const { CaptureApi } = await import("../expenses/expenses-probe");
  await renderScreen(
    <>
      <CaptureApi clients={clients} />
      <ContactDetailScreen />
    </>,
  );
  const reload = () =>
    container().querySelector('[data-testid="autosave-reload"]') ?? button("Reload");
  await waitFor(() => inputValue(icoInput()) === "27074358", "contact ready");
  const api = clients.current;
  if (api === undefined) throw new Error("Missing mounted API");
  await api.session((session) => session.sync(workspace.id));
  await api.store((store) =>
    store.get({
      collection: "contacts",
      id: createdId,
      workspaceId: workspace.id,
      policy: "serverOnly",
    }),
  );
  await type(field("Phone"), "+420 777 000 111");
  conflict = true;
  offline = true;
  await act(async () => {
    await Bun.sleep(1100);
  });
  await waitFor(() => reload() !== null, "contact conflict");
  const before = failedReads;
  await act(async () => reactEventHandler(reload(), "onClick")());
  await waitFor(() => failedReads > before, "failed server reload");
  expect(inputValue(field("Phone"))).toBe("+420 777 000 111");
  expect(reload()).not.toBeNull();
  offline = false;
  await act(async () => reactEventHandler(reload(), "onClick")());
  await waitFor(() => inputValue(field("Phone")) === "+420 777 000 222", "validated contact");
  expect(reload()).toBeNull();
});

test("an immediate signed-in contact conflict keeps typing when review is deferred", async () => {
  openId = createdId;
  await renderScreen(<ContactDetailScreen key="review-now" />);
  await waitFor(() => inputValue(icoInput()) === "27074358", "contact ready");
  conflict = true;
  await type(field("Phone"), "+420 777 000 111");
  await act(async () => {
    await Bun.sleep(1100);
  });
  await waitFor(() => button("Review later") !== null, "inline contact review");
  expect(container().textContent).toContain("+420 777 000 222");
  expect(inputValue(field("Phone"))).toBe("+420 777 000 111");
  await type(field("Note"), "Still typing");
  await click("Review later");
  expect(button("Review later")).toBeNull();
  expect(inputValue(field("Note"))).toBe("Still typing");
  expect(inputValue(field("Phone"))).toBe("+420 777 000 111");
});
