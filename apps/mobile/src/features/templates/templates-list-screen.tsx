import type { TemplateId, TemplateView } from "@kvitbit/domain/contract";
import { Remote } from "@kvitbit/ui-port/api";
import { formatDate } from "@kvitbit/ui-port/format";
import type { LocalStoreService } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import CalendarClock from "lucide-react-native/icons/calendar-clock";
import FileText from "lucide-react-native/icons/file-text";
import Plus from "lucide-react-native/icons/plus";
import { useCallback, useMemo, useState } from "react";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { navigate } from "../../navigation/routes";
import { useScopedStoreRemote } from "../../runtime/api-runtime";
import {
  Badge,
  type BadgeTone,
  type Choice,
  EmptyState,
  IconButton,
  ListRow,
  ListSkeleton,
  RemoteView,
  Screen,
  Section,
  SegmentedChoice,
} from "../../ui";
import { useWorkspace } from "../../workspace/workspace-provider";
import { PendingWrites } from "../shared/pending-writes";
import {
  cadenceParts,
  decodeTemplate,
  filterTemplates,
  type ScheduleState,
  scheduleStateOf,
  type TemplateFilter,
  type TemplateViewData,
} from "./model";

const scheduleTone = (state: ScheduleState): BadgeTone => {
  switch (state) {
    case "active":
      return "success";
    case "paused":
      return "warning";
    case "ended":
      return "neutral";
    case "none":
      return "draft";
  }
};

const decodeListItem = (raw: TemplateView): ReadonlyArray<TemplateViewData> => {
  const template = decodeTemplate(raw);
  return template === null ? [] : [template];
};

function TemplateBadge({ template }: { readonly template: TemplateViewData }) {
  const { t, local } = useI18n();
  if (template.archived) return <Badge label={t("enum.badge.archived")} tone="neutral" />;
  const state = scheduleStateOf(template.schedule);
  if (state === "none") {
    return (
      <Badge
        label={local({
          cs: "Šablona",
          en: "Template",
          pl: "Szablon",
          sk: "Šablóna",
          uk: "Шаблон",
          vi: "Mẫu",
        })}
        tone="draft"
      />
    );
  }
  return <Badge label={t(`enum.scheduleState.${state}`)} tone={scheduleTone(state)} />;
}

function TemplateRow({
  template,
  onOpen,
}: {
  readonly template: TemplateViewData;
  readonly onOpen: (id: TemplateId) => void;
}) {
  const { t, locale } = useI18n();
  const { schedule } = template;
  const meta = [t(`enum.documentKind.${template.kind}`)];
  if (template.currency !== null) meta.push(template.currency);
  if (schedule !== null) {
    const { unit, count } = cadenceParts(schedule.every);
    meta.push(`${count}× ${t(`enum.cadenceUnit.${unit}`)}`);
    if (schedule.nextOccurrence !== null) {
      meta.push(
        t("templates.list.nextRun", {
          date: formatDate({ locale, date: schedule.nextOccurrence }),
        }),
      );
    }
  }

  return (
    <ListRow
      testID={`template-row-${template.id}`}
      leading={schedule !== null ? CalendarClock : FileText}
      title={template.name}
      subtitle={Arr.join(meta, " · ")}
      badge={<TemplateBadge template={template} />}
      onPress={() => onOpen(template.id)}
    />
  );
}

function TemplateListResults(props: {
  readonly items: ReadonlyArray<TemplateView>;
  readonly filter: TemplateFilter;
  readonly onNew: () => void;
  readonly onOpen: (id: TemplateId) => void;
  readonly onClearFilter: () => void;
}) {
  const { t } = useI18n();
  const all = Arr.flatMap(props.items, decodeListItem);
  if (all.length === 0) {
    return (
      <EmptyState
        title={t("templates.list.empty.title")}
        body={t("templates.list.empty.body")}
        action={{ label: t("templates.list.empty.cta"), onPress: props.onNew }}
      />
    );
  }

  const visible = filterTemplates(all, props.filter);
  if (visible.length === 0) {
    return (
      <EmptyState
        title={t("common.state.noMatches")}
        action={{ label: t("common.action.clearFilters"), onPress: props.onClearFilter }}
      />
    );
  }

  return (
    <Section>
      {Arr.map(visible, (template) => (
        <TemplateRow key={template.id} template={template} onOpen={props.onOpen} />
      ))}
    </Section>
  );
}

export function TemplatesListScreen() {
  const { workspace } = useWorkspace();
  const { t, local } = useI18n();
  const [filter, setFilter] = useState<TemplateFilter>("all");

  const remote = useScopedStoreRemote({
    call: useCallback(
      (store: LocalStoreService) => store.lookup({ kind: "templates", workspaceId: workspace.id }),
      [workspace.id],
    ),
    workspaceId: workspace.id,
    collections: [],
  });

  const openNew = useCallback(() => {
    navigate({ _tag: "Template", ws: workspace.slug, id: "new", tab: "template" });
  }, [workspace.slug]);

  const openDetail = useCallback(
    (id: TemplateId) => {
      navigate({ _tag: "Template", ws: workspace.slug, id, tab: "template" });
    },
    [workspace.slug],
  );

  const filterChoices: ReadonlyArray<Choice<TemplateFilter>> = useMemo(
    () => [
      { value: "all", label: t("common.state.all") },
      { value: "active", label: t("enum.scheduleState.active") },
      { value: "paused", label: t("enum.scheduleState.paused") },
      {
        value: "one_off",
        label: local({
          cs: "Jednorázové",
          en: "One-off",
          pl: "Jednorazowe",
          sk: "Jednorazové",
          uk: "Разові",
          vi: "Một lần",
        }),
      },
    ],
    [local, t],
  );

  return (
    <Screen
      title={t("templates.list.title")}
      back="compact-only"
      onRefresh={remote.reload}
      refreshing={Remote.isBusy(remote.state)}
      actions={<IconButton icon={Plus} label={t("templates.list.new")} onPress={openNew} />}
    >
      <View className="gap-2">
        <SegmentedChoice value={filter} choices={filterChoices} onChange={setFilter} />
      </View>

      <PendingWrites workspaceId={workspace.id} />
      <RemoteView
        state={remote.state}
        onRetry={remote.reload}
        loading={<ListSkeleton rows={4} label={t("common.state.loading")} />}
      >
        {(items) => (
          <TemplateListResults
            items={items}
            filter={filter}
            onNew={openNew}
            onOpen={openDetail}
            onClearFilter={() => setFilter("all")}
          />
        )}
      </RemoteView>
    </Screen>
  );
}
