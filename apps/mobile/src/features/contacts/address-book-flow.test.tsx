import { afterAll, beforeAll, expect, test } from "bun:test";
import { WorkspaceId, WorkspaceSlug, type WorkspaceSummary } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import { act, type ReactNode } from "react";
import { ApiProvider } from "../../runtime/api-provider-view";
import { makeAuthFetch } from "../../session/auth-http";
import { SessionContext } from "../../session/session-context";
import { clientRoot, waitForRender } from "../../testing/client-root";
import { expoRouterStandIn, installExpoRouterStandIn } from "../../testing/expo-router-stand-in";
import { TestProviders } from "../../testing/providers";
import { installUiShim, restoreRealUi } from "../../testing/ui-stand-in";
import { WorkspaceProvider } from "../../workspace/workspace-provider";
import { reactEventHandler } from "../documents/react-event.test-utils";

const contactId = "01937c7a-0000-7000-8000-000000000002";
const bookId = "01937c7a-0000-7000-8000-000000000003";
const contactPath = `/contacts/${contactId}`;
let detailOpen = false;
const pushed: string[] = [];
const mockRouter = () => ({
  ...expoRouterStandIn({
    useLocalSearchParams: (): Record<string, string> => (detailOpen ? { id: contactId } : {}),
  }),
  router: { ...expoRouterStandIn().router, push: (href: string) => pushed.push(href) },
});
installExpoRouterStandIn(mockRouter);
const { ContactsListScreen } = await import("./contacts-list-screen");
const { ContactDetailScreen } = await import("./contact-detail-screen");
const root = clientRoot();
const workspace: WorkspaceSummary = {
  id: WorkspaceId.make("01937c7a-0000-7000-8000-000000000001"),
  slug: WorkspaceSlug.make("acme"),
  name: "Acme",
  role: "accountant",
  memberCount: 1,
  taxRegime: "vat_payer",
  closed: false,
};

const browseCursors: Array<string | null> = [];
const adoptions: unknown[] = [];
let refreshes = 0;
let failBrowse = false;
let missingCard = false;
const contact = {
  id: contactId,
  roles: ["customer"],
  name: "First card",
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
  remote: {
    bookId,
    uid: "first",
    uidSynthetic: false,
    particularsAt: null,
    missingAt: null,
  },
};
let server: ReturnType<typeof Bun.serve>;

beforeAll(() => {
  installUiShim();
  installExpoRouterStandIn(mockRouter);
  server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (Str.endsWith("/contacts")(url.pathname)) {
        return Response.json({ items: adoptions.length === 0 ? [] : [contact], nextCursor: null });
      }
      if (Str.endsWith("/contacts-backend")(url.pathname))
        return Response.json({ backend: "byo", addressBookId: bookId });
      if (Str.endsWith(`/address-books/${bookId}/cards/adopt`)(url.pathname)) {
        if (missingCard) {
          return Response.json(
            { _tag: "NotFound", entity: "Contact", id: "first" },
            { status: 404 },
          );
        }
        adoptions.push({
          method: req.method,
          key: req.headers.get("idempotency-key"),
          payload: await req.json(),
        });
        return Response.json(contact);
      }
      if (Str.endsWith(`${contactPath}/refresh`)(url.pathname)) {
        refreshes++;
        return Response.json({ outcome: "updated", contact: { ...contact, name: "Updated card" } });
      }
      if (Str.endsWith(contactPath)(url.pathname)) {
        return Response.json(refreshes === 0 ? contact : { ...contact, name: "Updated card" });
      }
      if (!Str.endsWith(`/address-books/${bookId}/cards`)(url.pathname))
        return new Response(null, { status: 404 });
      const cursor = url.searchParams.get("cursor");
      browseCursors.push(cursor);
      if (failBrowse) {
        failBrowse = false;
        return Response.json({ _tag: "Unavailable", dependency: "address_book" }, { status: 503 });
      }
      return Response.json({
        items: [
          {
            bookId,
            uid: cursor ?? "first",
            uidSynthetic: false,
            href: "https://example.test/card.vcf",
            etag: null,
            fn: cursor === null ? "First card" : "Second card",
            org: null,
            emails: [],
            ico: null,
            contactId: null,
          },
        ],
        nextCursor: cursor === null ? "opaque-cursor" : null,
      });
    },
  });
});

afterAll(() => {
  detailOpen = false;
  server.stop(true);
  restoreRealUi();
});

const button = (label: string) =>
  Option.getOrNull(
    Arr.findFirst(
      root.container().querySelectorAll("button"),
      (node) => node.textContent === label,
    ),
  );
const click = (label: string) => act(async () => reactEventHandler(button(label), "onClick")());
const waitFor = (check: () => boolean, label: string) =>
  waitForRender({ check, attempts: 200, label });

function renderScreen(screen: ReactNode, selected: WorkspaceSummary) {
  const origin = server.url.origin;
  const session = {
    state: {
      status: "signed-in",
      user: {
        id: "address-book-fixture",
        name: "Test",
        email: "test@example.test",
        emailVerified: true,
      },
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
          <WorkspaceProvider workspace={selected} workspaces={[selected]} reload={() => undefined}>
            {screen}
          </WorkspaceProvider>
        </ApiProvider>
      </SessionContext.Provider>
    </TestProviders>,
  );
}

test("contacts opens the configured source, retries provider errors and appends the next page for an accountant", async () => {
  failBrowse = true;
  await renderScreen(<ContactsListScreen />, workspace);
  await click("Browse address books");
  await waitFor(() => button("Workspace address book") !== null, "book selector");
  await click("Workspace address book");
  await waitFor(() => button("Try again") !== null, "provider retry");
  await click("Try again");
  await waitFor(() => button("Load more") !== null, "first-page cursor");
  await click("Load more");
  await waitFor(() => Str.includes("Second card")(root.container().textContent), "second page");
  expect(root.container().textContent).toContain("First card");
  expect(button("Adopt contact")).toBeNull();
  expect(browseCursors).toEqual([null, null, "opaque-cursor"]);
});

test("a workspace writer adopts the selected book's UID and can refresh the linked contact", async () => {
  const writer = { ...workspace, role: "member" } as const;
  await renderScreen(<ContactsListScreen key="writer" />, writer);
  await click("Browse address books");
  await waitFor(() => button("Workspace address book") !== null, "book selector");
  await click("Workspace address book");
  await waitFor(() => button("Adopt contact") !== null, "adopt control");
  await click("Adopt contact");
  await waitFor(() => button("First card") !== null, "adopted contact link");
  expect(adoptions).toEqual([
    { method: "POST", key: expect.any(String), payload: { uid: "first" } },
  ]);

  await click("First card");
  expect(pushed).toEqual([`/w/acme/contacts/${contactId}`]);
  await click("Hide address books");
  await waitFor(
    () => root.container().querySelector(`[data-testid="contact-row-${contactId}"]`) !== null,
    "adopted contact in the active query",
  );

  detailOpen = true;
  await renderScreen(<ContactDetailScreen />, writer);
  await waitFor(() => button("Refresh from address book") !== null, "refresh control");
  await click("Refresh from address book");
  await waitFor(
    () => Str.includes("Updated card")(root.container().textContent),
    "refreshed contact",
  );
  expect(root.container().textContent).toContain("Contact updated from its address book.");
  expect(refreshes).toBe(1);
});

test("does not offer retry when a card disappeared before adoption", async () => {
  missingCard = true;
  const writer = { ...workspace, role: "member" } as const;
  await renderScreen(<ContactsListScreen key="missing-card" />, writer);
  await click("Browse address books");
  await waitFor(() => button("Workspace address book") !== null, "book selector");
  await click("Workspace address book");
  await waitFor(() => button("Adopt contact") !== null, "adopt control");
  await click("Adopt contact");
  await waitFor(
    () => root.container().querySelector('[role="alert"]') !== null,
    "missing card error",
  );
  expect(button("Try again")).toBeNull();
});
