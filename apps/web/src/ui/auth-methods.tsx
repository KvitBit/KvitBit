/** @jsxImportSource @kvitbit/effect-ui-jsx */
import type { Action } from "@kvitbit/effect-ui-jsx/runtime";
import * as Arr from "effect/Array";
import type { Markup } from "./html";
import { Button } from "./kit";
import { cn } from "./styles";

/**
 * Extensible sign-in / sign-up method group.
 * Large methods stack full-width on narrow viewports and pair 2-up on wider containers
 * (with an odd trailing item spanning both columns). Compact methods render as a
 * logo-only grey tonal strip below.
 */
export interface AuthMethodItem {
  readonly id: string;
  readonly label: string;
  readonly size: "large" | "compact";
  readonly icon: Markup;
  readonly onClick?: Action | undefined;
  readonly disabled?: boolean | undefined;
  readonly busy?: boolean | undefined;
  readonly testId?: string | undefined;
}

const largeMethodClass = "md:min-h-9.5 w-full gap-2 px-3 text-sm";
const compactMethodClass =
  "md:min-h-9.5 w-full bg-surface-container-low px-0 hover:bg-surface-container active:bg-surface-container-high";

const renderLargeMethod = (item: AuthMethodItem, index: number, total: number): Markup => {
  const spanFull = total % 2 === 1 && index === total - 1;
  return (
    <div key={item.id} class={cn("min-w-0", spanFull && "@[640px]:col-span-2")}>
      <Button
        label={item.label}
        icon={item.icon}
        onClick={item.onClick}
        disabled={item.disabled === true}
        busy={item.busy === true}
        testId={item.testId}
        class={largeMethodClass}
      />
    </div>
  );
};

const renderCompactMethod = (item: AuthMethodItem): Markup => (
  <div key={item.id} class="min-w-0" title={item.label}>
    <Button
      label=""
      ariaLabel={item.label}
      icon={item.icon}
      onClick={item.onClick}
      disabled={item.disabled === true}
      busy={item.busy === true}
      testId={item.testId}
      class={compactMethodClass}
    />
  </div>
);

export const AuthMethods = ({
  items,
  dividerLabel,
}: {
  readonly items: ReadonlyArray<AuthMethodItem>;
  readonly dividerLabel?: string | undefined;
}): Markup => {
  const large = Arr.filter(items, (item) => item.size === "large");
  const compact = Arr.filter(items, (item) => item.size === "compact");
  if (large.length === 0 && compact.length === 0) return <span class="hidden" />;

  return (
    <div class="flex flex-col gap-3" data-slot="auth-methods">
      {dividerLabel !== undefined && (
        <div
          key="divider"
          class="flex items-center gap-2.5 text-xs text-on-surface-variant before:h-px before:flex-1 before:bg-outline-variant after:h-px after:flex-1 after:bg-outline-variant"
        >
          <span>{dividerLabel}</span>
        </div>
      )}
      <div class="flex flex-col gap-2">
        {large.length > 0 && (
          <div
            key="large"
            data-slot="auth-methods-large"
            class="grid grid-cols-1 gap-2 @[640px]:grid-cols-2"
          >
            {Arr.map(large, (item, index) => renderLargeMethod(item, index, large.length))}
          </div>
        )}
        {compact.length > 0 && (
          <div
            key="compact"
            data-slot="auth-methods-compact"
            class="grid grid-cols-[repeat(auto-fit,minmax(56px,1fr))] gap-2"
          >
            {Arr.map(compact, renderCompactMethod)}
          </div>
        )}
      </div>
    </div>
  );
};
