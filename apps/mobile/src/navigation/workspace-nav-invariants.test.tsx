import { describe, expect, mock, test } from "bun:test";
import { WorkspaceId, WorkspaceSlug, type WorkspaceSummary } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Predicate from "effect/Predicate";
import type { ReactElement } from "react";
import { SessionProvider } from "../session/session-provider";
import { backButtonsAt } from "../testing/back-buttons";
import { allText, hostTree } from "../testing/element-tree";
import { expoRouterStandIn } from "../testing/expo-router-stand-in";
import { TestProviders } from "../testing/providers";
import { Screen, Text } from "../ui";
import { WorkspaceProvider } from "../workspace/workspace-provider";

mock.module("expo-router", () => expoRouterStandIn());

const baseWorkspace: WorkspaceSummary = {
  id: WorkspaceId.make("01937c7a-0000-7000-8000-769446044ae9"),
  slug: WorkspaceSlug.make("acme"),
  name: "Acme s.r.o.",
  role: "owner",
  memberCount: 2,
  taxRegime: "vat_payer",
  closed: false,
};

const wrap =
  (closed: boolean) =>
  (node: ReactElement): ReactElement => {
    const ws = { ...baseWorkspace, closed };
    return (
      <TestProviders locale="en">
        <SessionProvider origin="http://localhost">
          <WorkspaceProvider workspace={ws} workspaces={[ws]} reload={() => undefined}>
            {node}
          </WorkspaceProvider>
        </SessionProvider>
      </TestProviders>
    );
  };

describe("workspace navigation and shell invariants", () => {
  test("every TabRootStack layout under app/w/[ws] has an index.tsx entry screen", async () => {
    const stackRoutes = [
      ["account", () => import("../../app/w/[ws]/account/index")],
      ["bank-movements", () => import("../../app/w/[ws]/bank-movements/index")],
      ["contacts", () => import("../../app/w/[ws]/contacts/index")],
      ["documents", () => import("../../app/w/[ws]/documents/index")],
      ["expenses", () => import("../../app/w/[ws]/expenses/index")],
      ["settings", () => import("../../app/w/[ws]/settings/index")],
      ["templates", () => import("../../app/w/[ws]/templates/index")],
    ] as const;
    const loaded = await Promise.all(
      Arr.map(
        stackRoutes,
        async ([name, load]) => [name, Predicate.isFunction((await load()).default)] as const,
      ),
    );
    expect(loaded).toEqual([
      ["account", true],
      ["bank-movements", true],
      ["contacts", true],
      ["documents", true],
      ["expenses", true],
      ["settings", true],
      ["templates", true],
    ]);
  });

  test("Screen back='compact-only' shows Back on compact windows and hides it on wide windows", () => {
    const screen = (
      <Screen title="Index" back="compact-only">
        <Text>Body</Text>
      </Screen>
    );
    expect(backButtonsAt(390, screen, wrap(false))).toBe(1);
    expect(backButtonsAt(900, screen, wrap(false))).toBe(0);
  });

  test("Screen automatically renders the closed-workspace warning banner inside a closed workspace", () => {
    const screen = (
      <Screen title="Workspace screen">
        <Text>Content</Text>
      </Screen>
    );
    expect(allText(hostTree(screen, wrap(true)))).toContain(
      "This workspace is closed. Everything is read only.",
    );
    expect(allText(hostTree(screen, wrap(false)))).not.toContain(
      "This workspace is closed. Everything is read only.",
    );
  });
});
