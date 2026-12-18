/**
 * The static topic policy (ADR-0009 "Topics and recipients"). Recipient resolution and the J3
 * dispatch re-check read only this table. Role lists reuse the action policy so a topic follows
 * the roles that can act on it.
 */
import type { AlertSeverity, AlertTopic, Role, UserId } from "@kvitbit/domain/contract";
import { POLICY } from "../../policy/table";

export interface TopicPolicy {
  readonly targetRoles: ReadonlyArray<Role>;
  /** The event's actor is a recipient whatever their role. */
  readonly includeActor: boolean;
  /** The inbox row is shown even when the user turned in-app off. */
  readonly mandatoryInApp: boolean;
  readonly severity: AlertSeverity;
}

const ADMINS: ReadonlyArray<Role> = ["owner", "admin"];

export const TOPIC_POLICY = {
  "document.delivery_failed": {
    targetRoles: POLICY["document.send"].roles,
    includeActor: false,
    mandatoryInApp: true,
    severity: "warning",
  },
  "recurring.failed": {
    targetRoles: POLICY["schedule.write"].roles,
    includeActor: false,
    mandatoryInApp: false,
    severity: "warning",
  },
  "export.failed": {
    targetRoles: [],
    includeActor: true,
    mandatoryInApp: false,
    severity: "warning",
  },
  "member.joined": {
    targetRoles: ADMINS,
    includeActor: false,
    mandatoryInApp: false,
    severity: "info",
  },
  "workspace.api_key_created": {
    targetRoles: ADMINS,
    includeActor: false,
    mandatoryInApp: false,
    severity: "info",
  },
  "carddav.server_unstable": {
    targetRoles: ADMINS,
    includeActor: false,
    mandatoryInApp: false,
    severity: "warning",
  },
  "carddav.server_damaged": {
    targetRoles: ADMINS,
    includeActor: false,
    mandatoryInApp: true,
    severity: "critical",
  },
  "bank_payment.matched": {
    targetRoles: POLICY["payment.write"].roles,
    includeActor: false,
    mandatoryInApp: false,
    severity: "info",
  },
  "bank_payment.unmatched": {
    targetRoles: POLICY["payment.write"].roles,
    includeActor: false,
    mandatoryInApp: false,
    severity: "warning",
  },
  "bank_mail_feed.failed": {
    targetRoles: POLICY["payment.write"].roles,
    includeActor: false,
    mandatoryInApp: false,
    severity: "warning",
  },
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
