import type { RecurringRunView, WorkspaceSlug } from "@kvitbit/domain/contract";
import type { Remote } from "@kvitbit/ui-port/api";
import { formatDate, formatDateTime } from "@kvitbit/ui-port/format";
import * as Arr from "effect/Array";
import RefreshCw from "lucide-react-native/icons/refresh-cw";
import { useI18n } from "../../i18n/i18n-provider";
import { navigate } from "../../navigation/routes";
import {
  Badge,
  type BadgeTone,
  EmptyState,
  IconButton,
  ListRow,
  ListSkeleton,
  RemoteView,
  Section,
} from "../../ui";

const runTones = {
  issued: "success",
  failed: "danger",
  skipped_missed: "warning",
} satisfies Record<RecurringRunView["outcome"], BadgeTone>;

function TemplateRunRow({
  run,
  workspaceSlug,
}: {
  readonly run: RecurringRunView;
  readonly workspaceSlug: WorkspaceSlug;
}) {
  const { locale, t } = useI18n();
  const doc = run.document;
  let subtitle = formatDateTime({ locale, instant: run.at });
  if (doc !== null) {
    subtitle = t("templates.runs.issued", { number: doc.number });
  } else if (run.failure !== null) {
    subtitle = t("templates.runs.failed", { reason: run.failure });
  }
  return (
    <ListRow
      title={formatDate({ locale, date: run.occurrence })}
      subtitle={subtitle}
      badge={
        <Badge label={t(`enum.scheduleRunOutcome.${run.outcome}`)} tone={runTones[run.outcome]} />
      }
      {...(doc !== null
        ? {
            onPress: () =>
              navigate({ _tag: "Document", ws: workspaceSlug, id: doc.id, tab: "preview" }),
          }
        : {})}
    />
  );
}

function TemplateRunResults({
  items,
  reload,
  workspaceSlug,
}: {
  readonly items: ReadonlyArray<RecurringRunView>;
  readonly reload: () => void;
  readonly workspaceSlug: WorkspaceSlug;
}) {
  const { t } = useI18n();
  if (items.length === 0) return <EmptyState title={t("templates.runs.empty")} />;
  return (
    <Section
      title={t("templates.runs.title")}
      action={<IconButton icon={RefreshCw} label={t("common.action.refresh")} onPress={reload} />}
    >
      {Arr.map(items, (run) => (
        <TemplateRunRow
          key={`${run.occurrence}-${run.at}`}
          run={run}
          workspaceSlug={workspaceSlug}
        />
      ))}
    </Section>
  );
}

export function TemplateRuns({
  state,
  reload,
  workspaceSlug,
}: {
  readonly state: Remote<{ readonly items: ReadonlyArray<RecurringRunView> }>;
  readonly reload: () => void;
  readonly workspaceSlug: WorkspaceSlug;
}) {
  return (
    <RemoteView
      state={state}
      onRetry={reload}
      loading={<ListSkeleton rows={3} showLeading={false} />}
      cachedNotice={true}
    >
      {(page) => (
        <TemplateRunResults items={page.items} reload={reload} workspaceSlug={workspaceSlug} />
      )}
    </RemoteView>
  );
}
