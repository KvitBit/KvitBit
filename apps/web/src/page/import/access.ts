import { canImportData } from "@kvitbit/ui-port/view-models";
import type { PageContext } from "../../app/page";
import { href } from "../../app/routing";

type WorkspaceSlugValue = NonNullable<PageContext["workspace"]>["slug"];

export const canOpenImport = (ctx: PageContext): boolean =>
  ctx.session._tag === "SignedIn" &&
  ctx.workspace?.closed === false &&
  canImportData(ctx.workspace.role);

export const importHref = (ws: WorkspaceSlugValue): string =>
  href({ _tag: "Settings", ws, section: "importData" });

export const importSessionHref = ({
  ws,
  session,
}: {
  readonly ws: WorkspaceSlugValue;
  readonly session: string;
}): string => href({ _tag: "Settings", ws, section: "importData", session });

export const importIssueHref = ({
  ws,
  session,
  issue,
}: {
  readonly ws: WorkspaceSlugValue;
  readonly session: string;
  readonly issue: string;
}): string => href({ _tag: "Settings", ws, section: "importData", session, issue });
