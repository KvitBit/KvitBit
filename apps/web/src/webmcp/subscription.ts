import { Subscription } from "@effect/ui";
import { ViewModels } from "@kvitbit/ui-port";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import type { PageContext } from "../app/page";
import { type BrowserTools, detectModelContext } from "./context";
import type { ToolLockRegistry } from "./register";

export const webMcpSubscriptions = ({
  browser,
  locks,
  page,
}: {
  readonly browser: BrowserTools | undefined;
  readonly locks?: ToolLockRegistry;
  readonly page: PageContext;
}) => {
  const context = detectModelContext(globalThis.document);
  if (browser === undefined || context === undefined) return [];
  const sessionLocks = locks ?? browser.locks;
  const workspace = page.session._tag === "SignedIn" ? page.workspace : null;
  return [
    Subscription.make(
      "webmcp",
      [
        page.route._tag,
        page.locale,
        page.session._tag,
        page.session._tag === "SignedIn" ? page.session.user.id : null,
        workspace?.id ?? null,
        workspace?.slug ?? null,
        workspace !== null &&
          !workspace.closed &&
          ViewModels.roleCan(workspace.role, "document.draft"),
      ] as const,
      ([route, locale, , , workspaceId, workspaceSlug, canDraft]) =>
        Stream.fromEffect(
          Effect.tryPromise({
            try: () => import("./tools"),
            catch: () => "webmcp-load-failed" as const,
          }).pipe(
            Effect.flatMap(({ mountTools }) =>
              mountTools({
                context,
                run: browser.run,
                locks: sessionLocks,
                page: { route, locale, workspaceId, workspaceSlug, canDraft },
                navigation: browser.navigation,
              }),
            ),
          ),
        ).pipe(
          Stream.drain,
          Stream.catchCause((cause) =>
            Stream.fromEffectDrain(Effect.logWarning("WebMCP tools stopped", cause)),
          ),
        ),
    ),
  ];
};
