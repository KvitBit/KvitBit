/**
 * Default `AlertSink` implementations (ADR-0009-compatible alert inputs). Structural: adapters do
 * not depend on `@kvitbit/core`; the composition root binds these to core's `AlertSink` tag.
 */
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";

/** The fields of core's `AlertInput` a sink reads. Params carry ids and counts, never secrets. */
export interface AlertSinkInput {
  readonly workspaceId: string;
  readonly params: { readonly topic: string };
  readonly resource: { readonly type: string; readonly id: string };
  readonly dedupeKey: string;
}

export interface AlertSinkImpl<A extends AlertSinkInput = AlertSinkInput> {
  readonly emit: (input: A) => Effect.Effect<void>;
}

/** Topics logged at error level; everything else is a warning. */
const CRITICAL_TOPICS: ReadonlySet<string> = new Set(["carddav.server_damaged"]);

/** Structured log sink: logs topic and identifiers only, so secrets never reach the log. */
export const logAlertSink: AlertSinkImpl = {
  emit: Effect.fn("AlertSinkLog.emit")(function* (input: AlertSinkInput) {
    const log = CRITICAL_TOPICS.has(input.params.topic) ? Effect.logError : Effect.logWarning;
    yield* log("Kvitbit alert").pipe(
      Effect.annotateLogs({
        topic: input.params.topic,
        dedupeKey: input.dedupeKey,
        workspaceId: input.workspaceId,
        resourceType: input.resource.type,
        resourceId: input.resource.id,
      }),
    );
  }),
};

export interface RecordingAlertSink<A extends AlertSinkInput> extends AlertSinkImpl<A> {
  /** Alerts kept after dedupe, in emit order. */
  readonly recorded: Effect.Effect<ReadonlyArray<A>>;
}

/** Test sink: records alerts and drops a repeat `dedupeKey` (ADR-0009 dedupe). */
export const makeRecordingAlertSink = <A extends AlertSinkInput = AlertSinkInput>() =>
  Effect.map(
    Ref.make<ReadonlyArray<A>>([]),
    (ref): RecordingAlertSink<A> => ({
      emit: (input) =>
        Ref.update(ref, (seen) =>
          Arr.some(seen, (a) => a.dedupeKey === input.dedupeKey) ? seen : Arr.append(seen, input),
        ),
      recorded: Ref.get(ref),
    }),
  );
