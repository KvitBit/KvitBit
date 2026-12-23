/** @jsxImportSource @kvitbit/effect-ui-jsx */
import type { Action } from "@kvitbit/effect-ui-jsx/runtime";
import { Autosave, type AutosaveTone } from "@kvitbit/ui-port/view-models";
import type { Markup } from "../ui/html";
import { Icon, type IconName } from "../ui/icons";
import { Button } from "../ui/kit";
import { cn, ui } from "../ui/styles";
import type { AutosaveModel } from "./autosave";
import { translator } from "./i18n";
import type { Locale } from "./prefs";

export interface AutosaveStatusOptions {
  readonly locale: Locale;
  readonly state: AutosaveModel;
  readonly onRetry?: Action | undefined;
  readonly onReload?: Action | undefined;
}

const TONE_CLASS = {
  neutral: ui.muted,
  busy: ui.muted,
  success: ui.muted,
  warning: "text-on-surface",
  danger: "text-error",
} as const satisfies { readonly [T in AutosaveTone]: string };

const TONE_ICON = {
  neutral: "upload",
  busy: null,
  success: "check",
  warning: "alert",
  danger: "alert",
} as const satisfies { readonly [T in AutosaveTone]: IconName | null };

/**
 * The editor's persistent save status. The live region stays mounted while empty so screen
 * readers announce each change; Retry (Failed) and Reload (Stale) appear when the state asks.
 */
export const AutosaveStatus = (o: AutosaveStatusOptions): Markup => {
  const view = Autosave.view(o.state);
  const t = translator(o.locale);
  const icon = TONE_ICON[view.tone];
  const action = view.action;
  return (
    <p
      role="status"
      class={cn(ui.row, ui.small, TONE_CLASS[view.tone])}
      data-testid="autosave-status"
      data-autosave={o.state.status._tag}
    >
      {view.label !== null && [
        icon !== null && <Icon name={icon} />,
        t.translate({ key: view.label }),
      ]}
      {action !== null && (
        <Button
          small
          variant="ghost"
          label={t.translate({ key: action.label })}
          onClick={action._tag === "Retry" ? o.onRetry : o.onReload}
          testId={action._tag === "Retry" ? "autosave-retry" : "autosave-reload"}
        />
      )}
    </p>
  );
};
