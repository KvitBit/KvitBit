import { Subscription } from "@effect/ui";
import { EditConflicts, EditReview, LocalStore, UnavailableEdit } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Failure, failureOf } from "./api";
import { apiCommand } from "./commands";
import type { PageContext, PageReturn } from "./page";

const Reading = Schema.Struct({
  review: Schema.NullOr(EditReview),
  unavailable: Schema.optional(UnavailableEdit),
  failure: Schema.NullOr(Failure),
});
export const ReviewState = Schema.Struct({
  ...Reading.fields,
  later: Schema.Boolean,
  saving: Schema.Boolean,
  choices: Schema.Record(Schema.String, Schema.Boolean),
  staged: Schema.NullOr(Schema.Json),
});
export type ReviewState = typeof ReviewState.Type;

export const ReviewAction = Schema.Union([
  Schema.TaggedStruct("Read", Reading.fields),
  Schema.TaggedStruct("Choose", { key: Schema.String, latest: Schema.Boolean }),
  Schema.TaggedStruct("Toggle", {}),
  Schema.TaggedStruct("Stage", {}),
  Schema.TaggedStruct("Submit", {}),
  Schema.TaggedStruct("Retry", {}),
  Schema.TaggedStruct("Discard", {}),
  Schema.TaggedStruct("Settled", { requestKey: Schema.String, failure: Schema.NullOr(Failure) }),
]);
export type ReviewAction = typeof ReviewAction.Type;

const matchesViewer = (review: EditReview | UnavailableEdit, ctx: PageContext) =>
  ctx.session._tag === "SignedIn" &&
  ctx.session.user.id === review.userId &&
  ctx.workspace?.id === review.workspaceId &&
  !ctx.workspace.closed;

const reviewSubscriptions = <M>(
  ctx: PageContext,
  kind: EditReview["kind"],
  id: string | undefined,
  epoch: number,
  message: (action: ReviewAction) => M,
) => {
  if (
    ctx.workspace === null ||
    ctx.session._tag !== "SignedIn" ||
    id === undefined ||
    ctx.workspace.closed
  )
    return [];
  return [
    Subscription.make(
      "edit-review",
      [ctx.workspace.id, ctx.session.user.id, kind, id, epoch] as const,
      ([workspaceId, userId, operation, target]) =>
        LocalStore.pipe(
          Effect.map((store) =>
            store.changes.pipe(
              Stream.filter(
                (change) =>
                  change._tag === "Outbox" &&
                  change.scope._tag === "Workspace" &&
                  change.scope.workspaceId === workspaceId &&
                  change.scope.userId === userId,
              ),
              Stream.merge(Stream.succeed(null)),
              Stream.mapEffect(() =>
                EditConflicts.forEditor(store, workspaceId, operation, target).pipe(
                  Effect.match({
                    onSuccess: ({ review, unavailable }) =>
                      message({
                        _tag: "Read",
                        review,
                        failure: null,
                        unavailable: unavailable ?? undefined,
                      }),
                    onFailure: (error) =>
                      message({ _tag: "Read", review: null, failure: failureOf(error) }),
                  }),
                ),
              ),
            ),
          ),
          Stream.unwrap,
        ),
    ),
  ];
};

interface Reviewing {
  readonly conflict?: ReviewState | undefined;
  readonly reviewEpoch?: number;
}
interface Editor<A extends Reviewing, M> {
  readonly id: string | undefined;
  readonly kind: EditReview["kind"];
  readonly schema: Schema.Codec<M, unknown>;
  readonly message: (action: ReviewAction) => M;
  readonly stage: (next: A, candidate: Schema.Json) => PageReturn<A, M>;
  readonly payload: (candidate: Schema.Json) => Schema.Json | undefined;
  readonly done: () => PageReturn<A, M>;
}

const chosen = (state: ReviewState, review: EditReview) =>
  Arr.every(review.groups, (group) => !group.conflict || state.choices[group.key] !== undefined);

const readState = (
  current: ReviewState | undefined,
  action: typeof Reading.Type,
): ReviewState | undefined => {
  const { review, failure } = action;
  if (review === null && failure === null && action.unavailable === undefined) return undefined;
  if (
    review !== null &&
    current?.review?.requestKey === review.requestKey &&
    current.review.revision === review.revision
  )
    return { ...current, review, failure: null };
  return {
    review,
    failure,
    unavailable: action.unavailable,
    later: false,
    saving: false,
    choices: {},
    staged: null,
  };
};

const deletedEdit = ({
  intentId,
  requestKey,
  workspaceId,
  userId,
  kind,
  id,
}: EditReview): UnavailableEdit => ({
  intentId,
  requestKey,
  workspaceId,
  userId,
  kind,
  id,
  reason: "error.notFound",
});

const settle = <A extends Reviewing, M>(
  model: A,
  state: ReviewState,
  action: Extract<ReviewAction, { _tag: "Settled" }>,
  editor: Editor<A, M>,
): PageReturn<A, M> => {
  if (!state.saving || state.review?.requestKey !== action.requestKey) return { model };
  if (action.failure === null) return editor.done();
  return {
    model: {
      ...model,
      reviewEpoch: (model.reviewEpoch ?? 0) + 1,
      conflict: {
        ...state,
        saving: false,
        failure: action.failure,
        review: null,
        staged: null,
        unavailable: action.failure.tag === "NotFound" ? deletedEdit(state.review) : undefined,
      },
    },
  };
};

const discardUnavailable = <A extends Reviewing, M>(
  model: A,
  ctx: PageContext,
  editor: Editor<A, M>,
): PageReturn<A, M> => {
  const target = model.conflict?.unavailable;
  if (
    target === undefined ||
    !matchesViewer(target, ctx) ||
    target.id !== editor.id ||
    target.kind !== editor.kind
  )
    return { model };
  return {
    model,
    commands: [
      apiCommand(
        editor.schema,
        "DiscardUnavailableEdit",
        LocalStore.pipe(
          Effect.flatMap((store) =>
            store.discard(
              { _tag: "Workspace", workspaceId: target.workspaceId },
              target.intentId,
              target.requestKey,
            ),
          ),
          Effect.match({
            onFailure: (error) =>
              editor.message({ _tag: "Read", review: null, failure: failureOf(error) }),
            onSuccess: () => editor.message({ _tag: "Retry" }),
          }),
        ),
      ),
    ],
  };
};

const updateReview = <A extends Reviewing, M>(
  model: A,
  action: ReviewAction,
  ctx: PageContext,
  editor: Editor<A, M>,
): PageReturn<A, M> => {
  const state = model.conflict;
  if (action._tag === "Read") {
    if (state?.saving === true) return { model };
    const incoming = action.unavailable ?? action.review;
    if (
      incoming !== null &&
      (!matchesViewer(incoming, ctx) || incoming.id !== editor.id || incoming.kind !== editor.kind)
    )
      return { model };
    return { model: { ...model, conflict: readState(state, action) } };
  }
  if (state === undefined) return { model };
  if (action._tag === "Discard") return discardUnavailable(model, ctx, editor);
  if (action._tag === "Retry")
    return { model: { ...model, reviewEpoch: (model.reviewEpoch ?? 0) + 1 } };
  const review = state.review;
  if (
    review === null ||
    !matchesViewer(review, ctx) ||
    review.id !== editor.id ||
    review.kind !== editor.kind
  )
    return { model };
  if (action._tag === "Settled") return settle(model, state, action, editor);
  if (state.saving) return { model };
  return changeReview(model, state, review, action, editor);
};

const changeReview = <A extends Reviewing, M>(
  model: A,
  state: ReviewState,
  review: EditReview,
  action: Extract<ReviewAction, { _tag: "Toggle" | "Choose" | "Stage" | "Submit" }>,
  editor: Editor<A, M>,
): PageReturn<A, M> => {
  switch (action._tag) {
    case "Toggle":
      return { model: { ...model, conflict: { ...state, later: !state.later } } };
    case "Choose":
      return {
        model: {
          ...model,
          conflict: {
            ...state,
            choices: { ...state.choices, [action.key]: action.latest },
            staged: null,
          },
        },
      };
    case "Stage": {
      if (!chosen(state, review)) return { model };
      const staged = EditConflicts.choose(
        review,
        Arr.filter(Rec.keys(state.choices), (key) => state.choices[key] === true),
      );
      return editor.stage({ ...model, conflict: { ...state, staged } }, staged);
    }
    case "Submit": {
      if (state.staged === null) return { model };
      const payload = editor.payload(state.staged);
      if (payload === undefined) return { model };
      const settled = (failure: Failure | null) =>
        editor.message({ _tag: "Settled", requestKey: review.requestKey, failure });
      return {
        model: { ...model, conflict: { ...state, saving: true } },
        commands: [
          apiCommand(
            editor.schema,
            "SubmitEditReview",
            LocalStore.pipe(
              Effect.flatMap((store) => EditConflicts.submit(store, review, payload)),
              Effect.match({
                onFailure: (error) => settled(failureOf(error)),
                onSuccess: () => settled(null),
              }),
            ),
          ),
        ],
      };
    }
  }
};

const denied = (state: ReviewState, ctx: PageContext) =>
  ctx.session._tag !== "SignedIn" ||
  (state.review !== null && !matchesViewer(state.review, ctx)) ||
  state.failure?.tag === "Forbidden" ||
  (state.unavailable !== undefined && !matchesViewer(state.unavailable, ctx)) ||
  state.failure?.tag === "Unauthorized";

export const EditReviewFlow = {
  denied,
  matchesViewer,
  chosen,
  subscriptions: reviewSubscriptions,
  update: updateReview,
};
