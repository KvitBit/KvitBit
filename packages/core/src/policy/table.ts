/**
 * The policy table of core-ports section 2.3 as data. Every `Action` has exactly one row, so
 * adding an action to the domain union fails typecheck until its permissions are decided here.
 */
import type { Action, Role, ScopeArea, ScopeLevel, SystemJob } from "@kvitbit/domain/contract";

export type SystemJobTag = SystemJob["_tag"];

/**
 * Discriminated by caller class so illegal combinations (a Holder action with Member roles or
 * System jobs, or a SessionOnly action with System jobs) are unrepresentable (ADR-0017).
 */
export type ActionRule =
  | {
      readonly _tag: "WorkspaceScoped";
      /** The `ScopeArea` and level a scoped token must carry (rule R1). */
      readonly area: ScopeArea;
      readonly level: ScopeLevel;
      /** Member roles the role table grants. */
      readonly roles: ReadonlyArray<Role>;
      /** Explicit per-SystemJob allowlist (rules R4, R5). */
      readonly systemJobs: ReadonlyArray<SystemJobTag>;
    }
  | {
      readonly _tag: "SessionOnly";
      /** The `ScopeArea` and level of the action for reporting (`actionScope`). */
      readonly area: ScopeArea;
      readonly level: ScopeLevel;
      /** Member roles the role table grants; requires `scopes === "all"` (rule R1d). */
      readonly roles: ReadonlyArray<Role>;
    }
  | {
      readonly _tag: "Holder";
      readonly holder: "Account" | "ShareLinkVisitor" | "InvitationHolder";
      readonly area: ScopeArea;
      readonly level: ScopeLevel;
    };

const ALL: ReadonlyArray<Role> = ["owner", "admin", "member", "accountant"];
const WRITERS: ReadonlyArray<Role> = ["owner", "admin", "member"];
const MANAGERS: ReadonlyArray<Role> = ["owner", "admin"];
const OWNER: ReadonlyArray<Role> = ["owner"];

export const ALL_SYSTEM_JOBS: ReadonlyArray<SystemJobTag> = [
  "RecurringIssuance",
  "PaymentReminders",
  "DocumentDelivery",
  "DataExport",
  "BankMailFeed",
  "AddressBookHealth",
];
const NO_JOBS: ReadonlyArray<SystemJobTag> = [];

const read = (
  area: ScopeArea,
  roles: ReadonlyArray<Role> = ALL,
  systemJobs: ReadonlyArray<SystemJobTag> = ALL_SYSTEM_JOBS,
) =>
  ({
    _tag: "WorkspaceScoped",
    area,
    level: "read",
    roles,
    systemJobs,
  }) as const;

const write = (
  area: ScopeArea,
  roles: ReadonlyArray<Role>,
  systemJobs: ReadonlyArray<SystemJobTag> = NO_JOBS,
) =>
  ({
    _tag: "WorkspaceScoped",
    area,
    level: "write",
    roles,
    systemJobs,
  }) as const;

const session = (area: ScopeArea, level: ScopeLevel, roles: ReadonlyArray<Role>) =>
  ({
    _tag: "SessionOnly",
    area,
    level,
    roles,
  }) as const;

const held = (
  holder: "Account" | "ShareLinkVisitor" | "InvitationHolder",
  area: ScopeArea,
  level: ScopeLevel,
) =>
  ({
    _tag: "Holder",
    holder,
    area,
    level,
  }) as const;

export const POLICY = {
  // `*.read` and the other read-only actions: every Member role and every System job.
  "workspace.read": read("workspace"),
  "member.read": read("members"),
  "contact.read": read("contacts"),
  "priceList.read": read("catalog"),
  "document.read": read("documents"),
  "document.pdf": read("documents"),
  "document.history": read("documents"),
  "payment.read": read("payments"),
  "expense.read": read("expenses"),
  "expense.attachment.read": read("expenses"),
  "template.read": read("templates"),
  "share.read": read("share"),
  "report.run": read("reports"),
  "report.export": read("reports"),
  "notification.read": read("notifications"),
  // Writes open to `member` (and `notification.write` to every role for own alerts).
  "notification.write": write("notifications", ALL),
  "contact.write": write("contacts", WRITERS),
  "priceList.write": write("catalog", WRITERS),
  "template.write": write("templates", WRITERS),
  "schedule.write": write("templates", WRITERS, ["AddressBookHealth"]),
  "expense.write": write("expenses", WRITERS),
  "document.draft": write("documents", WRITERS),
  "document.issue": write("documents", WRITERS, ["RecurringIssuance"]),
  "document.edit": write("documents", WRITERS),
  "document.cancel": write("documents", WRITERS),
  "document.correct": write("documents", WRITERS),
  "document.finalInvoice": write("documents", WRITERS),
  "document.send": write("documents", WRITERS, [
    "RecurringIssuance",
    "PaymentReminders",
    "DocumentDelivery",
  ]),
  "document.lock": write("documents", WRITERS), // R1b: locking only restricts
  "share.write": write("share", WRITERS),
  "payment.write": write("payments", WRITERS, ["BankMailFeed"]),
  // owner and admin.
  "document.unlock": write("documents", MANAGERS),
  "document.overrideNumber": write("documents", MANAGERS),
  "workspace.settings": write("workspace", MANAGERS),
  "import.run": write("workspace", MANAGERS),
  "webhook.read": read("webhooks", MANAGERS, NO_JOBS),
  "webhook.manage": write("webhooks", MANAGERS),
  "member.invite": write("members", MANAGERS),
  "member.setRole": write("members", MANAGERS),
  "invitation.read": read("members", MANAGERS, NO_JOBS),
  "apiKey.manage": session("members", "write", MANAGERS),
  "grant.read.all": session("members", "read", MANAGERS),
  "grant.revoke.all": session("members", "write", MANAGERS),
  // owner only (R1c and workspace lifecycle).
  "member.manageAdmins": write("members", OWNER),
  // The contacts backend switch: owner only, scoped like every other address-book write.
  "contact.setBackend": write("contacts", OWNER),
  "workspace.transferOwnership": session("workspace", "write", OWNER),
  "workspace.close": session("workspace", "write", OWNER),
  // The Tax Profile (personal and health data) in a DPFDP7 export or the full data export. An
  // owner or admin token needs the scope editing the profile needs; accountant grants are read-only.
  "taxProfile.export": write("workspace", ["owner", "admin", "accountant"]),
  // Everyone but the owner (R3: the owner cannot leave).
  "member.leave": write("members", ["admin", "member", "accountant"]),
  // Any Member role, session only (R1d). Core caps credential scopes by `roleScopeCeiling`.
  "grant.create": session("members", "write", ALL),
  "grant.read.own": session("members", "read", ALL),
  "grant.revoke.own": session("members", "write", ALL),
  // Account caller.
  "workspace.create": held("Account", "workspace", "write"),
  "workspace.listMine": held("Account", "workspace", "read"),
  "workspace.enter": held("Account", "workspace", "read"),
  "invitation.accept": held("Account", "members", "write"),
  "registry.lookup": held("Account", "contacts", "read"),
  // ShareLinkVisitor caller (own token only; the module checks the token).
  "share.open": held("ShareLinkVisitor", "share", "read"),
  "share.pdf": held("ShareLinkVisitor", "share", "read"),
  "share.logo": held("ShareLinkVisitor", "share", "read"),
  // InvitationHolder caller (own token only).
  "invitation.peek": held("InvitationHolder", "members", "read"),
} satisfies { readonly [A in Action]: ActionRule };
