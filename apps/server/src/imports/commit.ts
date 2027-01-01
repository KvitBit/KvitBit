import { StoreUnavailable } from "@kvitbit/core/ports";
import type { AuditEntry } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import { unavailable } from "../persistence/errors";

export const digest = (value: string) => new Bun.CryptoHasher("sha256").update(value).digest("hex");
export interface WriteWitness {
  attempt: string;
  sequence: number;
  identity: string;
  operation?: string | undefined;
  fenced: boolean;
}
export const ImportWrite = Context.Reference<{ current: WriteWitness | undefined }>(
  "server/ImportWrite",
  {
    defaultValue: () => ({ current: undefined }),
  },
);

type AuditedWrite = Pick<AuditEntry, "action" | "subject" | "changes">;
const isPayment = Schema.is(Schema.Struct({ id: Schema.String }));

/** The record a write created. A payment is audited on its document or expense, so read its id. */
const recordOf = (
  { action, subject, changes }: AuditedWrite,
  operation: string | undefined,
): string | null => {
  if (action !== "payment.record") return operation === "payment.record" ? null : subject.id;
  const change = Arr.findFirst(changes, ({ path }) => path === "payment");
  return Option.isSome(change) && isPayment(change.value.after) ? change.value.after.id : null;
};

// Only reached inside the mutation transaction. A second audit row for this
// operation is harmless. A different operation claiming this identity must roll back.
export const witnessCommit = Effect.fn("Import.witnessCommit")(function* (
  sql: SqlClient.SqlClient,
  workspace: string,
  entry?: AuditedWrite,
) {
  const write = (yield* ImportWrite).current;
  if (write === undefined) return;
  const record = entry === undefined ? null : recordOf(entry, write.operation);
  const rows = yield* unavailable(sql`with live as (
 select id from import_attempts where id=${write.attempt} and workspace_id=${workspace}
 and generation=1 and state='running' and lease>clock_timestamp() for update)
 insert into import_effects(workspace_id,identity,attempt,sequence,record_id)
 select ${workspace},${write.identity},id,${write.sequence},${record}::uuid from live
 on conflict(workspace_id,identity) do update set record_id=coalesce(import_effects.record_id,excluded.record_id)
 where import_effects.attempt=excluded.attempt and import_effects.sequence=excluded.sequence
 returning sequence`);
  // Payment tax documents and cancellation credit notes each have their own
  // document.issue audit, committed alongside the initiating mutation.
  if (
    rows.length > 0 &&
    entry?.action === "document.issue" &&
    write.operation !== "document.issue"
  ) {
    yield* unavailable(sql`update import_events set event=event||jsonb_build_object('generated',coalesce((event->>'generated')::integer,0)+1)
    where attempt=${write.attempt} and sequence=${write.sequence} and workspace_id=${workspace}`);
  }
  if (rows.length === 0) {
    write.fenced = true;
    return yield* StoreUnavailable.make({ cause: "import_fenced" });
  }
});
