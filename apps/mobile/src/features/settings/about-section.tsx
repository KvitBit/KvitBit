import { formatDateTime } from "@kvitbit/ui-port/format";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import { useEffect, useState } from "react";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { type PasskeyAvailability, passkeyBridge } from "../../platform/passkeys/passkey-bridge";
import { Card, Section, Text } from "../../ui";
import { forkFeatureEffect } from "../ui-effect";
import { type AppAboutInfo, collectAppAboutInfo } from "./about-info";

interface AboutRow {
  readonly id: string;
  readonly label: string;
  readonly value: string;
}

const formatUpdateValue = (
  info: AppAboutInfo,
  labels: { readonly embedded: string; readonly ota: string },
): string => {
  if (info.updateKind === "web") return "Web / PWA";
  const kind = info.updateKind === "ota" ? labels.ota : labels.embedded;
  return info.updateId === null ? kind : `${kind} · ${info.updateId}`;
};

const formatVersionText = (info: AppAboutInfo, unknown: string): string => {
  if (info.version === null) return unknown;
  return info.buildNumber === null ? info.version : `${info.version} (${info.buildNumber})`;
};

const formatPasskeyText = (
  passkeyStatus: PasskeyAvailability | null,
  { t, local }: ReturnType<typeof useI18n>,
): string => {
  if (passkeyStatus === null) return t("settings.about.unknown");
  if (passkeyStatus === "hybrid_only")
    return local({
      cs: "Přes jiné zařízení",
      en: "Via another device",
      pl: "Przez inne urządzenie",
      sk: "Cez iné zariadenie",
      uk: "Через інший пристрій",
      vi: "Qua thiết bị khác",
    });
  return passkeyStatus === "available"
    ? t("settings.about.passkeysAvailable")
    : t("settings.about.passkeysUnavailable");
};

const optionalRow = (id: string, label: string, value: string | null): AboutRow | null =>
  value === null ? null : { id, label, value };

const isRow = (row: AboutRow | null): row is AboutRow => row !== null;

const buildAboutRows = (
  info: AppAboutInfo,
  passkeyStatus: PasskeyAvailability | null,
  i18n: ReturnType<typeof useI18n>,
): ReadonlyArray<AboutRow> => {
  const { t } = i18n;
  const unknown = t("settings.about.unknown");
  const updateValue =
    info.updateKind === null && info.updateId === null
      ? null
      : formatUpdateValue(info, {
          embedded: t("settings.about.updateEmbedded"),
          ota: t("settings.about.updateOta"),
        });

  return Arr.filter(
    [
      { id: "app", label: t("settings.about.app"), value: info.appName },
      {
        id: "version",
        label: t("settings.about.version"),
        value: formatVersionText(info, unknown),
      },
      { id: "platform", label: t("settings.about.platform"), value: info.platform },
      {
        id: "environment",
        label: t("settings.about.environment"),
        value:
          info.environment === "development"
            ? t("settings.about.envDevelopment")
            : t("settings.about.envProduction"),
      },
      { id: "apiOrigin", label: t("settings.about.apiOrigin"), value: info.apiOrigin },
      {
        id: "passkeys",
        label: t("settings.about.passkeys"),
        value: formatPasskeyText(passkeyStatus, i18n),
      },
      optionalRow("packageId", t("settings.about.packageId"), info.packageId),
      optionalRow("installer", t("settings.about.installer"), info.installer),
      optionalRow("runtimeVersion", t("settings.about.runtimeVersion"), info.runtimeVersion),
      optionalRow("update", t("settings.about.update"), updateValue),
      optionalRow(
        "updateDate",
        t("settings.about.updateDate"),
        info.updateCreatedAt === null
          ? null
          : formatDateTime({ locale: i18n.locale, instant: info.updateCreatedAt }),
      ),
    ],
    isRow,
  );
};

/** Settings -> About: displays app, build, platform, OTA update, and passkey diagnostics. */
export function AboutSection(props: { readonly info?: AppAboutInfo } = {}) {
  const i18n = useI18n();
  const [info] = useState(() => props.info ?? collectAppAboutInfo());
  const [passkeyStatus, setPasskeyStatus] = useState<PasskeyAvailability | null>(null);

  useEffect(() => {
    let active = true;
    forkFeatureEffect(
      Effect.promise(() => passkeyBridge.availability()).pipe(
        Effect.tap((availability) =>
          Effect.sync(() => {
            if (active) setPasskeyStatus(availability);
          }),
        ),
        Effect.catchCause(() => Effect.void),
      ),
    );
    return () => {
      active = false;
    };
  }, []);

  const rows = buildAboutRows(info, passkeyStatus, i18n);

  return (
    <Section title={i18n.t("settings.about.title")}>
      <Card>
        <View className="gap-3">
          {Arr.map(rows, (row) => (
            <View key={row.id} testID={`about-row-${row.id}`} className="gap-0.5">
              <Text variant="meta" color="onSurfaceVariant">
                {row.label}
              </Text>
              <Text variant="bodyMedium" selectable>
                {row.value}
              </Text>
            </View>
          ))}
        </View>
      </Card>
    </Section>
  );
}
