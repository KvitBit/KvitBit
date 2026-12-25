import { WorkspaceId, type WorkspaceSlug } from "@kvitbit/domain/contract";
import { describeError, type UiError } from "@kvitbit/ui-port/api";
import {
  EditConflicts,
  type Intent,
  isTemplateConflict,
  type LocalStoreService,
  type OutboxScope,
  type TemplateConflict,
  TemplateConflicts,
} from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { router } from "expo-router";
import { useCallback, useContext } from "react";
import { View } from "react-native";
import { type I18n, useI18n } from "../../i18n/i18n-provider";
import { navigate, openWorkspaceAccount, openWorkspaceSettings } from "../../navigation/routes";
import { useApi, useManualStoreRemote } from "../../runtime/api-runtime";
import { requestIntentReconciliationKey } from "../../runtime/request-intent";
import { SessionContext } from "../../session/session-context";
import { Button, Card, EmptyState, Screen, Text, useOverlay } from "../../ui";
import { useWorkspace } from "../../workspace/workspace-provider";
import { useEditorHandoff } from "../shared/editor-handoff-context";
import { forkFeatureEffect } from "../shared/ui-effect";
import {
  type EditReviewTarget,
  editReviewTarget,
  needsEditReview,
  type ReviewPath,
  reviewPath,
  reviewRoute,
  type SyncRowStatus,
  syncDetail,
  syncLabelKey,
  syncRowStatus,
} from "./sync-model";
import { useSyncIntents } from "./use-sync-intents";

const scopeOf = (intent: Intent): OutboxScope =>
  intent.scope._tag === "Account"
    ? { _tag: "Account" }
    : { _tag: "Workspace", workspaceId: WorkspaceId.make(intent.scope.workspaceId) };

const statusText = (status: SyncRowStatus, t: I18n["t"]): string => {
  switch (status) {
    case "sending":
      return t("common.state.sending");
    case "deferred":
      return t("common.state.waitingToSync");
    case "stale":
      return t("error.staleRevision.title");
    case "unconfirmed":
      return t(requestIntentReconciliationKey);
    case "signIn":
      return t("common.action.signIn");
    case "failed":
      return t("common.state.saveFailed");
  }
};

// The inbox lives outside the workspace stack (features/notifications INBOX_HREF).
const REVIEW_OPENERS: Readonly<Record<ReviewPath, (ws: WorkspaceSlug) => void>> = {
  settings: (ws) => openWorkspaceSettings({ ws }),
  webhooks: (ws) =>
    router.navigate({
      pathname: "/w/[ws]/settings/[section]",
      params: { ws, section: "webhooks" },
    }),
  accountAppearance: (ws) => openWorkspaceAccount({ ws, tab: "appearance" }),
  accountNotifications: (ws) => openWorkspaceAccount({ ws, tab: "notifications" }),
  inbox: () => router.push("/notifications"),
};

/** The plain Review target, or null when the intent has nowhere to lead. */
const plainReview = (intent: Intent, ws: WorkspaceSlug): (() => void) | null => {
  const route = reviewRoute({ intent, ws });
  if (route !== null) return () => navigate(route);
  const path = reviewPath(intent);
  return path === null ? null : () => REVIEW_OPENERS[path](ws);
};

/** Retry, Discard (always mounted, disabled while `InFlight`) and Review for one intent. */
function useIntentActions(intent: Intent, comparison: TemplateConflict | undefined) {
  const api = useApi();
  const overlay = useOverlay();
  const { t, text } = useI18n();
  const run = (call: (store: LocalStoreService) => Effect.Effect<void, unknown>) =>
    Effect.promise(() => api.store(call)).pipe(
      Effect.tap((result) =>
        Effect.sync(() => {
          if (result._tag === "Err") overlay.toast(text(describeError(result.error).text));
        }),
      ),
    );
  const scope = scopeOf(intent);
  const retry = () =>
    forkFeatureEffect(
      run((store) => store.resolve(scope, intent.id, comparison?.revision ?? null)),
    );
  const discard = () =>
    forkFeatureEffect(
      Effect.gen(function* () {
        const confirmed = yield* Effect.promise(() =>
          overlay.confirm({
            title: t("common.action.discard"),
            body: t("common.state.unsaved"),
            confirmLabel: t("common.action.discard"),
            cancelLabel: t("common.action.cancel"),
            destructive: true,
          }),
        );
        if (confirmed) yield* run((store) => store.discard(scope, intent.id, intent.requestKey));
      }),
    );
  return { retry, discard };
}

interface EditReviewSteps {
  readonly api: ReturnType<typeof useApi>;
  readonly intent: Intent;
  readonly signedIn: string | null;
  readonly fail: (error: UiError) => void;
  readonly open: (requestKey: string) => void;
  readonly reload: () => void;
}

// The review must belong to this user and this intent; otherwise the list is out of date.
const readEditReview = Effect.fn("Sync.readEditReview")(function* (
  steps: EditReviewSteps,
  { kind, workspaceId, target }: EditReviewTarget,
) {
  const result = yield* Effect.promise(() =>
    steps.api.store((store) => EditConflicts.read(store, workspaceId, kind, target)),
  );
  if (result._tag === "Err") return steps.fail(result.error);
  const review = result.value;
  const ours = review?.userId === steps.signedIn && review?.intentId === steps.intent.id;
  return review !== null && ours ? steps.open(review.requestKey) : steps.reload();
});

/** Opens the field-by-field review for a Stale contact or draft edit, as the editor expects. */
function useEditReviewOpen(intent: Intent, ws: WorkspaceSlug, reload: () => void) {
  const api = useApi();
  const overlay = useOverlay();
  const handoff = useEditorHandoff();
  const { text } = useI18n();
  const session = useContext(SessionContext)?.state;
  const steps: EditReviewSteps = {
    api,
    intent,
    signedIn: session?.status === "signed-in" ? session.user.id : null,
    fail: (error) => overlay.toast(text(describeError(error).text)),
    open: (requestKey) => {
      handoff.requestReview(requestKey);
      Option.map(Option.fromNullOr(reviewRoute({ intent, ws })), navigate);
    },
    reload,
  };
  return () =>
    Option.map(editReviewTarget(intent), (target) =>
      forkFeatureEffect(readEditReview(steps, target)),
    );
}

function TemplateComparison({ comparison }: { readonly comparison: TemplateConflict }) {
  const { t } = useI18n();
  return (
    <View className="gap-1">
      <Text variant="bodyMedium">
        {t("templates.conflict.current")} · {comparison.revision}
      </Text>
      <Text>{comparison.current}</Text>
      <Text variant="bodyMedium">{t("templates.conflict.attempted")}</Text>
      <Text>{comparison.attempted ?? t("templates.schedule.detach")}</Text>
    </View>
  );
}

interface RowProps {
  readonly intent: Intent;
  readonly awaited: ReadonlySet<string>;
  readonly ws: WorkspaceSlug;
  readonly reload: () => void;
  readonly comparison?: TemplateConflict | undefined;
}

function SyncRow({ intent, awaited, ws, reload, comparison }: RowProps) {
  const { t } = useI18n();
  const { retry, discard } = useIntentActions(intent, comparison);
  const openEditReview = useEditReviewOpen(intent, ws, reload);
  const review = needsEditReview(intent) ? openEditReview : plainReview(intent, ws);
  const detail = syncDetail(intent);
  const canRetry = intent.state._tag === "Blocked" || comparison?.canRetry === true;
  return (
    <Card>
      <View className="gap-1" testID={`sync-row-${intent.id}`}>
        <Text variant="titleSmall">
          {detail === null ? t(syncLabelKey(intent)) : `${t(syncLabelKey(intent))} · ${detail}`}
        </Text>
        <Text variant="bodyMedium" color="onSurfaceVariant">
          {statusText(syncRowStatus({ intent, awaited }), t)}
        </Text>
        {comparison !== undefined && <TemplateComparison comparison={comparison} />}
        <View className="flex-row flex-wrap">
          {review !== null && (
            <Button kind="text" label={t("mobile.sync.review")} onPress={review} />
          )}
          {canRetry && <Button kind="text" label={t("common.action.retry")} onPress={retry} />}
          <Button
            kind="text"
            label={t("common.action.discard")}
            disabled={intent.state._tag === "InFlight"}
            onPress={discard}
            testID={`sync-discard-${intent.id}`}
          />
        </View>
      </View>
    </Card>
  );
}

function TemplateConflictRow(props: RowProps & { readonly workspaceId: WorkspaceId }) {
  const { workspaceId } = props;
  const read = useCallback(
    (store: LocalStoreService) => TemplateConflicts.read(store, workspaceId),
    [workspaceId],
  );
  const { state } = useManualStoreRemote(read);
  const comparison =
    state._tag === "Ready" ? TemplateConflicts.compare(props.intent, state.value) : undefined;
  return <SyncRow {...props} comparison={comparison} />;
}

/** The single list of deferred and attention intents (ADR-0018 L3). */
export function SyncScreen() {
  const { workspace } = useWorkspace();
  const { t } = useI18n();
  const { ready, value, reload } = useSyncIntents(workspace.id);
  return (
    <Screen title={t("mobile.sync.title")} back="compact-only" maxWidth="default">
      {ready && value.intents.length === 0 && <EmptyState title={t("mobile.sync.empty")} />}
      {Arr.map(value.intents, (intent) => {
        const props = { intent, awaited: value.awaited, ws: workspace.slug, reload };
        return isTemplateConflict(intent) ? (
          <TemplateConflictRow key={intent.id} {...props} workspaceId={workspace.id} />
        ) : (
          <SyncRow key={intent.id} {...props} />
        );
      })}
    </Screen>
  );
}
