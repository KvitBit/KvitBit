import type { WorkspaceId } from "@kvitbit/domain/contract";
import { Remote } from "@kvitbit/ui-port/api";
import {
  EditConflicts,
  type EditReview,
  type Intent,
  isReviewKind,
  type LocalStoreService,
  OutboxReducer,
  type UnavailableEdit,
} from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { useCallback, useEffect, useState } from "react";
import { type ApiRunner, useApi, useManualStoreRemote } from "../../runtime/api-runtime";
import { useSession } from "../../session/session-provider";

// Only an explicit inbox navigation moves focus. An arriving 412 must not steal it from typing.
export const requestedReview = new WeakMap<ApiRunner, string>();

export function useEditReview({
  workspaceId,
  kind,
  id,
  draft,
}: {
  readonly workspaceId: WorkspaceId;
  readonly kind: EditReview["kind"];
  readonly id: string | null;
  readonly draft: object | null;
}) {
  const { state: session } = useSession();
  const userId = session.status === "signed-in" ? session.user.id : null;
  const { subscribe } = useApi();
  const [submitted, setSubmitted] = useState<Submission | null>(null);
  const read = useCallback(
    (store: LocalStoreService) => readReview({ store, workspaceId, kind, id, userId, submitted }),
    [workspaceId, kind, id, userId, submitted],
  );
  const { state, reload } = useManualStoreRemote(read);
  useReviewChanges({ subscribe, reload, workspaceId, userId });
  const result = Option.getOrNull(Remote.value(state));
  const value = result?.review;
  const unavailable = matchingReview({ value: result?.unavailable, userId, workspaceId, kind, id });
  useSubmissionResult({ submitted, state, draft, userId, workspaceId, kind, id, setSubmitted });
  const review = matchingReview({ value, userId, workspaceId, kind, id });
  const error = state._tag === "Failed" ? state.error : null;
  const waiting = submitted !== null;
  const resolved = (onResolved: () => void) => {
    if (review !== null) setSubmitted({ review, draft, onResolved });
    reload();
  };
  return {
    review,
    unavailable,
    error,
    reload,
    resolved,
    waiting,
    active: waiting || review !== null || unavailable !== null || error !== null,
  };
}

const record = Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.Json));
export const jsonFields = (input: Schema.Json | undefined) => record(input);
export type Fields = Readonly<Record<string, Schema.Json>>;
type Choice = "mine" | "latest" | "manual";
export type Choices = Readonly<Record<string, Choice>>;

export function candidate({
  review,
  choices,
  edits,
}: {
  readonly review: EditReview;
  readonly choices: Choices;
  readonly edits: Fields;
}) {
  const keys = Arr.map(
    Arr.filter(review.groups, (g) => choices[g.key] === "latest"),
    (g) => g.key,
  );
  const selected = Option.getOrNull(jsonFields(EditConflicts.choose(review, keys)));
  if (selected === null) return null;
  const result = { ...selected };
  const ignored = new Set<string>();
  for (const group of review.groups) {
    if (!group.conflict || choices[group.key] === "manual") continue;
    if (choices[group.key] === undefined) return null;
    for (const field of group.fields) ignored.add(field);
  }
  for (const [field, value] of Rec.toEntries(edits)) {
    if (ignored.has(field)) continue;
    if (Str.startsWith(field, "defaults.")) {
      const key = Str.slice(9)(field);
      const defaults = Option.getOrElse(jsonFields(result["defaults"]), () => ({}));
      result["defaults"] =
        value === null ? Rec.remove(defaults, key) : { ...defaults, [key]: value };
    } else result[field] = value;
  }
  return result;
}

export function editReminders({
  rows,
  workspaceId,
  userId,
}: {
  readonly rows: readonly Intent[];
  readonly workspaceId: string;
  readonly userId: string;
}) {
  const seen = new Set<string>();
  return Arr.flatMap(OutboxReducer.heads(rows), (row) => {
    if (
      row.scope._tag !== "Workspace" ||
      row.scope.workspaceId !== workspaceId ||
      row.scope.userId !== userId ||
      row.state._tag !== "Stale" ||
      row.target?._tag !== "Server"
    )
      return [];
    const { kind, target } = row;
    if (!isReviewKind(kind)) return [];
    const key = kind + target.id;
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ key, kind, id: target.id, intentId: row.id, requestKey: row.requestKey } as const];
  });
}

interface Submission {
  readonly review: EditReview;
  readonly draft: object | null;
  readonly onResolved: () => void;
}
interface Target {
  readonly userId: string | null;
  readonly workspaceId: WorkspaceId;
  readonly kind: EditReview["kind"];
  readonly id: string | null;
}

function matchingReview<A extends EditReview | UnavailableEdit>({
  value,
  userId,
  workspaceId,
  kind,
  id,
}: Target & { readonly value: A | null | undefined }) {
  return value?.userId === userId &&
    value.workspaceId === workspaceId &&
    value.kind === kind &&
    value.id === id
    ? value
    : null;
}

function readReview({
  store,
  id,
  userId,
  workspaceId,
  kind,
  submitted,
}: Target & { readonly store: LocalStoreService; readonly submitted: Submission | null }) {
  return id === null || userId === null
    ? Effect.succeed(null)
    : EditConflicts.forEditor(store, workspaceId, kind, id).pipe(
        Effect.flatMap((found) => {
          if (submitted === null || found.review !== null || found.unavailable !== null)
            return Effect.succeed({ ...found, waiting: false });
          return store.outbox({ _tag: "Workspace", workspaceId }).pipe(
            Effect.map((rows) => ({
              ...found,
              waiting: Arr.some(rows, (row) => row.id === submitted.review.intentId),
            })),
          );
        }),
      );
}

function useReviewChanges({
  subscribe,
  reload,
  workspaceId,
  userId,
}: {
  readonly subscribe: ApiRunner["subscribe"];
  readonly reload: () => void;
  readonly workspaceId: WorkspaceId;
  readonly userId: string | null;
}) {
  useEffect(
    () =>
      subscribe((change) => {
        if (
          change._tag === "Outbox" &&
          change.scope._tag === "Workspace" &&
          change.scope.workspaceId === workspaceId &&
          change.scope.userId === userId
        )
          reload();
      }),
    [reload, subscribe, userId, workspaceId],
  );
}

function useSubmissionResult({
  submitted,
  state,
  draft,
  userId,
  workspaceId,
  kind,
  id,
  setSubmitted,
}: Target & {
  readonly submitted: Submission | null;
  readonly state: Remote<{
    readonly review: EditReview | null;
    readonly unavailable: UnavailableEdit | null;
    readonly waiting: boolean;
  } | null>;
  readonly draft: object | null;
  readonly setSubmitted: (next: Submission | null) => void;
}) {
  useEffect(() => {
    if (
      submitted === null ||
      state._tag !== "Ready" ||
      state.refreshing ||
      state.value?.waiting === true
    )
      return;
    const owner = submitted.review;
    if (state.value?.review?.requestKey === owner.requestKey) return;
    setSubmitted(null);
    if (
      state.value?.review === null &&
      state.value.unavailable === null &&
      draft === submitted.draft &&
      matchingReview({ value: owner, userId, workspaceId, kind, id }) !== null
    )
      submitted.onResolved();
  }, [draft, submitted, state, userId, workspaceId, id, kind, setSubmitted]);
}
