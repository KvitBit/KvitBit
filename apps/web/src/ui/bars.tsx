/** @jsxImportSource @kvitbit/effect-ui-jsx */
import * as Arr from "effect/Array";
import type { Markup } from "./html";
import { barToneVariants } from "./styles";

type BarTone = "primary" | "secondary" | "overdue";
export interface BarGroup {
  readonly label: string;
  readonly bars: ReadonlyArray<{ readonly value: number; readonly tone: BarTone }>;
}

export const BarChart = ({
  label,
  groups,
}: {
  readonly label: string;
  readonly groups: ReadonlyArray<BarGroup>;
}): Markup => {
  const maximum = Math.max(
    1,
    ...Arr.flatMap(groups, (group) => Arr.map(group.bars, (bar) => Math.abs(bar.value))),
  );
  return (
    <div
      class="grid h-32 auto-cols-[minmax(0,1fr)] grid-flow-col gap-1"
      data-slot="bar-chart"
      role="img"
      aria-label={label}
    >
      {Arr.map(groups, (group) => (
        <div class="grid min-w-0 grid-rows-[1fr_auto] text-center">
          <div class="flex min-h-24 items-end justify-center gap-0.5 border-b border-outline-variant">
            {Arr.map(group.bars, ({ value, tone }) => (
              <span
                class={barToneVariants({ tone })}
                title={`${group.label}: ${value}`}
                style={{ height: `${(Math.abs(value) / maximum) * 100}%` }}
              />
            ))}
          </div>
          <span
            class="overflow-hidden text-ellipsis whitespace-nowrap text-xs"
            data-slot="bar-chart-label"
            title={group.label}
          >
            {group.label}
          </span>
        </div>
      ))}
    </div>
  );
};
