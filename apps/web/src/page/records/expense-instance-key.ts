import type { PageContext } from "../../app/page";

// Kept out of expenses.etsx so the route switch can key the lazily loaded page.
// Editing a new expense transitions /expenses/new -> /expenses/:id?mode=edit on first
// autosave; keeping the same instance key preserves focus and in-flight trailing edits.
export const instanceKey = ({ route, path }: PageContext): string =>
  route._tag === "Expense" && (route.id === "new" || route.mode === "edit")
    ? `expense:edit:${route.ws}`
    : path;
