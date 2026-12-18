/** Audit log entry (core-ports section 4.10). Insert-only; written in the changing transaction. */
import * as Schema from "effect/Schema";
import { Channel, SystemJob } from "../caller";
import { AuditEntryId, UserId } from "../ids";
import { ClientRef, EntityKind } from "../vocabulary";

/** Audit diff carrying explicit before/after values (optional when omitted in JSON). */
export const ValueChange = Schema.Struct({
  redacted: Schema.optional(Schema.Literal(false)),
  path: Schema.String,
  before: Schema.optional(Schema.Unknown),
  after: Schema.optional(Schema.Unknown),
});
export type ValueChange = typeof ValueChange.Type;

/** Audit diff for sensitive fields (e.g. Tax Profile) where values are never stored. */
export const RedactedChange = Schema.Struct({
  redacted: Schema.Literal(true),
  path: Schema.String,
  before: Schema.optional(Schema.Null),
  after: Schema.optional(Schema.Null),
});
export type RedactedChange = typeof RedactedChange.Type;

export const AuditChange = Schema.Union([RedactedChange, ValueChange]);
export type AuditChange = typeof AuditChange.Type;

export const AuditEntry = Schema.Struct({
  id: AuditEntryId,
  at: Schema.String, // ISO instant
  actor: Schema.Union([
    Schema.TaggedStruct("Member", {
      userId: UserId,
      channel: Channel,
      client: Schema.NullOr(ClientRef), // "X via <client.name>"
    }),
    Schema.TaggedStruct("System", { job: SystemJob }),
  ]),
  subject: Schema.Struct({ entity: EntityKind, id: Schema.String }),
  action: Schema.String, // e.g. "document.edit", "document.unlock", "payment.record"
  revision: Schema.NullOr(Schema.Int), // subject revision after the change
  changes: Schema.Array(AuditChange),
  reason: Schema.NullOr(Schema.String),
});
export type AuditEntry = typeof AuditEntry.Type;
