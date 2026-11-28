import { Subscription } from "@effect/ui";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import type { PageContext } from "../app/page";
import { detectModelContext, type RunTool } from "./context";

export const webMcpSubscriptions = ({
  run,
  page,
}: {
  run: RunTool | undefined;
  page: PageContext;
}) => {
  const context = detectModelContext(globalThis.document);
  if (run === undefined || context === undefined) return [];
  const workspace = page.session._tag === "SignedIn" ? page.workspace : null;
  return [
    Subscription.make(
      "webmcp",
      [
        page.path,
        page.route._tag,
        page.locale,
        page.session._tag,
        page.session._tag === "SignedIn" ? page.session.user.id : null,
        workspace?.id ?? null,
        workspace?.slug ?? null,
      ] as const,
      ([, route, locale, , , workspaceId, workspaceSlug]) =>
        Stream.fromEffect(
          Effect.tryPromise({
            try: () => import("./tools"),
            catch: () => "webmcp-load-failed" as const,
          }).pipe(
            Effect.flatMap(({ mountTools }) =>
              mountTools({
                context,
                run,
                page: { route, locale, workspaceId, workspaceSlug },
                navigate: (path) => globalThis.location.assign(path),
              }),
            ),
          ),
        ).pipe(
          Stream.drain,
          Stream.catchCause(() => Stream.empty),
        ),
    ),
  ];
};
