import type { PageContext } from "../../app/page";

// Kept out of expenses.tsx so the route switch can key the lazily loaded page.
// Editing a new expense transitions /expenses/new -> /expenses/:id?mode=edit on first
// autosave; keeping the same instance key preserves focus and in-flight trailing edits.
export const instanceKey = ({ route, path }: PageContext): string =>
  route._tag === "ExpenseNew" || (route._tag === "Expense" && route.mode === "edit")
    ? `expense:edit:${route.ws}`
    : path;
