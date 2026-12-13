import { describe, expect, test } from "bun:test";
import { ShareToken } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Str from "effect/String";

import {
  availability,
  type CommandId,
  commandEntries,
  commandSpec,
  isContextual,
  type PaletteContext,
  surfaceOf,
} from "../../src/commands";
import {
  asRole,
  documentSubject,
  draft,
  issued,
  SLUG,
  signedOutContext,
  subjectOf,
  workspaceContext,
} from "./support";

const stateOf = (id: CommandId, context: PaletteContext) =>
  commandSpec(id).pipe(Option.getOrThrow, availability(context))._tag;

const visible = (context: PaletteContext) =>
  new Set(Arr.map(commandEntries(context), (entry) => Str.slice(4)(entry.key)));

describe("surfaces", () => {
  test("surfaceOf classifies routes", () => {
    expect(surfaceOf(null)).toBe("public");
    expect(surfaceOf({ _tag: "Landing" })).toBe("public");
    expect(surfaceOf({ _tag: "SignIn" })).toBe("auth");
    expect(surfaceOf({ _tag: "Share", token: ShareToken.make("tok") })).toBe("share");
    expect(surfaceOf({ _tag: "Account", tab: "profile" })).toBe("account");
    expect(surfaceOf({ _tag: "Dashboard", ws: SLUG })).toBe("workspace");
  });

  test("signed out: public pages and sign-in, no account or Workspace commands", () => {
    const shown = visible(signedOutContext());
    expect(shown.has("auth.signIn")).toBe(true);
    expect(shown.has("nav.developers")).toBe(true);
    expect(shown.has("ui.theme.dark")).toBe(true);
    expect(shown.has("account.signOut")).toBe(false);
    expect(shown.has("nav.documents")).toBe(false);
    expect(shown.has("share.downloadPdf")).toBe(false);
  });

  test("a share link offers its PDF to anyone", () => {
    const shown = visible(signedOutContext({ surface: "share", route: null }));
    expect(shown.has("share.downloadPdf")).toBe(true);
  });

  test("signed in outside a Workspace: account commands, no Workspace commands", () => {
    const context = workspaceContext({
      surface: "account",
      workspaceId: null,
      role: null,
      route: { _tag: "Account", tab: "profile" },
    });
    const shown = visible(context);
    expect(shown.has("account.signOut")).toBe(true);
    expect(shown.has("workspace.create")).toBe(true);
    expect(shown.has("auth.signIn")).toBe(false);
    expect(shown.has("nav.documents")).toBe(false);
    expect(shown.has("document.newInvoice")).toBe(false);
  });
});

describe("role gating (core policy)", () => {
  test("only owners close or transfer a Workspace", () => {
    expect(stateOf("workspace.close", asRole("owner"))).toBe("Ready");
    expect(stateOf("workspace.close", asRole("admin"))).toBe("Hidden");
    expect(stateOf("workspace.transferOwnership", asRole("member"))).toBe("Hidden");
  });

  test("members cannot invite; owners and admins can", () => {
    expect(stateOf("member.invite", asRole("member"))).toBe("Hidden");
    expect(stateOf("member.invite", asRole("admin"))).toBe("Ready");
  });

  test("an accountant reads but does not draft or issue", () => {
    const doc = documentSubject(draft);
    expect(stateOf("nav.documents", asRole("accountant"))).toBe("Ready");
    expect(stateOf("document.newInvoice", asRole("accountant"))).toBe("Hidden");
    expect(stateOf("document.issue", workspaceContext({ role: "accountant", subject: doc }))).toBe(
      "Hidden",
    );
    expect(stateOf("document.issue", workspaceContext({ role: "member", subject: doc }))).toBe(
      "Ready",
    );
  });

  test("owners leave by transferring; others may leave", () => {
    expect(stateOf("workspace.leave", asRole("owner"))).toBe("Hidden");
    expect(stateOf("workspace.leave", asRole("member"))).toBe("Ready");
  });

  test("unlock is owner and admin only", () => {
    const locked = documentSubject({ ...issued, locked: true });
    expect(stateOf("document.unlock", workspaceContext({ role: "member", subject: locked }))).toBe(
      "Hidden",
    );
    expect(stateOf("document.unlock", workspaceContext({ role: "admin", subject: locked }))).toBe(
      "Ready",
    );
  });
});

describe("subject, closed Workspace and connection", () => {
  test("record commands need their subject and its state", () => {
    expect(stateOf("document.issue", workspaceContext())).toBe("Hidden");
    expect(
      stateOf(
        "document.issue",
        workspaceContext({ role: "owner", subject: documentSubject(issued) }),
      ),
    ).toBe("Hidden");
    expect(
      stateOf(
        "document.cancel",
        workspaceContext({ role: "owner", subject: documentSubject(issued) }),
      ),
    ).toBe("Ready");
    const paid = documentSubject({ ...issued, settled: true });
    expect(
      stateOf("document.recordPayment", workspaceContext({ role: "owner", subject: paid })),
    ).toBe("Hidden");
    expect(
      stateOf("contact.edit", workspaceContext({ role: "owner", subject: subjectOf("document") })),
    ).toBe("Hidden");
  });

  test("a closed Workspace hides writes and keeps reads", () => {
    const closed = workspaceContext({ closed: true });
    expect(stateOf("document.newInvoice", closed)).toBe("Hidden");
    expect(stateOf("nav.documents", closed)).toBe("Ready");
    expect(stateOf("report.dataExport", closed)).toBe("Ready");
  });

  test("offline: online-only commands show as Offline, queued writes and pages stay Ready", () => {
    const offline = workspaceContext({ online: false, subject: documentSubject(draft) });
    expect(stateOf("document.issue", offline)).toBe("Offline");
    expect(stateOf("document.discardDraft", offline)).toBe("Ready");
    expect(stateOf("nav.contacts", offline)).toBe("Ready");
    expect(stateOf("ui.theme.dark", offline)).toBe("Ready");
  });

  test("the page's own actions are contextual", () => {
    const spec = (id: CommandId) => Option.getOrThrow(commandSpec(id));
    expect(isContextual(spec("document.newInvoice"), workspaceContext())).toBe(true);
    expect(isContextual(spec("expense.new"), workspaceContext())).toBe(false);
    const onDoc = workspaceContext({ subject: documentSubject(draft) });
    expect(isContextual(spec("document.issue"), onDoc)).toBe(true);
  });
});

describe("document lifecycle predicates", () => {
  const on = (facts: Partial<typeof issued>) =>
    workspaceContext({ subject: documentSubject({ ...issued, ...facts }) });

  test("edit: drafts and unlocked issued documents, never locked, cancelled or unknown", () => {
    expect(stateOf("document.edit", on({ status: "draft" }))).toBe("Ready");
    expect(stateOf("document.edit", on({}))).toBe("Ready");
    expect(stateOf("document.edit", on({ locked: true }))).toBe("Hidden");
    expect(stateOf("document.edit", on({ status: "cancelled" }))).toBe("Hidden");
    expect(stateOf("document.edit", on({ status: null }))).toBe("Hidden");
  });

  test("lock, unlock and cancel follow the lock flag of issued documents", () => {
    expect(stateOf("document.lock", on({}))).toBe("Ready");
    expect(stateOf("document.lock", on({ locked: true }))).toBe("Hidden");
    expect(stateOf("document.unlock", on({ locked: true }))).toBe("Ready");
    expect(stateOf("document.unlock", on({}))).toBe("Hidden");
    expect(stateOf("document.unlock", on({ status: "cancelled", locked: true }))).toBe("Hidden");
    expect(stateOf("document.cancel", on({ locked: true }))).toBe("Hidden");
    expect(stateOf("document.cancel", on({ status: "cancelled" }))).toBe("Hidden");
  });

  test("correct: unlocked issued invoices and payment tax documents only", () => {
    expect(stateOf("document.correct", on({}))).toBe("Ready");
    expect(stateOf("document.correct", on({ kind: "payment_tax_document" }))).toBe("Ready");
    expect(stateOf("document.correct", on({ kind: "proforma" }))).toBe("Hidden");
    expect(stateOf("document.correct", on({ kind: "credit_note" }))).toBe("Hidden");
    expect(stateOf("document.correct", on({ locked: true }))).toBe("Hidden");
    expect(stateOf("document.correct", on({ status: "draft" }))).toBe("Hidden");
  });

  test("payments need an unsettled issued invoice or proforma; the Final Invoice an issued proforma", () => {
    expect(stateOf("document.recordPayment", on({}))).toBe("Ready");
    expect(stateOf("document.recordPayment", on({ settled: true }))).toBe("Hidden");
    expect(stateOf("document.recordPayment", on({ kind: "credit_note" }))).toBe("Hidden");
    expect(stateOf("document.finalInvoice", on({ kind: "proforma" }))).toBe("Ready");
    expect(stateOf("document.finalInvoice", on({}))).toBe("Hidden");
  });
});
