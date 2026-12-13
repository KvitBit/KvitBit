import { formatDateTime } from "@kvitbit/ui-port/format";
import { snapshotTime } from "@kvitbit/ui-port/local";
import * as DateTime from "effect/DateTime";
import { useI18n } from "../i18n/i18n-provider";
import { Banner } from "./surface";

/** Identifies a server-confirmed reply that the online facade served from its local snapshot. */
export function CachedReadNotice({ value }: { readonly value: unknown }) {
  const { locale, t } = useI18n();
  const at = snapshotTime(value);
  if (at === undefined) return null;
  return (
    <Banner
      tone="info"
      text={t("common.state.lastConfirmedAt", {
        time: formatDateTime({ locale, instant: DateTime.toDateUtc(DateTime.makeUnsafe(at)) }),
      })}
    />
  );
}
