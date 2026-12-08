import type { PageContext } from "../../app/page";

// The Settings model belongs to the viewer's continuous visit to one workspace.
// Kept out of settings.ts so the route switch can key the lazily loaded page.
export const instanceKey = ({ session, workspace, path }: PageContext): string =>
  session._tag === "SignedIn" && workspace !== null
    ? `settings:${encodeURIComponent(session.user.id)}:${workspace.id}:${workspace.role}:${workspace.closed}`
    : path;
