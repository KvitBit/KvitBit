import {
  type APIResponse,
  type Browser,
  type BrowserContext,
  expect,
  type Locator,
  type Page,
  test,
} from "@playwright/test";
import { loadE2EEnvironment, syntheticEmail } from "../env";
import {
  type BootstrappedUser,
  type BootstrappedWorkspace,
  bootstrapContact,
  bootstrapIssuedDocument,
  bootstrapVerifiedUser,
  bootstrapWorkspace,
  loadSharedUser,
  openSignedInContext,
} from "../helpers/bootstrap";
import { decodeJson, MemberListSchema } from "../helpers/decode";
import { findEmailLink, MailpitClient } from "../helpers/mailpit";

const env = loadE2EEnvironment();
const lane = "roles-rbac";

type InvitedRole = "admin" | "member" | "accountant";

interface Actor {
  readonly user: BootstrappedUser;
  readonly page: Page;
}

interface Scene {
  readonly ws: BootstrappedWorkspace;
  readonly owner: Actor;
  readonly admin: Actor;
  readonly member: Actor;
  readonly accountant: Actor;
}

interface Ids {
  readonly admin: string;
  readonly member: string;
  readonly accountant: string;
}

interface Expectation {
  readonly label: string;
  readonly status: number;
  readonly send: () => Promise<APIResponse>;
}

const noAccessUrl = /\/error\/no-access$/;

const wsPath = (ws: BootstrappedWorkspace) => `/api/v1/workspaces/${ws.id}`;

const deniedContact = {
  name: `Denied ${env.runId} s.r.o.`,
  address: { country: "CZ", street: "Na Florenci 2116/15", city: "Praha 1", postalCode: "110 00" },
};

// Same shape as bootstrapIssuedDocument, so only the role gate can refuse it.
const deniedIssue = (contactId: string) => {
  const today = new Date().toISOString().slice(0, 10);
  return {
    input: {
      kind: "invoice",
      contact: contactId,
      currency: "CZK",
      language: "en",
      issuedOn: today,
      taxableSupplyOn: today,
      due: { on: today },
      paymentMethod: "bank_transfer",
      lines: [
        { description: "Denied", quantity: "1", unit: "ks", unitPrice: "100.00", vat: "standard" },
      ],
    },
  };
};

// Sends every request at once; one diff lists each rule whose status differs, with its body.
const expectStatuses = async (expectations: ReadonlyArray<Expectation>) => {
  const results = await Promise.all(
    expectations.map(async ({ label, status, send }) => {
      const res = await send();
      const actual = res.status();
      return { label, expected: status, actual, body: actual === status ? "" : await res.text() };
    }),
  );
  expect(results.filter((result) => result.actual !== result.expected)).toEqual([]);
};

const invite = async (
  by: BootstrappedUser,
  ws: BootstrappedWorkspace,
  email: string,
  role: InvitedRole,
) => {
  const res = await by.api.post(`${wsPath(ws)}/invitations`, { data: { email, role } });
  expect(res.ok(), `invite ${role} failed (${res.status()}): ${await res.text()}`).toBe(true);
};

const acceptInvitation = async (ws: BootstrappedWorkspace, user: BootstrappedUser) => {
  const mail = await new MailpitClient(env).waitForMessage({
    to: user.email,
    subjectIncludes: ws.name,
  });
  const token = new URL(findEmailLink(mail, (url) => url.includes("/invite/"))).pathname
    .split("/")
    .at(-1);
  const res = await user.api.post(`/api/v1/invitations/${token ?? ""}/accept`);
  expect(res.ok(), `accept failed (${res.status()}): ${await res.text()}`).toBe(true);
};

const workspaceEtag = async (user: BootstrappedUser, ws: BootstrappedWorkspace) => {
  const res = await user.api.get(wsPath(ws));
  expect(res.ok(), await res.text()).toBe(true);
  const etag = res.headers()["etag"] ?? "";
  expect(etag).toBeTruthy();
  return etag;
};

const listMembers = async (scene: Scene) => {
  const res = await scene.owner.user.api.get(`${wsPath(scene.ws)}/members`);
  expect(res.ok(), await res.text()).toBe(true);
  const members = await decodeJson(res, MemberListSchema);
  const idOf = (actor: Actor) => members.find((m) => m.email === actor.user.email)?.userId ?? "";
  const ids: Ids = {
    admin: idOf(scene.admin),
    member: idOf(scene.member),
    accountant: idOf(scene.accountant),
  };
  return { roles: Object.fromEntries(members.map((m) => [m.email, m.role])), ids };
};

const openDocument = (page: Page, ws: BootstrappedWorkspace, id: string) =>
  page.goto(`/w/${ws.slug}/documents/${id}`, { waitUntil: "domcontentloaded" });

const openSettings = (page: Page, ws: BootstrappedWorkspace, section: "team" | "danger-zone") =>
  page.goto(`/w/${ws.slug}/settings/${section}`, { waitUntil: "domcontentloaded" });

const roleButton = (page: Page, name: "Lock" | "Unlock") =>
  page.getByRole("button", { name, exact: true });

// The server-rendered button is visible before hydration attaches its handler.
const hydratedButton = (page: Page, name: "Lock" | "Unlock") =>
  page.locator("ui-button:defined").getByRole("button", { name, exact: true });

const openActor = async (browser: Browser, user: BootstrappedUser) => {
  const context = await openSignedInContext(browser, env, user);
  return { context, actor: { user, page: await context.newPage() } };
};

// Manager-only rules (R1): Members and Accountants get 403 on unlock, settings and team management.
const managerOnlyDenials = (
  actor: Actor,
  ws: BootstrappedWorkspace,
  docId: string,
  etag: string,
  peerId: string,
): ReadonlyArray<Expectation> => {
  const api = actor.user.api;
  const ifMatch = { "if-match": etag };
  return [
    {
      label: "unlock document",
      status: 403,
      send: () =>
        api.post(`${wsPath(ws)}/documents/${docId}/unlock`, { data: { reason: "RBAC probe" } }),
    },
    {
      label: "update settings",
      status: 403,
      send: () => api.patch(`${wsPath(ws)}/settings`, { headers: ifMatch, data: {} }),
    },
    {
      label: "update issuing entity",
      status: 403,
      send: () => api.patch(`${wsPath(ws)}/issuing-entity`, { headers: ifMatch, data: {} }),
    },
    {
      label: "invite",
      status: 403,
      send: () =>
        api.post(`${wsPath(ws)}/invitations`, {
          data: { email: syntheticEmail(env.runId, lane, "never"), role: "member" },
        }),
    },
    { label: "list invitations", status: 403, send: () => api.get(`${wsPath(ws)}/invitations`) },
    {
      label: "change a role",
      status: 403,
      send: () => api.put(`${wsPath(ws)}/members/${peerId}/role`, { data: { role: "member" } }),
    },
    {
      label: "remove a member",
      status: 403,
      send: () => api.delete(`${wsPath(ws)}/members/${peerId}`),
    },
  ];
};

// Owner-only rules (R1c, W4): schema-valid payloads on fresh sessions, so only the role gate answers.
const ownerOnlyDenials = (
  actor: Actor,
  ws: BootstrappedWorkspace,
  transferTo: string,
): ReadonlyArray<Expectation> => [
  {
    label: "close workspace",
    status: 403,
    send: () => actor.user.api.post(`${wsPath(ws)}/close`, { data: { confirmName: ws.name } }),
  },
  {
    label: "transfer ownership",
    status: 403,
    send: () =>
      actor.user.api.post(`${wsPath(ws)}/ownership-transfer`, { data: { to: transferTo } }),
  },
];

const expectNoAccessPage = async (page: Page, ws: BootstrappedWorkspace) => {
  await page.goto(`/w/${ws.slug}/documents`, { waitUntil: "domcontentloaded" });
  await expect(page).toHaveURL(noAccessUrl);
  const card = page.locator('[data-error-kind="no_access"]');
  await expect(card.getByRole("heading", { level: 1, name: "No access" })).toBeVisible();
  await expect(
    card.getByText("You are not a member of this workspace, or your access was removed."),
  ).toBeVisible();
  await expect(card.getByText("403", { exact: true })).toBeVisible();
};

const expectTeamReadOnly = async (scene: Scene, actor: Actor) => {
  await openSettings(actor.page, scene.ws, "team");
  await expect(actor.page.locator("#main")).toContainText(scene.owner.user.email);
  await expect(actor.page.locator("#kb-invite-email")).toHaveCount(0);
  await expect(actor.page.locator('[data-testid^="team-member-remove-"]')).toHaveCount(0);
};

const expectCloseDisabled = async (scene: Scene, actor: Actor) => {
  await openSettings(actor.page, scene.ws, "danger-zone");
  await expect(actor.page.locator("#kb-close-workspace-confirm")).toBeDisabled();
  await expect(actor.page.locator("#kb-transfer-owner-select button")).toBeDisabled();
};

const clickAndAwaitPost = async (page: Page, pathSuffix: string, button: Locator) => {
  await expect(button).toBeEnabled();
  const [response] = await Promise.all([
    page.waitForResponse(
      (res) =>
        res.request().method() === "POST" && new URL(res.url()).pathname.endsWith(pathSuffix),
    ),
    button.click(),
  ]);
  expect(response.ok(), `${pathSuffix} failed: ${await response.text()}`).toBe(true);
};

const memberLocksDocumentInUi = async (
  scene: Scene,
  doc: { readonly id: string; readonly number: string },
) => {
  const page = scene.member.page;
  await openDocument(page, scene.ws, doc.id);
  // Writers see document actions; the accountant's empty check below relies on this testid.
  await expect(page.locator('[data-testid^="document-action-"]').first()).toBeVisible();
  await clickAndAwaitPost(page, `/documents/${doc.id}/lock`, hydratedButton(page, "Lock"));
  await expect(roleButton(page, "Lock")).toHaveCount(0);
  await expect(roleButton(page, "Unlock")).toHaveCount(0);

  // A fresh render of the locked document still offers the member no Unlock.
  await openDocument(page, scene.ws, doc.id);
  await expect(page.getByText(doc.number).first()).toBeVisible();
  await expect(roleButton(page, "Unlock")).toHaveCount(0);
};

const accountantSeesReadOnlyDocument = async (
  scene: Scene,
  doc: { readonly id: string; readonly number: string },
) => {
  const page = scene.accountant.page;
  await openDocument(page, scene.ws, doc.id);
  await expect(page.getByText(doc.number).first()).toBeVisible();
  await expect(page.locator('[data-testid^="document-action-"]')).toHaveCount(0);
  // Unlock is the only lock control a locked document can offer (detail.etsx documentActions).
  await expect(roleButton(page, "Unlock")).toHaveCount(0);
};

// Run after the admin unlocks: an unlocked issued document offers writers Lock.
const accountantSeesNoLock = async (
  scene: Scene,
  doc: { readonly id: string; readonly number: string },
) => {
  const page = scene.accountant.page;
  await openDocument(page, scene.ws, doc.id);
  await expect(page.getByText(doc.number).first()).toBeVisible();
  await expect(page.locator('[data-testid^="document-action-"]')).toHaveCount(0);
  await expect(roleButton(page, "Lock")).toHaveCount(0);
};

const adminUnlocks = async (scene: Scene, docId: string) => {
  const page = scene.admin.page;
  await openDocument(page, scene.ws, docId);
  const unlock = hydratedButton(page, "Unlock");
  await expect(unlock).toBeEnabled();
  await unlock.click();
  await page.locator("#unlock-reason").fill("Admin unlock for RBAC flow");
  const submit = page
    .locator("#dlg-unlock ui-button:defined")
    .getByRole("button", { name: "Unlock", exact: true });
  await clickAndAwaitPost(page, `/documents/${docId}/unlock`, submit);
  await expect(hydratedButton(page, "Lock")).toBeVisible();
};

const adminSeesTeamControls = async (scene: Scene, ids: Ids) => {
  await openSettings(scene.admin.page, scene.ws, "team");
  await expect(scene.admin.page.getByTestId(`team-member-remove-${ids.member}`)).toBeVisible();
  await expect(scene.admin.page.locator("#kb-invite-email")).toBeVisible();
  await expect(scene.admin.page.locator("#kb-invite-role")).toBeVisible();
};

const ownerSeesCloseEnabled = async (scene: Scene) => {
  await openSettings(scene.owner.page, scene.ws, "danger-zone");
  await expect(scene.owner.page.locator("#kb-close-workspace-confirm")).toBeEnabled();
  await expect(scene.owner.page.locator("#kb-transfer-owner-select button")).toBeEnabled();
};

const provision = async (browser: Browser) => {
  const attempt = test.info().retry;
  const [owner, admin, member, accountant] = await Promise.all([
    loadSharedUser(env),
    bootstrapVerifiedUser(env, lane, `admin-${attempt}`),
    bootstrapVerifiedUser(env, lane, `member-${attempt}`),
    bootstrapVerifiedUser(env, lane, `accountant-${attempt}`),
  ]);
  const ws = await bootstrapWorkspace(owner, { name: `Roles Studio ${env.runId} ${attempt}` });
  const opened = await Promise.all([
    openActor(browser, owner),
    openActor(browser, admin),
    openActor(browser, member),
    openActor(browser, accountant),
  ]);
  const scene: Scene = {
    ws,
    owner: opened[0].actor,
    admin: opened[1].actor,
    member: opened[2].actor,
    accountant: opened[3].actor,
  };
  const contexts: ReadonlyArray<BrowserContext> = opened.map((entry) => entry.context);
  return { scene, contexts };
};

test.describe("Roles and access control", () => {
  test("PR-3a owner, admin, member and accountant permissions plus P17 no-access", async ({
    browser,
    playwright,
  }) => {
    const { scene, contexts } = await provision(browser);
    const { ws } = scene;
    const anonymous = await playwright.request.newContext({
      baseURL: env.baseUrl,
      extraHTTPHeaders: { origin: env.baseUrl },
    });

    try {
      await test.step("owner invites admin, member and accountant", async () => {
        await Promise.all([
          invite(scene.owner.user, ws, scene.admin.user.email, "admin"),
          invite(scene.owner.user, ws, scene.member.user.email, "member"),
          invite(scene.owner.user, ws, scene.accountant.user.email, "accountant"),
        ]);
      });

      await test.step("P17: a signed-in non-member gets 404 and the no-access page", async () => {
        // Until it accepts, the invited accountant is a signed-in outsider to this workspace.
        await expectStatuses([
          {
            label: "outsider reads workspace",
            status: 404,
            send: () => scene.accountant.user.api.get(wsPath(ws)),
          },
          {
            label: "outsider lists members",
            status: 404,
            send: () => scene.accountant.user.api.get(`${wsPath(ws)}/members`),
          },
          {
            label: "outsider invites",
            status: 404,
            send: () =>
              scene.accountant.user.api.post(`${wsPath(ws)}/invitations`, {
                data: {
                  email: syntheticEmail(env.runId, lane, "outsider-invitee"),
                  role: "member",
                },
              }),
          },
          {
            label: "anonymous invites",
            status: 401,
            send: () =>
              anonymous.post(`${wsPath(ws)}/invitations`, {
                data: { email: syntheticEmail(env.runId, lane, "anon"), role: "member" },
              }),
          },
        ]);
        await expectNoAccessPage(scene.accountant.page, ws);
      });

      const ids =
        await test.step("invitees accept and the workspace holds all four roles", async () => {
          await Promise.all([
            acceptInvitation(ws, scene.admin.user),
            acceptInvitation(ws, scene.member.user),
            acceptInvitation(ws, scene.accountant.user),
          ]);
          const members = await listMembers(scene);
          expect(members.roles).toEqual({
            [scene.owner.user.email]: "owner",
            [scene.admin.user.email]: "admin",
            [scene.member.user.email]: "member",
            [scene.accountant.user.email]: "accountant",
          });
          return members.ids;
        });

      const doc =
        await test.step("member creates, issues and locks a document but cannot unlock it", async () => {
          const contact = await bootstrapContact(scene.member.user, ws.id, env, lane);
          const issued = await bootstrapIssuedDocument(scene.member.user, ws.id, contact.id);
          await memberLocksDocumentInUi(scene, issued);
          return { ...issued, contactId: contact.id };
        });

      await test.step("member is blocked from unlock, settings, team and workspace lifecycle", async () => {
        const etag = await workspaceEtag(scene.member.user, ws);
        await expectStatuses([
          ...managerOnlyDenials(scene.member, ws, doc.id, etag, ids.accountant),
          ...ownerOnlyDenials(scene.member, ws, ids.admin),
        ]);
        await expectTeamReadOnly(scene, scene.member);
        await expectCloseDisabled(scene, scene.member);
      });

      await test.step("accountant reads everything and writes nothing", async () => {
        const api = scene.accountant.user.api;
        const etag = await workspaceEtag(scene.accountant.user, ws);
        await expectStatuses([
          { label: "list documents", status: 200, send: () => api.get(`${wsPath(ws)}/documents`) },
          {
            label: "read document",
            status: 200,
            send: () => api.get(`${wsPath(ws)}/documents/${doc.id}`),
          },
          { label: "list members", status: 200, send: () => api.get(`${wsPath(ws)}/members`) },
          {
            label: "create contact",
            status: 403,
            send: () => api.post(`${wsPath(ws)}/contacts`, { data: deniedContact }),
          },
          {
            label: "issue document",
            status: 403,
            send: () =>
              api.post(`${wsPath(ws)}/documents/issue`, { data: deniedIssue(doc.contactId) }),
          },
          {
            label: "record payment",
            status: 403,
            send: () =>
              api.post(`${wsPath(ws)}/payments`, { data: { target: { document: doc.id } } }),
          },
          {
            label: "create expense",
            status: 403,
            send: () => api.post(`${wsPath(ws)}/expenses`, { data: {} }),
          },
          {
            label: "lock document",
            status: 403,
            send: () => api.post(`${wsPath(ws)}/documents/${doc.id}/lock`),
          },
          ...managerOnlyDenials(scene.accountant, ws, doc.id, etag, ids.member),
          ...ownerOnlyDenials(scene.accountant, ws, ids.admin),
        ]);
        await accountantSeesReadOnlyDocument(scene, doc);
        await expectTeamReadOnly(scene, scene.accountant);
      });

      await test.step("admin manages team and unlocks but cannot close, transfer or manage admins", async () => {
        const api = scene.admin.user.api;
        await expectStatuses([
          ...ownerOnlyDenials(scene.admin, ws, ids.member),
          {
            label: "invite an admin",
            status: 403,
            send: () =>
              api.post(`${wsPath(ws)}/invitations`, {
                data: { email: syntheticEmail(env.runId, lane, "second-admin"), role: "admin" },
              }),
          },
          {
            label: "promote to admin",
            status: 403,
            send: () =>
              api.put(`${wsPath(ws)}/members/${ids.accountant}/role`, { data: { role: "admin" } }),
          },
          {
            label: "list invitations",
            status: 200,
            send: () => api.get(`${wsPath(ws)}/invitations`),
          },
        ]);
        await invite(
          scene.admin.user,
          ws,
          syntheticEmail(env.runId, lane, "admin-invitee"),
          "member",
        );
        await adminUnlocks(scene, doc.id);
        await adminSeesTeamControls(scene, ids);
        await expectCloseDisabled(scene, scene.admin);
        await ownerSeesCloseEnabled(scene);
      });

      await test.step("accountant gets no Lock on the unlocked document", async () => {
        await accountantSeesNoLock(scene, doc);
      });
    } finally {
      await Promise.all(contexts.map((context) => context.close()));
      await anonymous.dispose();
      await Promise.all(
        [scene.owner, scene.admin, scene.member, scene.accountant].map((actor) =>
          actor.user.api.dispose(),
        ),
      );
    }
  });
});
