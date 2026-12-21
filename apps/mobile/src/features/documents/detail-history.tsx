import type { AuditEntry } from "@kvitbit/domain/contract";
import { formatDateTime } from "@kvitbit/ui-port/format";
import * as Arr from "effect/Array";
import type { I18n } from "../../i18n/i18n-context";
import { Card, EmptyState, ListRow, ListSkeleton, RemoteView, Section } from "../../ui";
import type { DetailRemotes } from "./detail-remotes";

export function DetailHistory({
  i18n,
  historyRemote,
}: {
  readonly i18n: I18n;
  readonly historyRemote: DetailRemotes["historyRemote"];
}) {
  const { t } = i18n;
  return (
    <Section title={t("documents.history.title")}>
      <RemoteView
        state={historyRemote.state}
        onRetry={historyRemote.reload}
        loading={<ListSkeleton rows={3} showLeading={false} label={t("common.state.loading")} />}
        cachedNotice={true}
      >
        {(entries) =>
          entries.length === 0 ? (
            <EmptyState title={t("documents.history.empty")} />
          ) : (
            <Card density="list">
              {Arr.map(entries, (entry) => (
                <HistoryRow key={entry.id} entry={entry} i18n={i18n} />
              ))}
            </Card>
          )
        }
      </RemoteView>
    </Section>
  );
}

function HistoryRow({
  entry,
  i18n: { t, locale },
}: {
  readonly entry: AuditEntry;
  readonly i18n: I18n;
}) {
  const actorText = formatActorText(entry.actor, t);
  const changesText = Arr.join(
    Arr.map(entry.changes, (c) =>
      c.redacted === true
        ? c.path
        : t("documents.history.changed", {
            field: c.path,
            before: String(c.before ?? "—"),
            after: String(c.after ?? "—"),
          }),
    ),
    "; ",
  );
  const parts = Arr.filter(
    [
      formatDateTime({ locale, instant: entry.at }),
      actorText,
      entry.reason !== null ? t("documents.history.unlockReason", { reason: entry.reason }) : null,
      changesText !== "" ? changesText : null,
    ],
    (part): part is string => part !== null && part !== "",
  );
  return <ListRow title={entry.action} subtitle={Arr.join(parts, " · ")} />;
}

function formatActorText(actor: AuditEntry["actor"], t: I18n["t"]): string {
  if (actor._tag === "System") return t("documents.history.bySystem");
  if (actor.client !== null) {
    return t("documents.history.via", {
      name: actor.userId,
      client: actor.client.name,
    });
  }
  return actor.userId;
}
