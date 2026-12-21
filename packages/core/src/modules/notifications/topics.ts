/**
 * The static topic policy (ADR-0009 "Topics and recipients"). Recipient resolution and the J3
 * dispatch re-check read only this table. Role lists reuse the action policy so a topic follows
 * the roles that can act on it.
 */
import {
  type AlertSeverity,
  type AlertTopic,
  type Role,
  topicDefaultEnabled,
  type UserId,
} from "@kvitbit/domain/contract";
import { POLICY } from "../../policy/table";

export interface TopicPolicy {
  readonly targetRoles: ReadonlyArray<Role>;
  /** The event's actor is a recipient whatever their role. */
  readonly includeActor: boolean;
  /** The inbox row is shown even when the user turned in-app off. */
  readonly mandatoryInApp: boolean;
  readonly severity: AlertSeverity;
  /** Enabled by default for personal channels when no preference row exists (ADR-0016). */
  readonly defaultEnabled: boolean;
}

const ADMINS: ReadonlyArray<Role> = ["owner", "admin"];
const ALL_ROLES: ReadonlyArray<Role> = ["owner", "admin", "member", "accountant"];

const businessTopic = (topic: AlertTopic): TopicPolicy => ({
  targetRoles: ALL_ROLES,
  includeActor: false,
  mandatoryInApp: false,
  severity: "info",
  defaultEnabled: topicDefaultEnabled(topic),
});

export const TOPIC_POLICY = {
  "document.delivery_failed": {
    targetRoles: POLICY["document.send"].roles,
    includeActor: false,
    mandatoryInApp: true,
    severity: "warning",
    defaultEnabled: topicDefaultEnabled("document.delivery_failed"),
  },
  "recurring.failed": {
    targetRoles: POLICY["schedule.write"].roles,
    includeActor: false,
    mandatoryInApp: false,
    severity: "warning",
    defaultEnabled: topicDefaultEnabled("recurring.failed"),
  },
  "export.failed": {
    targetRoles: [],
    includeActor: true,
    mandatoryInApp: false,
    severity: "warning",
    defaultEnabled: topicDefaultEnabled("export.failed"),
  },
  "member.joined": {
    targetRoles: ADMINS,
    includeActor: false,
    mandatoryInApp: false,
    severity: "info",
    defaultEnabled: topicDefaultEnabled("member.joined"),
  },
  "workspace.api_key_created": {
    targetRoles: ADMINS,
    includeActor: false,
    mandatoryInApp: false,
    severity: "info",
    defaultEnabled: topicDefaultEnabled("workspace.api_key_created"),
  },
  "carddav.server_unstable": {
    targetRoles: ADMINS,
    includeActor: false,
    mandatoryInApp: false,
    severity: "warning",
    defaultEnabled: topicDefaultEnabled("carddav.server_unstable"),
  },
  "carddav.server_damaged": {
    targetRoles: ADMINS,
    includeActor: false,
    mandatoryInApp: true,
    severity: "critical",
    defaultEnabled: topicDefaultEnabled("carddav.server_damaged"),
  },
  "bank_payment.matched": {
    targetRoles: POLICY["payment.write"].roles,
    includeActor: false,
    mandatoryInApp: false,
    severity: "info",
    defaultEnabled: topicDefaultEnabled("bank_payment.matched"),
  },
  "bank_payment.unmatched": {
    targetRoles: POLICY["payment.write"].roles,
    includeActor: false,
    mandatoryInApp: false,
    severity: "warning",
    defaultEnabled: topicDefaultEnabled("bank_payment.unmatched"),
  },
  "bank_mail_feed.failed": {
    targetRoles: POLICY["payment.write"].roles,
    includeActor: false,
    mandatoryInApp: false,
    severity: "warning",
    defaultEnabled: topicDefaultEnabled("bank_mail_feed.failed"),
  },
  "document.issued": businessTopic("document.issued"),
  "document.cancelled": businessTopic("document.cancelled"),
  "document.paid": businessTopic("document.paid"),
  "payment.recorded": businessTopic("payment.recorded"),
  "payment.removed": businessTopic("payment.removed"),
  "expense.created": businessTopic("expense.created"),
  "expense.deleted": businessTopic("expense.deleted"),
  "contact.created": businessTopic("contact.created"),
  "contact.updated": businessTopic("contact.updated"),
} satisfies { readonly [T in AlertTopic]: TopicPolicy };

/** Whether the topic targets a live Member with `role` (J3 re-check and fan-out). */
export const targets = ({
  policy,
  member,
  actorUserId,
}: {
  readonly policy: TopicPolicy;
  readonly member: { readonly userId: UserId; readonly role: Role };
  readonly actorUserId: UserId | null;
}): boolean =>
  policy.targetRoles.includes(member.role) ||
  (policy.includeActor && actorUserId === member.userId);
