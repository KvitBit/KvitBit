/**
 * Shared subgrid notification matrix (Workspace overrides and Account preferences): keeps the
 * topic column and every channel column aligned across both Operational and Business groups, and
 * pins every row's topic label and checkboxes to the same top baseline.
 */
import type { AlertTopic, NotificationChannel } from "@kvitbit/domain/contract";
import { ViewModels } from "@kvitbit/ui-port";
import * as Arr from "effect/Array";
import { textOf, type translator } from "../../app/i18n";
import type { Markup } from "../../ui/html";

type T = ReturnType<typeof translator>;

export interface NotificationMatrixRow {
  readonly topic: AlertTopic;
  readonly label: Parameters<typeof textOf>[1];
}

export interface NotificationMatrixGroup {
  readonly id: string;
  readonly heading: string;
  readonly topics: ReadonlyArray<AlertTopic>;
}

const notificationMatrixGroups = (t: T): ReadonlyArray<NotificationMatrixGroup> => [
  {
    id: "operational",
    heading: t.t("account.notifications.group.operational"),
    topics: ViewModels.OPERATIONAL_ALERT_TOPICS,
  },
  {
    id: "business",
    heading: t.t("account.notifications.group.business"),
    topics: ViewModels.BUSINESS_ALERT_TOPICS,
  },
];

const colHeader = (label: string): Markup => (
  <th
    use={(builder) =>
      builder.class("whitespace-nowrap px-3 py-2 text-left font-medium").attr("scope", "col")
    }
  >
    {label}
  </th>
);

const groupHeader = (heading: string, span: number): Markup => (
  <tr class="col-span-full border-b border-outline-variant bg-surface-container-low/60">
    <th
      use={(builder) =>
        builder
          .class("block px-3 py-2 text-left text-xs font-semibold text-on-surface-variant")
          .attr("scope", "rowgroup")
          .attr("colspan", String(span))
      }
    >
      {heading}
    </th>
  </tr>
);

export const NotificationMatrix = <Row extends NotificationMatrixRow>({
  label,
  topicHeader,
  channels,
  rows,
  renderCell,
  t,
}: {
  readonly label: string;
  readonly topicHeader: string;
  readonly channels: ReadonlyArray<NotificationChannel>;
  readonly rows: ReadonlyArray<Row>;
  readonly renderCell: (row: Row, index: number) => Markup | "";
  readonly t: T;
}): Markup => (
  <div class="overflow-x-auto rounded-panel border border-outline-variant bg-surface-container-lowest">
    <table class="kb-notif-matrix border-collapse text-xs" data-cols={String(channels.length)}>
      <caption class="sr-only">{label}</caption>
      <thead class="kb-notif-matrix-group">
        <tr class="kb-notif-matrix-head border-b border-outline-variant bg-surface-container-low text-left text-xs font-medium text-on-surface-variant">
          {colHeader(topicHeader)}
          {Arr.map(channels, (channel) => colHeader(textOf(t, ViewModels.channelLabel(channel))))}
        </tr>
      </thead>
      {Arr.map(notificationMatrixGroups(t), (group) => {
        const groupRows = Arr.filter(rows, (r) => group.topics.includes(r.topic));
        return (
          <tbody
            key={group.id}
            class="kb-notif-matrix-group border-b border-outline-variant last:border-b-0"
          >
            {groupHeader(group.heading, channels.length + 1)}
            {Arr.map(groupRows, (row) => (
              <tr
                key={row.topic}
                class="kb-notif-matrix-row items-start border-b border-outline-variant last:border-b-0 hover:bg-surface-container-low"
              >
                <th
                  use={(builder) =>
                    builder
                      .class("px-3 py-2 text-left font-normal text-on-surface")
                      .attr("scope", "row")
                  }
                >
                  <span class="block py-3.5 md:py-2">{textOf(t, row.label)}</span>
                </th>
                {Arr.map(channels, (_channel, index) => (
                  <td class="px-3 py-2 align-top">{renderCell(row, index)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        );
      })}
    </table>
  </div>
);
