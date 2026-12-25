import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import {
  AddressBookId,
  type Role,
  WorkspaceId,
  WorkspaceSlug,
  type WorkspaceSummary,
} from "@kvitbit/domain/contract";
import { PRESET_IDS } from "@kvitbit/ui-port/theme";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { act, type ReactElement } from "react";
import { I18nProvider } from "../../i18n/i18n-provider";
import {
  fakeTransfer,
  useFakeTransfer as installFakeTransfer,
} from "../../platform/transfer/testing";
import { ApiProvider } from "../../runtime/api-provider-view";
import { makeAuthFetch } from "../../session/auth-http";
import { SessionContext } from "../../session/session-context";
import { SessionProvider } from "../../session/session-provider";
import { backButtonsAt } from "../../testing/back-buttons";
import { clientRoot, waitForRender } from "../../testing/client-root";
import { allText, findAll, hostTree } from "../../testing/element-tree";
import { eventually } from "../../testing/eventually";
import { expoRouterStandIn, installExpoRouterStandIn } from "../../testing/expo-router-stand-in";
import { lookupResponse } from "../../testing/lookups";
import { SignedInTestSession, TestProviders } from "../../testing/providers";
import { recordedOverlay } from "../../testing/recorded-overlay";
import { installUiShim, restoreRealUi } from "../../testing/ui-stand-in";
import { ThemeProvider } from "../../theme/theme-provider";
import { DEFAULT_PREFERENCE, type ThemePreference } from "../../theme/theme-state";
import { OverlayContextProvider } from "../../ui/overlay";
import { WorkspaceProvider } from "../../workspace/workspace-provider";
import { reactEventHandler } from "../documents/react-event.test-utils";

const push = mock((_url: string) => undefined);
const systemBack = { blocked: () => undefined };
let onBlockedBack: () => void = systemBack.blocked;

installExpoRouterStandIn(() => ({
  ...expoRouterStandIn(),
  usePreventRemove: (prevent: boolean, blocked: () => void) => {
    onBlockedBack = prevent ? blocked : systemBack.blocked;
  },
  router: {
    back: () => undefined,
    canGoBack: () => false,
    push,
    replace: () => undefined,
  },
}));

// Branding imports the native Transfer module, which Bun can't load.
installFakeTransfer(fakeTransfer());

const { AddressBookForm } = await import("./address-book-form");
const { ApiKeysSection } = await import("./api-keys-section");
const { BrandingSection } = await import("./branding-section");
const { DeleteAccountSection } = await import("../account/account-danger");
const { ImportWizard } = await import("../imports/import-wizard");
const { DangerZoneSection } = await import("./danger-zone-section");
const { IssuingEntitySection } = await import("./issuing-entity-section");
const { SettingsScreen } = await import("./settings-screen");

const BACK_BEFORE_BOOK_FIELDS = /Back to address books[\s\S]*HTTPS URL/;
const TRAILING_SLASH = /\/$/;
const decodePreferences = Schema.decodeUnknownOption(
  Schema.Struct({
    locale: Schema.String.pipe(Schema.NullOr, Schema.optional),
    theme: Schema.optional(Schema.JsonObject),
  }),
);
const WORKSPACE_ID = WorkspaceId.make("0193a1a2-b3c4-7d5e-8f90-1234567890ab");

const testBook = {
  id: AddressBookId.make("0193a1a2-b3c4-7d5e-8f90-1234567890ac"),
  name: "Team address book",
  kind: "vcf_url",
  url: "https://example.test/team.vcf",
  hasCredentials: true,
  health: "healthy",
  unstableSince: null,
  lastProbeAt: null,
  revision: 1,
} as const;

const makeWorkspace = (overrides: Partial<WorkspaceSummary> = {}): WorkspaceSummary => ({
  id: WORKSPACE_ID,
  slug: WorkspaceSlug.make("acme"),
  name: "Acme s.r.o.",
  role: "owner",
  memberCount: 2,
  taxRegime: "vat_payer",
  closed: false,
  ...overrides,
});

describe("SettingsScreen & static guards", () => {
  const wrap =
    (role: Role, closed = false) =>
    (node: ReactElement) => (
      <TestProviders locale="en">
        <SessionProvider origin="http://localhost">
          <ApiProvider token={null} origin="http://localhost">
            <WorkspaceProvider
              workspace={makeWorkspace({ role, closed })}
              workspaces={[makeWorkspace({ role, closed })]}
              reload={() => undefined}
            >
              {node}
            </WorkspaceProvider>
          </ApiProvider>
        </SessionProvider>
      </TestProviders>
    );

  test("settings sections always offer Back on compact and wide windows to return to Settings index", () => {
    const screen = <SettingsScreen sectionParam="issuing-entity" />;
    expect(backButtonsAt(390, screen, wrap("owner"))).toBe(1);
    expect(backButtonsAt(600, screen, wrap("owner"))).toBe(1);
    expect(backButtonsAt(1280, screen, wrap("owner"))).toBe(1);
  });

  test("opens the workspace tax profile outside the PWA", () => {
    const tree = hostTree(<SettingsScreen sectionParam="taxProfile" />, wrap("owner"));
    expect(allText(tree)).toContain("Open in web app");
    const buttons = findAll<{ onPress?: () => void }>(tree, "Pressable");
    Arr.last(buttons).pipe(Option.getOrThrow).props.onPress?.();
    expect(push).toHaveBeenCalledWith("http://localhost/w/acme/settings/tax-profile");
  });

  test("renders not-found empty state for unknown settings section", () => {
    const tree = hostTree(<SettingsScreen sectionParam="does-not-exist" />, wrap("owner"));
    expect(allText(tree)).toContain("Settings section not found");
  });

  test("opens import settings for owners and admins and restricts other roles", () => {
    const screen = (
      <SettingsScreen sectionParam="import-data" panels={{ importData: <ImportWizard /> }} />
    );
    expect(allText(hostTree(screen, wrap("owner")))).toContain("Choose your current app");
    expect(allText(hostTree(screen, wrap("admin")))).toContain("Fakturoid");
    expect(allText(hostTree(screen, wrap("member")))).not.toContain("Choose your current app");
    expect(allText(hostTree(screen, wrap("owner", true)))).not.toContain("Choose your current app");
  });

  test("the book type picker announces the selected radio", () => {
    const tree = hostTree(
      <AddressBookForm
        book={testBook}
        busy={null}
        removable
        onSave={() => undefined}
        onRemove={() => undefined}
        onDirty={() => undefined}
      />,
      wrap("owner"),
    );
    const options = Arr.filter(
      findAll<{
        readonly accessibilityRole?: string;
        readonly "aria-checked": boolean;
        readonly accessibilityState: { readonly selected: boolean };
      }>(tree, "Pressable"),
      (node) => node.props.accessibilityRole === "radio",
    );
    expect(
      Arr.map(options, (node) => [
        allText(node),
        node.props.accessibilityState.selected,
        node.props["aria-checked"],
      ]),
    ).toEqual([
      ["CardDAV", false, false],
      ["VCF", true, true],
    ]);
  });

  test("ApiKeysSection renders read-only banner for member role", () => {
    const tree = hostTree(<ApiKeysSection />, wrap("member"));
    expect(allText(tree)).toContain("Only owners and admins can change these settings.");
  });

  test("DangerZoneSection restricts workspace actions for non-owners while keeping Delete account", () => {
    const adminTree = hostTree(
      <DangerZoneSection
        deleteAccount={(returnTo) => <DeleteAccountSection returnTo={returnTo} />}
      />,
      wrap("admin"),
    );
    expect(allText(adminTree)).toContain("Only the workspace owner can manage these actions.");
    expect(allText(adminTree)).toContain("Delete account");

    const ownerTree = hostTree(
      <DangerZoneSection
        deleteAccount={(returnTo) => <DeleteAccountSection returnTo={returnTo} />}
      />,
      wrap("owner"),
    );
    expect(allText(ownerTree)).toContain("Delete account");
  });
});

describe("Settings sections wired to KvitbitApi", () => {
  const root = clientRoot();
  let server: ReturnType<typeof Bun.serve>;
  let origin: string;
  let aresTerminatedOn: string | null = null;
  let lastIfMatch: string | null = null;
  let prefsRequested = false;
  let backendBookId: string | null = null;
  const backendSwitches: unknown[] = [];
  let bookDetail: Promise<Response> | null = null;
  let bookDetailPutCount = 0;
  let bookMutations: ((req: Request, path: string) => Promise<Response>) | null = null;

  beforeAll(() => {
    installUiShim();
    server = Bun.serve({
      port: 0,
      fetch: async (req) => {
        const url = new URL(req.url);
        const path = Str.replace(TRAILING_SLASH, "")(url.pathname);
        if (bookMutations !== null && Str.includes("/address-books")(path)) {
          return bookMutations(req, path);
        }
        if (path === `/api/v1/workspaces/${WORKSPACE_ID}/close`) {
          return Response.json(
            {
              _tag: "Unauthorized",
              code: "Unauthorized",
              message: "Re-authentication required",
              reason: "reauthentication_required",
            },
            { status: 401 },
          );
        }
        if (path === "/api/auth/delete-user") {
          return Response.json(
            { code: "SESSION_EXPIRED", message: "Session expired" },
            { status: 400 },
          );
        }
        if (path === `/api/v1/workspaces/${WORKSPACE_ID}/contacts-backend`) {
          if (req.method === "PUT") {
            const body = await req.json();
            backendSwitches.push(body);
            backendBookId = body?.backend === "byo" ? String(body.addressBookId) : null;
            return Response.json(body);
          }
          return Response.json(
            backendBookId === null
              ? { backend: "builtin" }
              : { backend: "byo", addressBookId: backendBookId },
          );
        }
        if (path === `/api/v1/workspaces/${WORKSPACE_ID}/address-books`) {
          return Response.json(bookDetail === null ? [] : [testBook]);
        }
        if (
          path === `/api/v1/workspaces/${WORKSPACE_ID}/address-books/${testBook.id}` &&
          bookDetail !== null
        ) {
          if (req.method === "GET") return bookDetail;
          if (req.method === "PUT") bookDetailPutCount += 1;
          return Response.json({ ...testBook, revision: testBook.revision + 1 });
        }
        if (path === "/api/v1/me/preferences" && req.method === "GET") {
          prefsRequested = true;
          return Response.json({
            locale: "en",
            theme: {
              source: null,
              mode: "system",
              style: "elegant",
              contrast: "standard",
              dynamicColor: true,
            },
            resolvedTheme: null,
            revision: 1,
          });
        }
        if (path === "/api/v1/me/preferences" && req.method === "PATCH") {
          const body = Option.getOrUndefined(decodePreferences(await req.json()));
          return Response.json({
            locale: body?.locale ?? "en",
            theme: body?.theme ?? {
              source: null,
              mode: "system",
              style: "elegant",
              contrast: "standard",
              dynamicColor: true,
            },
            resolvedTheme: null,
            revision: 2,
          });
        }
        if (path === `/api/v1/workspaces/${WORKSPACE_ID}/lookups` && req.method === "GET") {
          return lookupResponse({
            workspace: {
              id: WORKSPACE_ID,
              slug: "acme",
              name: "Acme s.r.o.",
              closed: false,
              revision: 3,
              issuingEntity: {
                name: "Acme s.r.o.",
                ico: "27082440",
                dic: "CZ27082440",
                address: { street: "Old 1", city: "Praha", postalCode: "11000", country: "CZ" },
                legalForm: "s.r.o.",
                registerEntry: "C 12345",
                email: "info@acme.cz",
                phone: null,
                web: null,
              },
              taxRegime: "vat_payer",
              taxRegimeHistory: [{ regime: "vat_payer", effectiveFrom: "2026-01-01" }],
              defaults: {
                currency: "CZK",
                language: "cs",
                dueDays: 14,
                paymentMethod: "bank_transfer",
                defaultNote: null,
                paymentRounding: "none",
                paymentTaxDocumentAutoSend: true,
                preferredSeriesByKind: {},
              },
              reminderPolicy: { enabled: true, proformas: false, offsetsDays: [3, 10, 30] },
              bankAccounts: [],
              branding: {
                pdfTemplate: "classic",
                accentColor: "#1F5FAF",
                footerText: null,
                theme: null,
                logo: null,
                stamp: null,
              },
            },
            branding: {
              pdfTemplate: "classic",
              accentColor: "#1F5FAF",
              footerText: "Thank you",
              theme: null,
              resolvedTheme: null,
              logo: null,
              stamp: null,
              revision: 2,
            },
          });
        }
        if (path === "/api/v1/registry/companies/27082440" && req.method === "GET") {
          return Response.json({
            ico: "27082440",
            name: "Acme Updated s.r.o.",
            address: { street: "New 99", city: "Praha", postalCode: "11000", country: "CZ" },
            dic: "CZ27082440",
            legalForm: "112",
            registerEntry: "C 12345",
            terminatedOn: aresTerminatedOn,
          });
        }
        if (
          path === `/api/v1/workspaces/${WORKSPACE_ID}/issuing-entity` &&
          req.method === "PATCH"
        ) {
          lastIfMatch = req.headers.get("if-match");
          const body = Option.getOrNull(
            Schema.decodeUnknownOption(Schema.JsonObject)(await req.json()),
          );
          return Response.json({
            id: WORKSPACE_ID,
            slug: "acme",
            name: "Acme Updated s.r.o.",
            closed: false,
            revision: 4,
            issuingEntity: body,
            taxRegime: "vat_payer",
            taxRegimeHistory: [{ regime: "vat_payer", effectiveFrom: "2026-01-01" }],
            defaults: {
              currency: "CZK",
              language: "cs",
              dueDays: 14,
              paymentMethod: "bank_transfer",
              defaultNote: null,
              paymentRounding: "none",
              paymentTaxDocumentAutoSend: true,
              preferredSeriesByKind: {},
            },
            reminderPolicy: { enabled: true, proformas: false, offsetsDays: [3, 10, 30] },
            bankAccounts: [],
            branding: {
              pdfTemplate: "classic",
              accentColor: "#1F5FAF",
              footerText: null,
              theme: null,
              logo: null,
              stamp: null,
            },
          });
        }
        return new Response("Not Found", { status: 404 });
      },
    });
    origin = `http://127.0.0.1:${server.port}`;
  });

  afterAll(() => {
    server.stop(true);
    restoreRealUi();
  });

  test("Address books shows the contacts backend and settings", async () => {
    await root.render(
      <TestProviders locale="en">
        <SessionProvider origin={origin}>
          <ApiProvider token={null} origin={origin}>
            <WorkspaceProvider
              workspace={makeWorkspace()}
              workspaces={[makeWorkspace()]}
              reload={() => undefined}
            >
              <SettingsScreen sectionParam="address-books" />
            </WorkspaceProvider>
          </ApiProvider>
        </SessionProvider>
      </TestProviders>,
    );

    // The backend label and the book list come from separate requests that settle in either order.
    const text = () => root.container().textContent ?? "";
    await Effect.runPromise(
      eventually(
        () =>
          Str.includes("No address books yet")(text()) &&
          Str.includes("Contact source: built-in address book")(text()),
        text,
      ),
    );
    const content = text();
    expect(content).toContain("Contact source: built-in address book");
    expect(content).toContain("Connect address book");
  });

  test("the owner switches the contact source to a book and back", async () => {
    bookDetail = Promise.resolve(Response.json(testBook));
    const text = () => root.container().textContent ?? "";
    const button = (label: string) =>
      Option.getOrNull(
        Arr.findFirst(root.container().querySelectorAll("button"), (node) =>
          Str.startsWith(label)(node.textContent),
        ),
      );
    const press = async (label: string) => {
      await waitForRender({ check: () => button(label)?.disabled === false, attempts: 200, label });
      await act(() => button(label)?.click());
    };
    const waitFor = (label: string) =>
      waitForRender({ check: () => Str.includes(label)(text()), attempts: 200, label });
    try {
      await root.render(
        <TestProviders locale="en" key="backend-switch">
          <SignedInTestSession origin={origin} token={null}>
            <ApiProvider token={null} origin={origin}>
              <WorkspaceProvider
                workspace={makeWorkspace()}
                workspaces={[makeWorkspace()]}
                reload={() => undefined}
              >
                <SettingsScreen sectionParam="address-books" />
              </WorkspaceProvider>
            </ApiProvider>
          </SignedInTestSession>
        </TestProviders>,
      );
      await press(testBook.name);
      await press("Use as contact source");
      await waitFor(`Contact source: connected address book (${testBook.id})`);
      await press("Back to address books");
      await press("Use the built-in address book");
      await waitFor("Contact source: built-in address book");
      expect(backendSwitches).toEqual([
        { backend: "byo", addressBookId: testBook.id },
        { backend: "builtin" },
      ]);
    } finally {
      bookDetail = null;
      backendBookId = null;
    }
  });

  test.each(["01950000-0000-7000-8000-000000000011", "01950000-0000-7000-8000-000000000012"])(
    "members can identify contact source %s",
    async (id) => {
      const workspace = makeWorkspace({ role: "member" });
      try {
        backendBookId = id;
        await root.render(
          <TestProviders locale="en" key={id}>
            <SessionProvider origin={origin}>
              <ApiProvider token={null} origin={origin}>
                <WorkspaceProvider
                  workspace={workspace}
                  workspaces={[workspace]}
                  reload={() => undefined}
                >
                  <SettingsScreen sectionParam="address-books" />
                </WorkspaceProvider>
              </ApiProvider>
            </SessionProvider>
          </TestProviders>,
        );
        await Effect.runPromise(
          eventually(
            () =>
              Str.includes(`Contact source: connected address book (${id})`)(
                root.container().textContent ?? "",
              ),
            () => root.container().textContent ?? "",
          ),
        );
        expect(root.container().textContent).not.toContain("Connect address book");
      } finally {
        backendBookId = null;
      }
    },
  );

  test("book details keep Back above the loading and edit views", async () => {
    const detail = Promise.withResolvers<Response>();
    bookDetail = detail.promise;
    backendBookId = testBook.id;
    const workspace = makeWorkspace();
    const text = () => root.container().textContent ?? "";
    const confirmTitles: string[] = [];
    const overlay = {
      ...recordedOverlay(),
      confirm: (request: Parameters<ReturnType<typeof recordedOverlay>["confirm"]>[0]) => {
        confirmTitles.push(request.title);
        return Promise.resolve(false);
      },
    };
    try {
      await root.render(
        <TestProviders locale="en" overlay={overlay}>
          <SignedInTestSession origin={origin} token={null}>
            <ApiProvider token={null} origin={origin}>
              <WorkspaceProvider
                workspace={workspace}
                workspaces={[workspace]}
                reload={() => undefined}
              >
                <SettingsScreen sectionParam="address-books" />
              </WorkspaceProvider>
            </ApiProvider>
          </SignedInTestSession>
        </TestProviders>,
      );
      await Effect.runPromise(
        eventually(() => Str.includes(`${testBook.name} (contact source)`)(text()), text),
      );
      const row = Arr.findFirst(root.container().querySelectorAll("button"), (button) =>
        Str.includes(testBook.name)(button.textContent ?? ""),
      );
      expect(Option.isSome(row)).toBe(true);
      await act(() => {
        Option.map(row, (button) => button.click());
      });
      expect(text()).toContain("Back to address books");
      expect(text()).not.toContain("HTTPS URL");
      const loadingCard = root.container().querySelector("section");
      expect(loadingCard?.querySelectorAll('[aria-hidden="true"]')).toHaveLength(7);
      detail.resolve(Response.json(testBook));
      await Effect.runPromise(eventually(() => Str.includes("HTTPS URL")(text()), text));
      expect(text()).toMatch(BACK_BEFORE_BOOK_FIELDS);
      expect(text()).toContain("Clear saved credentials");
      expect(text()).not.toContain("Save");
      expect(text()).not.toContain("Remove address book");
      expect(root.container().querySelector('[aria-checked="true"]')?.textContent).toBe("VCF");
      const name = root.container().querySelector<HTMLInputElement>("input");
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      await act(() => {
        if (name === null || setValue === undefined)
          throw new Error("Missing address book name field");
        setValue.call(name, "Locally edited name");
        name.dispatchEvent(new Event("input", { bubbles: true }));
      });
      const putCountBefore = bookDetailPutCount;
      await act(() => onBlockedBack());
      await Effect.runPromise(
        eventually(
          () => !Str.includes("HTTPS URL")(text()) && bookDetailPutCount > putCountBefore,
          text,
        ),
      );
      expect(confirmTitles).toEqual([]);
    } finally {
      detail.resolve(Response.json(testBook));
      bookDetail = null;
      backendBookId = null;
    }
  });

  test("Connected apps creates, updates and removes a book through the API", async () => {
    const selected = makeWorkspace();
    let book: { name: string; revision: number } | null = null;
    const mutations: unknown[] = [];
    let rejectRemoval = true;
    const overlay = { ...recordedOverlay(), confirm: () => Promise.resolve(true) };
    bookMutations = async (request, path) => {
      const { method, headers } = request;
      if (method === "GET") {
        const view = book === null ? null : { ...testBook, ...book };
        if (Str.endsWith("/address-books")(path)) {
          return Response.json(view === null ? [] : [view]);
        }
        return Response.json(view);
      }
      const payload: unknown = method === "DELETE" ? null : await request.json();
      mutations.push({
        method,
        payload,
        revision: headers.get("if-match"),
        key: headers.get("idempotency-key"),
      });
      if (method === "DELETE") {
        if (rejectRemoval) {
          rejectRemoval = false;
          return Response.json(
            { _tag: "Unavailable", dependency: "address_book" },
            { status: 503 },
          );
        }
        book = null;
        return new Response(null, { status: 204 });
      }
      book =
        method === "POST"
          ? { name: "Team address book", revision: 1 }
          : { name: "Renamed address book", revision: 2 };
      return Response.json({ ...testBook, ...book }, { status: method === "POST" ? 201 : 200 });
    };
    const session = {
      state: {
        status: "signed-in",
        user: {
          id: "book-settings-fixture",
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

    const button = (label: string) =>
      Option.getOrNull(
        Arr.findFirst(root.container().querySelectorAll("button"), (node) =>
          Str.startsWith(label)(node.textContent),
        ),
      );
    const press = async (label: string) => {
      await waitForRender({ check: () => button(label)?.disabled === false, attempts: 200, label });
      await act(() => button(label)?.click());
    };
    const fill = (index: number, value: string) =>
      act(() => {
        const input = root.container().querySelectorAll("input")[index];
        const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
        if (input === undefined || set === undefined) throw new Error("Missing address book input");
        set.call(input, value);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    try {
      await root.render(
        <TestProviders locale="en" key="book-mutations" overlay={overlay}>
          <SessionContext.Provider value={session}>
            <ApiProvider token="fixture" origin={origin}>
              <WorkspaceProvider
                workspace={selected}
                workspaces={[selected]}
                reload={() => undefined}
              >
                <SettingsScreen sectionParam="address-books" />
              </WorkspaceProvider>
            </ApiProvider>
          </SessionContext.Provider>
        </TestProviders>,
      );
      await press("Connect address book");
      await fill(0, "Team address book");
      await fill(1, testBook.url);
      await press("Add");
      await press("Team address book");
      await waitForRender({
        check: () => Str.includes("HTTPS URL")(root.container().textContent),
        attempts: 200,
        label: "book editor",
      });
      await fill(0, "Renamed address book");
      await press("Back to address books");
      await waitForRender({
        check: () => mutations.length >= 2,
        attempts: 500,
        label: "autosaved rename",
      });
      await press("Renamed address book");
      await press("Remove address book");
      await waitForRender({
        check: () => root.container().querySelector('[role="alert"]') !== null,
        attempts: 200,
        label: "removal error",
      });
      await press("Remove address book");
      await waitForRender({
        check: () => Str.includes("No address books yet")(root.container().textContent),
        attempts: 200,
        label: "empty settings",
      });
      expect(mutations).toEqual([
        {
          method: "POST",
          key: expect.any(String),
          payload: { name: testBook.name, kind: "carddav", url: testBook.url },
          revision: null,
        },
        {
          method: "PUT",
          key: null,
          payload: { name: "Renamed address book", kind: testBook.kind, url: testBook.url },
          revision: '"1"',
        },
        { method: "DELETE", key: null, payload: null, revision: '"2"' },
        { method: "DELETE", key: null, payload: null, revision: '"2"' },
      ]);
    } finally {
      bookMutations = null;
    }
  });

  test("BrandingSection renders all 6 theme presets and appearance + language controls", async () => {
    let latestPref: ThemePreference = DEFAULT_PREFERENCE;
    let latestLocale = "en";
    prefsRequested = false;
    const overlay = recordedOverlay();

    await root.render(
      <I18nProvider
        initialLocale="en"
        onLocaleChange={(l) => {
          latestLocale = l;
        }}
      >
        <ThemeProvider
          initialPreference={DEFAULT_PREFERENCE}
          onPreferenceChange={(p) => {
            latestPref = p;
          }}
        >
          <OverlayContextProvider value={overlay}>
            <SignedInTestSession origin={origin} token={null}>
              <ApiProvider token={null} origin={origin}>
                <WorkspaceProvider
                  workspace={makeWorkspace()}
                  workspaces={[makeWorkspace()]}
                  reload={() => undefined}
                >
                  <BrandingSection />
                </WorkspaceProvider>
              </ApiProvider>
            </SignedInTestSession>
          </OverlayContextProvider>
        </ThemeProvider>
      </I18nProvider>,
    );

    await Effect.runPromise(
      eventually(
        () => {
          const content = root.container().textContent ?? "";
          return prefsRequested && Str.includes("Graphite Atelier")(content);
        },
        () =>
          `prefsRequested=${prefsRequested} text=${Str.slice(0, 200)(root.container().textContent ?? "")}`,
      ),
    );
    expect(prefsRequested).toBe(true);
    {
      const content = root.container().textContent ?? "";
      expect(content).toContain("Graphite Atelier");
      expect(content).toContain("Banknote Emerald");
      expect(content).toContain("Ocean");
      expect(content).toContain("Plum");
      expect(content).toContain("Prague Ledger");
      expect(content).toContain("Pure Graphite");
    }
    // Let both initial useRemote responses finish decoding before unmounting ApiProvider.
    await Effect.runPromise(Effect.sleep("50 millis"));

    expect(PRESET_IDS).toHaveLength(6);
    const content = root.container().textContent ?? "";
    expect(content).toContain("Elegant");
    expect(content).toContain("Cozy");
    expect(content).toContain("System");
    expect(content).toContain("Light");
    expect(content).toContain("Dark");
    expect(content).toContain("Standard");
    expect(content).toContain("Medium");
    expect(content).toContain("High");
    expect(content).toContain("Use wallpaper colours");
    expect(content).toContain("Čeština");
    expect(content).toContain("English");
    expect(latestPref.style).toBe("elegant");
    expect(latestLocale).toBe("en");
  });

  test("IssuingEntitySection loads workspace from KvitbitApi and displays ARES refresh and save controls", async () => {
    const overlay = recordedOverlay();
    lastIfMatch = null;

    await root.render(
      <TestProviders locale="en" overlay={overlay}>
        <SignedInTestSession origin={origin} token={null}>
          <ApiProvider token={null} origin={origin}>
            <WorkspaceProvider
              workspace={makeWorkspace()}
              workspaces={[makeWorkspace()]}
              reload={() => undefined}
            >
              <IssuingEntitySection />
            </WorkspaceProvider>
          </ApiProvider>
        </SignedInTestSession>
      </TestProviders>,
    );

    await Effect.runPromise(
      eventually(() => Str.includes("Refresh from ARES")(root.container().textContent ?? "")),
    );
    {
      const content = root.container().textContent ?? "";
      expect(content).toContain("Refresh from ARES");
      expect(content).not.toContain("Save changes");
    }
    await act(() => {
      root.container().querySelector<HTMLElement>('[data-testid="ares-refresh-button"]')?.click();
    });
    await Effect.runPromise(
      eventually(() =>
        Str.includes("s.r.o. → Limited liability company (s.r.o.)")(
          root.container().textContent ?? "",
        ),
      ),
    );
    expect(root.container().textContent).toContain("Legal form");

    expect(lastIfMatch).toBeNull();
  });

  test("IssuingEntitySection formats ARES termination date for the active locale", async () => {
    const overlay = recordedOverlay();
    aresTerminatedOn = "2020-05-31";
    try {
      await root.render(
        <TestProviders locale="en" overlay={overlay}>
          <SignedInTestSession origin={origin} token={null}>
            <ApiProvider token={null} origin={origin}>
              <WorkspaceProvider
                workspace={makeWorkspace()}
                workspaces={[makeWorkspace()]}
                reload={() => undefined}
              >
                <IssuingEntitySection />
              </WorkspaceProvider>
            </ApiProvider>
          </SignedInTestSession>
        </TestProviders>,
      );

      await Effect.runPromise(
        eventually(() => Str.includes("Refresh from ARES")(root.container().textContent ?? "")),
      );
      await act(() => {
        root.container().querySelector<HTMLElement>('[data-testid="ares-refresh-button"]')?.click();
      });
      await Effect.runPromise(
        eventually(() =>
          Str.includes("Entity was terminated in ARES on 31 May 2020.")(
            root.container().textContent ?? "",
          ),
        ),
      );
      expect(root.container().textContent).not.toContain("2020-05-31");
    } finally {
      aresTerminatedOn = null;
    }
  });

  test("DangerZoneSection shows a Sign in re-auth action for workspace close and standalone Delete account", async () => {
    const overlay = recordedOverlay();
    overlay.answer = true;
    push.mockClear();
    const sessionValue = {
      state: {
        status: "signed-in" as const,
        user: { id: "u-1", email: "filip@example.com", name: "Filip", emailVerified: true },
        token: "tok",
      },
      origin,
      auth: makeAuthFetch(origin, () => "tok"),
      signedIn: () => Promise.resolve(true),
      refresh: () => Promise.resolve(),
      clear: () => Promise.resolve(),
    };
    await root.render(
      <TestProviders locale="en" overlay={overlay}>
        <SessionContext.Provider value={sessionValue}>
          <ApiProvider token="tok" origin={origin}>
            <WorkspaceProvider
              workspace={makeWorkspace({ role: "owner" })}
              workspaces={[makeWorkspace({ role: "owner" })]}
              reload={() => undefined}
            >
              <DangerZoneSection
                deleteAccount={(returnTo) => <DeleteAccountSection returnTo={returnTo} />}
              />
            </WorkspaceProvider>
          </ApiProvider>
        </SessionContext.Provider>
      </TestProviders>,
    );

    const findSignIn = () =>
      Arr.findFirst(
        Array.from(root.container().querySelectorAll("button")),
        (btn) => btn.textContent === "Sign in",
      );

    // 1. Workspace close -> 401 reauthentication_required -> Sign in action
    await act(() => {
      const input = root.container().querySelector('[data-testid="danger-close-confirm"]');
      reactEventHandler(input, "onChange")({ target: { value: "Acme s.r.o." } });
    });
    await act(async () => {
      const submit = root.container().querySelector('[data-testid="danger-close-submit"]');
      reactEventHandler(submit, "onClick")();
      await Promise.resolve();
    });
    await waitForRender({
      check: () => Option.isSome(findSignIn()),
      attempts: 50,
    });
    const closeSignIn = Option.getOrThrow(findSignIn());
    await act(() => {
      reactEventHandler(closeSignIn, "onClick")();
    });
    expect(push).toHaveBeenCalledWith("/sign-in?returnTo=%2Fw%2Facme%2Fsettings%2Fdanger-zone");

    // 2. Standalone DeleteAccountSection -> 400 SESSION_EXPIRED -> Sign in action
    push.mockClear();
    await act(() => {
      const input = root.container().querySelector('[data-testid="delete-account-phrase"]');
      reactEventHandler(input, "onChange")({ target: { value: "filip@example.com" } });
    });
    await act(async () => {
      const submit = root.container().querySelector('[data-testid="delete-account-submit"]');
      reactEventHandler(submit, "onClick")();
      await Promise.resolve();
    });
    await waitForRender({
      check: () =>
        Arr.filter(
          Array.from(root.container().querySelectorAll("button")),
          (btn) => btn.textContent === "Sign in",
        ).length === 2,
      attempts: 50,
    });
    const signInButtons = Arr.filter(
      Array.from(root.container().querySelectorAll("button")),
      (btn) => btn.textContent === "Sign in",
    );
    const deleteSignIn = signInButtons[1];
    expect(deleteSignIn).toBeDefined();
    await act(() => {
      reactEventHandler(deleteSignIn ?? null, "onClick")();
    });
    expect(push).toHaveBeenCalledWith("/sign-in?returnTo=%2Fw%2Facme%2Fsettings%2Fdanger-zone");
  });
});
