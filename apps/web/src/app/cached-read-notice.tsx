/** @jsxImportSource @kvitbit/effect-ui-jsx */
import type { Locale } from "@kvitbit/domain/contract";
import { Format, I18n } from "@kvitbit/ui-port";
import { snapshotTime } from "@kvitbit/ui-port/local";
import * as DateTime from "effect/DateTime";
import type { Markup } from "../ui/html";
import { Banner } from "../ui/kit";

/** Marks a response restored from the workspace's server-confirmed view cache. */
export const CachedReadNotice = (o: {
  readonly locale: Locale;
  readonly value?: unknown;
  readonly confirmedAt?: number | null;
}): Markup | ReadonlyArray<Markup> => {
  const confirmedAt = o.confirmedAt ?? snapshotTime(o.value);
  if (confirmedAt === undefined) return [];
  const text = I18n.translator(o.locale).t("common.state.lastConfirmedAt", {
    time: Format.formatDateTime({
      locale: o.locale,
      instant: DateTime.toDateUtc(DateTime.makeUnsafe(confirmedAt)),
    }),
  });
  return <Banner tone="info" text={text} />;
};
