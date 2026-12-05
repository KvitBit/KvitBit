import * as Arr from "effect/Array";
import type { ReactNode } from "react";
import { Pressable, View } from "react-native";
import { cn, Text } from "../../ui";

/**
 * Extensible sign-in method group shared across compact phones (stacked large)
 * and wider displays (2-up large), with a grey tonal logo-only row for compact items.
 */
export interface AuthMethodItem {
  readonly id: string;
  readonly label: string;
  readonly shortLabel?: string | undefined;
  readonly size: "large" | "compact";
  readonly icon: ReactNode;
  readonly onPress: () => void;
  readonly disabled?: boolean | undefined;
  readonly busy?: boolean | undefined;
  readonly testID?: string | undefined;
}

export function AuthMethods({
  items,
  dividerLabel,
  isWide,
}: {
  readonly items: ReadonlyArray<AuthMethodItem>;
  readonly dividerLabel?: string | undefined;
  readonly isWide: boolean;
}) {
  const large = Arr.filter(items, (item) => item.size === "large");
  const compact = Arr.filter(items, (item) => item.size === "compact");
  if (large.length === 0 && compact.length === 0) return null;

  return (
    <View className="gap-3" testID="auth-methods">
      {dividerLabel === undefined ? null : (
        <View className="flex-row items-center gap-2.5">
          <View className="h-px flex-1 bg-outline-variant" />
          <Text variant="bodySmall" color="onSurfaceVariant">
            {dividerLabel}
          </Text>
          <View className="h-px flex-1 bg-outline-variant" />
        </View>
      )}
      <View className="gap-2">
        {large.length > 0 ? <LargeMethodGroup items={large} isWide={isWide} /> : null}
        {compact.length > 0 ? <CompactMethodRow items={compact} /> : null}
      </View>
    </View>
  );
}

function LargeMethodGroup({
  items,
  isWide,
}: {
  readonly items: ReadonlyArray<AuthMethodItem>;
  readonly isWide: boolean;
}) {
  if (!isWide) {
    return (
      <View className="gap-2" testID="auth-methods-large">
        {Arr.map(items, (item) => (
          <LargeMethodButton key={item.id} item={item} label={item.label} />
        ))}
      </View>
    );
  }
  const rows = Arr.chunksOf(items, 2);
  return (
    <View className="gap-2" testID="auth-methods-large">
      {Arr.map(rows, (row) => (
        <View
          key={Arr.join(
            Arr.map(row, (item) => item.id),
            "-",
          )}
          className="flex-row gap-2"
        >
          {Arr.map(row, (item) => (
            <View key={item.id} className="flex-1">
              <LargeMethodButton
                item={item}
                label={row.length === 2 ? (item.shortLabel ?? item.label) : item.label}
              />
            </View>
          ))}
        </View>
      ))}
    </View>
  );
}

function LargeMethodButton({
  item,
  label,
}: {
  readonly item: AuthMethodItem;
  readonly label: string;
}) {
  const inactive = item.disabled === true || item.busy === true;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={item.label}
      accessibilityState={{ disabled: inactive, busy: item.busy === true }}
      disabled={inactive}
      onPress={item.onPress}
      testID={item.testID}
      className={cn(
        "min-h-12 w-full flex-row items-center justify-center gap-2.5 rounded-control border border-outline-variant bg-surface-container-lowest px-3.5 active:opacity-80",
        inactive && "opacity-45",
      )}
    >
      {item.icon}
      <Text variant="labelLarge" color="onSurface" numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}

function CompactMethodRow({ items }: { readonly items: ReadonlyArray<AuthMethodItem> }) {
  return (
    <View className="flex-row gap-2" testID="auth-methods-compact">
      {Arr.map(items, (item) => {
        const inactive = item.disabled === true || item.busy === true;
        return (
          <Pressable
            key={item.id}
            accessibilityRole="button"
            accessibilityLabel={item.label}
            accessibilityState={{ disabled: inactive, busy: item.busy === true }}
            disabled={inactive}
            onPress={item.onPress}
            testID={item.testID}
            className={cn(
              "min-h-12 flex-1 items-center justify-center rounded-control border border-outline-variant bg-surface-container-low active:opacity-80",
              inactive && "opacity-45",
            )}
          >
            {item.icon}
          </Pressable>
        );
      })}
    </View>
  );
}
