import { canImportData } from "@kvitbit/ui-port/view-models";
import type { PageContext } from "../../app/page";
import { href } from "../../app/routing";

export const canOpenImport = (ctx: PageContext): boolean =>
  ctx.session._tag === "SignedIn" &&
  ctx.workspace?.closed === false &&
  canImportData(ctx.workspace.role);

export const importHref = (ws: NonNullable<PageContext["workspace"]>["slug"]): string =>
  href({ _tag: "Settings", ws, section: "importData" });
