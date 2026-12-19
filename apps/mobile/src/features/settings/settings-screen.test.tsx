import { describe, expect, test } from "bun:test";
import {
  Locale,
  WorkspaceId,
  WorkspaceSlug,
  type WorkspaceSummary,
} from "@kvitbit/domain/contract";
import { translator } from "@kvitbit/ui-port/i18n";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import type { Href } from "expo-router";
import type { ReactElement } from "react";
import { ApiProvider } from "../../runtime/api-provider-view";
import { SessionProvider } from "../../session/session-provider";
import { backButtonsAt } from "../../testing/back-buttons";
import { findAll, hostTree } from "../../testing/element-tree";
import { expoRouterStandIn, installExpoRouterStandIn } from "../../testing/expo-router-stand-in";
import { TestProviders } from "../../testing/providers";
import { WorkspaceProvider } from "../../workspace/workspace-provider";

const navigated: Href[] = [];
installExpoRouterStandIn(() => {
  const standIn = expoRouterStandIn();
  return {
    ...standIn,
    router: {
      ...standIn.router,
      navigate: (href: Href) => {
        navigated.push(href);
      },
    },
  };
});

const { SettingsIndexScreen, SettingsScreen } = await import("./settings-screen");
const { default: WorkspaceSettingsIndexRoute } = await import("../../../app/w/[ws]/settings/index");

const workspace: WorkspaceSummary = {
  id: WorkspaceId.make("01937c7a-0000-7000-8000-769446044ae9"),
  slug: WorkspaceSlug.make("acme"),
  name: "Acme s.r.o.",
  role: "owner",
  memberCount: 2,
  taxRegime: "vat_payer",
  closed: false,
};

const within = (node: ReactElement) => (
  <TestProviders locale="en">
    <SessionProvider origin="http://localhost">
      <WorkspaceProvider workspace={workspace} workspaces={[workspace]} reload={() => undefined}>
        <ApiProvider token={null} origin="http://localhost">
          {node}
        </ApiProvider>
      </WorkspaceProvider>
    </SessionProvider>
  </TestProviders>
);

describe("Settings navigation screens", () => {
  test("Settings index route renders SettingsIndexScreen with section links", () => {
    navigated.length = 0;
    const tree = hostTree(<WorkspaceSettingsIndexRoute />, within);
    const issuingEntityRow = Option.getOrUndefined(
      Arr.findFirst(
        findAll<{ testID?: string; onPress?: () => void }>(tree, "Pressable"),
        (el) => el.props.testID === "settings-nav-issuingEntity",
      ),
    );
    expect(issuingEntityRow).toBeDefined();
    issuingEntityRow?.props.onPress?.();
    expect(navigated).toEqual(["/w/acme/settings/issuing-entity"]);
  });

  test("SettingsIndexScreen hides Back on wide windows and shows it on compact windows", () => {
    expect(backButtonsAt(900, <SettingsIndexScreen />, within)).toBe(0);
    expect(backButtonsAt(390, <SettingsIndexScreen />, within)).toBe(1);
  });

  test("SettingsScreen always keeps Back on both wide and compact windows", () => {
    expect(backButtonsAt(900, <SettingsScreen sectionParam="issuing-entity" />, within)).toBe(1);
    expect(backButtonsAt(390, <SettingsScreen sectionParam="issuing-entity" />, within)).toBe(1);
  });

  test("hoisted settings section titles match SettingsScreen titles in every locale", () => {
    for (const locale of Locale.literals) {
      const { t } = translator(locale);
      expect(t("settings.bankAccounts.title")).toBe(t("settings.nav.bankAccounts"));
      expect(t("settings.apiKeys.title")).toBe(t("settings.nav.apiKeys"));
    }
  });
});
