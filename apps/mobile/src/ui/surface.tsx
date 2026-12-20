import * as Predicate from "effect/Predicate";
import ChevronDown from "lucide-react-native/icons/chevron-down";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import ChevronUp from "lucide-react-native/icons/chevron-up";
import * as React from "react";
import {
  createContext,
  isValidElement,
  type ReactNode,
  useContext,
  useId,
  useLayoutEffect,
  useState,
} from "react";
import { Pressable, View, type ViewStyle } from "react-native";
import { useTheme } from "../theme/theme-provider";
import { Button } from "./button";
import { Icon, type IconComponent } from "./icon";
import { MetaLine } from "./meta-line";
import {
  hasActionNode,
  ScreenHeaderActionsContext,
  ScreenTitleContext,
} from "./screen-title-context";
import {
  badgeTextVariants,
  badgeVariants,
  bannerVariants,
  cardVariants,
  cn,
  listRowVariants,
} from "./styles";
import { Text } from "./text";

export type ListRowInset = "card" | "compact" | "none";

const ListRowDividerContext = createContext(true);
const ListRowInsetContext = createContext<ListRowInset>("compact");

function renderCardChildren(children: ReactNode): ReactNode {
  const items = React.Children.toArray(children);
  if (items.length === 0) return children;
  const lastIndex = items.length - 1;
  const last = items[lastIndex];
  if (isValidElement(last) && last.type instanceof globalThis.Function) {
    return (
      <ListRowDividerContext value={true}>
        {items.slice(0, lastIndex)}
        <ListRowDividerContext value={false}>{last}</ListRowDividerContext>
      </ListRowDividerContext>
    );
  }
  return <ListRowDividerContext value={true}>{children}</ListRowDividerContext>;
}

/** A panel: flat with an outline in the elegant style, a tonal step in cozy. */
export function Card(props: {
  readonly children: ReactNode;
  readonly onPress?: () => void;
  readonly style?: ViewStyle;
  readonly className?: string;
  readonly density?: "default" | "list";
  readonly accessibilityLabel?: string;
}) {
  const theme = useTheme();
  const surface = theme.surface === "tonal" ? "tonal" : "outlined";
  const density = props.density ?? "default";
  const rowInset: ListRowInset = density === "list" ? "card" : "none";
  const cardClass = cn(cardVariants({ surface, density }), props.className);
  const content = (
    <ListRowInsetContext value={rowInset}>{renderCardChildren(props.children)}</ListRowInsetContext>
  );
  if (props.onPress === undefined) {
    return (
      <View className={cardClass} style={props.style}>
        {content}
      </View>
    );
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.accessibilityLabel}
      onPress={props.onPress}
      className={cn(cardClass, "active:opacity-85")}
      style={props.style}
    >
      {content}
    </Pressable>
  );
}

export function Section(props: {
  readonly title?: string;
  readonly children: ReactNode;
  readonly action?: ReactNode;
  readonly className?: string;
}) {
  const screenTitle = useContext(ScreenTitleContext);
  const headerActions = useContext(ScreenHeaderActionsContext);
  const actionId = useId();
  const matchesScreenTitle = props.title !== undefined && screenTitle === props.title;
  const title = matchesScreenTitle ? undefined : props.title;
  const hasAction = hasActionNode(props.action);
  const shouldHoist = matchesScreenTitle && headerActions !== undefined && hasAction;
  const [hoisted, setHoisted] = useState<boolean>(false);

  // Hoist the action into AppBar before paint when the section title already matches the Screen title;
  // stays inline during static/SSR passes where layout effects do not run.
  useLayoutEffect(() => {
    if (shouldHoist) {
      headerActions.set(actionId, props.action);
      setHoisted(true);
    } else {
      headerActions?.remove(actionId);
      setHoisted(false);
    }
  }, [shouldHoist, headerActions, actionId, props.action]);

  useLayoutEffect(() => () => headerActions?.remove(actionId), [headerActions, actionId]);

  const inlineAction = hoisted === true && shouldHoist ? undefined : props.action;

  return (
    <View className={cn("gap-2", props.className)}>
      {!(title === undefined && !hasActionNode(inlineAction)) && (
        <View className="min-h-12 flex-row items-center justify-end">
          {title !== undefined && (
            <Text
              variant="titleSmall"
              color="onSurfaceVariant"
              accessibilityRole="header"
              className="flex-1"
            >
              {title}
            </Text>
          )}
          {inlineAction}
        </View>
      )}
      {props.children}
    </View>
  );
}

export interface ListRowProps {
  readonly title: string;
  /** Plain subtitle string or atomic metadata segments that wrap in place of ` · `. */
  readonly subtitle?: string | ReadonlyArray<string>;
  readonly wrapSubtitle?: boolean;
  /** Right-aligned value (an amount) in tabular figures. */
  readonly trailing?: string;
  readonly trailingSub?: string;
  readonly leading?: IconComponent;
  readonly badge?: ReactNode;
  /** An inline control (a row button) at the trailing edge; it keeps its width and never wraps. */
  readonly action?: ReactNode;
  readonly onPress?: () => void;
  readonly chevron?: boolean;
  /** Makes a pressable row a disclosure toggle: an up/down chevron and the expanded a11y state. */
  readonly expanded?: boolean;
  readonly divider?: boolean;
  readonly inset?: ListRowInset;
  /** Stacks title + amount on line 1 and subtitle + badge on line 2 so narrow rows never crush metadata. */
  readonly layout?: "inline" | "stacked";
  readonly testID?: string;
}

const rowDivider = "border-b border-outline-variant";

/** Keep the menu outside the row press target but inside its divider. */
export function ListRowWithActions({
  actions,
  ...row
}: ListRowProps & { readonly actions: ReactNode }) {
  const divider = useContext(ListRowDividerContext);
  return (
    <View className={cn("flex-row items-center", (row.divider ?? divider) && rowDivider)}>
      <View className="min-w-0 flex-1">
        <ListRow {...row} divider={false} />
      </View>
      {actions}
    </View>
  );
}

function rowChevron(props: ListRowProps): IconComponent | undefined {
  if (props.onPress === undefined || props.chevron === false) return undefined;
  if (props.expanded === undefined) return ChevronRight;
  return props.expanded ? ChevronUp : ChevronDown;
}

function RowSubtitle(props: Pick<ListRowProps, "subtitle" | "wrapSubtitle">) {
  if (props.subtitle === undefined) return null;
  if (!Predicate.isString(props.subtitle)) return <MetaLine parts={props.subtitle} />;
  return (
    <Text
      variant="meta"
      color="onSurfaceVariant"
      numberOfLines={props.wrapSubtitle === true ? 0 : 2}
    >
      {props.subtitle}
    </Text>
  );
}

/** The right-aligned value column; absent when empty so it adds no gap before an action. */
function RowTrailing(props: Pick<ListRowProps, "trailing" | "trailingSub" | "badge">) {
  if (
    props.trailing === undefined &&
    props.trailingSub === undefined &&
    props.badge === undefined
  ) {
    return null;
  }
  return (
    <View className="items-end gap-0.5">
      {props.trailing !== undefined && (
        <Text variant="row" numeric>
          {props.trailing}
        </Text>
      )}
      {props.trailingSub !== undefined && (
        <Text variant="meta" color="onSurfaceVariant" numeric>
          {props.trailingSub}
        </Text>
      )}
      {props.badge}
    </View>
  );
}

export function ListRow(props: ListRowProps) {
  const contextDivider = useContext(ListRowDividerContext);
  const contextInset = useContext(ListRowInsetContext);
  const showDivider = props.divider ?? contextDivider;
  const inset = props.inset ?? contextInset;
  const dividerClass = showDivider === true ? rowDivider : undefined;
  const chevron = rowChevron(props);
  const content =
    props.layout === "stacked" ? (
      <View className={listRowVariants({ inset })}>
        {props.leading !== undefined && <Icon icon={props.leading} />}
        <View className="min-w-0 flex-1 gap-1">
          <View className="flex-row items-baseline justify-between gap-2">
            <Text variant="row" numberOfLines={1} className="min-w-0 flex-1">
              {props.title}
            </Text>
            {props.trailing !== undefined && (
              <Text variant="row" numeric className="shrink-0">
                {props.trailing}
              </Text>
            )}
          </View>
          <View className="flex-row flex-wrap items-center justify-between gap-x-2 gap-y-1">
            <View className="min-w-0 shrink">
              <RowSubtitle {...props} />
            </View>
            {props.badge}
          </View>
        </View>
        {props.action !== undefined && <View className="shrink-0">{props.action}</View>}
        {chevron !== undefined && <Icon icon={chevron} size={20} />}
      </View>
    ) : (
      <View className={listRowVariants({ inset })}>
        {props.leading !== undefined && <Icon icon={props.leading} />}
        {/* min-w-0 lets long titles truncate on web instead of pushing the trailing edge out. */}
        <View className="min-w-0 flex-1">
          <Text variant="row" numberOfLines={1}>
            {props.title}
          </Text>
          <RowSubtitle {...props} />
        </View>
        <RowTrailing {...props} />
        {props.action !== undefined && <View className="shrink-0">{props.action}</View>}
        {chevron !== undefined && <Icon icon={chevron} size={20} />}
      </View>
    );
  if (props.onPress === undefined) {
    return (
      <View testID={props.testID} className={dividerClass ?? ""}>
        {content}
      </View>
    );
  }
  return (
    <Pressable
      testID={props.testID}
      accessibilityRole="button"
      accessibilityState={props.expanded === undefined ? undefined : { expanded: props.expanded }}
      onPress={props.onPress}
      className={cn(dividerClass, "active:bg-surface-container-high")}
    >
      {content}
    </Pressable>
  );
}

export type BadgeTone =
  | "neutral"
  | "info"
  | "success"
  | "warning"
  | "danger"
  | "proforma"
  | "draft";

export function Badge(props: { readonly label: string; readonly tone?: BadgeTone }) {
  const tone = props.tone ?? "neutral";
  return (
    <View className={badgeVariants({ tone })}>
      <Text variant="labelMedium" className={badgeTextVariants({ tone })}>
        {props.label}
      </Text>
    </View>
  );
}

export function EmptyState(props: {
  readonly title: string;
  readonly body?: string;
  readonly action?: { readonly label: string; readonly onPress: () => void };
}) {
  const screenTitle = useContext(ScreenTitleContext);
  return (
    <View className="items-center justify-center gap-3 p-6">
      {screenTitle !== props.title && (
        <Text variant="titleMedium" align="center">
          {props.title}
        </Text>
      )}
      {props.body !== undefined && (
        <Text variant="bodyMedium" color="onSurfaceVariant" align="center">
          {props.body}
        </Text>
      )}
      {props.action !== undefined && <Button kind="tonal" {...props.action} />}
    </View>
  );
}

/** An inline error or notice banner. */
export function Banner(props: {
  readonly text: string;
  readonly tone?: "error" | "info" | "warning";
  readonly action?: { readonly label: string; readonly onPress: () => void };
  readonly secondaryAction?: { readonly label: string; readonly onPress: () => void };
}) {
  const tone = props.tone ?? "error";
  const bannerFg = {
    info: "onSecondaryContainer",
    warning: "onSurface",
    error: "onErrorContainer",
  } as const;
  const fg = bannerFg[tone];
  return (
    <View
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
      className={bannerVariants({ tone })}
    >
      <Text variant="bodyMedium" color={fg} className="flex-1">
        {props.text}
      </Text>
      {props.secondaryAction !== undefined && <Button kind="text" {...props.secondaryAction} />}
      {props.action !== undefined && <Button kind="text" {...props.action} />}
    </View>
  );
}
