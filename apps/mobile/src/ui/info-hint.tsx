import * as Predicate from "effect/Predicate";
import Info from "lucide-react-native/icons/info";
import { type ComponentRef, useCallback, useEffect, useRef, useState } from "react";
import {
  type LayoutChangeEvent,
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
  type ViewStyle,
} from "react-native";
import { useI18n } from "../i18n/i18n-provider";
import { useTheme } from "../theme/theme-provider";
import { BackdropModal } from "./backdrop-modal";
import {
  type AnchorRect,
  computeTooltipPlacement,
  normalizeAnchorRect,
  type TooltipPlacement,
  type TooltipSize,
} from "./info-hint-placement";
import type { MeasurableView } from "./keyboard";
import { useWindowInsets } from "./safe-area";
import { Text } from "./text";

export interface InfoHintProps {
  readonly text: string;
  readonly label?: string;
  readonly testID?: string;
}

const LAYOUT_EPSILON = 0.5;
// 1dp border on each side of the outer popover container around the measured inner content.
const POPOVER_BORDER_INSET = 2;

/** Compact ⓘ button that reveals a floating, viewport-clamped hint popover on tap. */
export function InfoHint({ text, label, testID }: InfoHintProps) {
  const { t } = useI18n();
  const theme = useTheme();
  const window = useWindowDimensions();
  const insets = useWindowInsets();
  const triggerRef = useRef<ComponentRef<typeof View> | null>(null);
  const lastWindowRef = useRef({ width: window.width, height: window.height });
  const [open, setOpen] = useState<boolean>(false);
  const [anchor, setAnchor] = useState<AnchorRect | null>(null);
  const [bubbleSize, setBubbleSize] = useState<TooltipSize | null>(null);

  const isOpen = open === true;
  const close = useCallback(() => {
    setOpen(false);
    setBubbleSize(null);
  }, []);

  const handlePress = useCallback(() => {
    if (isOpen) {
      close();
      return;
    }
    measureTrigger(triggerRef.current, (rect) => {
      setAnchor(rect);
      setBubbleSize(null);
      setOpen(true);
    });
  }, [close, isOpen]);

  useEffect(() => {
    const prev = lastWindowRef.current;
    const resized = prev.width !== window.width || prev.height !== window.height;
    lastWindowRef.current = { width: window.width, height: window.height };
    if (!(isOpen && resized)) return;
    let active = true;
    measureTrigger(triggerRef.current, (rect) => {
      if (active) setAnchor(rect);
    });
    return () => {
      active = false;
    };
  }, [isOpen, window.width, window.height]);

  const handleContentLayout = useCallback((event: LayoutChangeEvent) => {
    const next: TooltipSize = {
      width: event.nativeEvent.layout.width + POPOVER_BORDER_INSET,
      height: event.nativeEvent.layout.height + POPOVER_BORDER_INSET,
    };
    setBubbleSize((current) => (sameTooltipSize(current, next) ? current : next));
  }, []);

  const placement = computeTooltipPlacement({ anchor, window, insets, size: bubbleSize });
  const measured = bubbleSize !== null;
  const needsScroll = measured && bubbleSize.height > placement.maxHeight;
  const popoverStyle = buildPopoverStyle({
    placement,
    shadowColor: theme.colors.shadow,
    constrainHeight: measured,
  });

  const content = (
    <Pressable
      testID={testID !== undefined ? `${testID}-content` : "info-hint-content"}
      accessibilityRole="button"
      accessibilityLabel={text}
      accessibilityHint={t("common.action.close")}
      onPress={close}
      onAccessibilityEscape={close}
      onLayout={handleContentLayout}
      className="px-3 py-2"
    >
      <Text variant="bodySmall" color="onSurface">
        {text}
      </Text>
    </Pressable>
  );

  return (
    <View ref={triggerRef} collapsable={false} className="size-6">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label ?? text}
        accessibilityState={{ expanded: isOpen }}
        hitSlop={10}
        testID={testID}
        onPress={handlePress}
        className="size-6 items-center justify-center rounded-full border border-outline-variant bg-surface-container-low active:opacity-70"
      >
        <Info size={13} color={isOpen ? theme.colors.primary : theme.colors.onSurfaceVariant} />
      </Pressable>
      {isOpen && (
        <BackdropModal
          visible
          scrim="none"
          animationType="fade"
          onClose={close}
          backdropClassName="items-start justify-start"
          backdropTestID={testID !== undefined ? `${testID}-backdrop` : "info-hint-backdrop"}
        >
          <View
            testID={testID !== undefined ? `${testID}-popover` : "info-hint-popover"}
            onAccessibilityEscape={close}
            className="absolute rounded-control border border-outline-variant bg-surface-container-high"
            style={[styles.popover, popoverStyle]}
          >
            {needsScroll ? (
              <ScrollView
                testID={testID !== undefined ? `${testID}-scroll` : "info-hint-scroll"}
                bounces={false}
              >
                {content}
              </ScrollView>
            ) : (
              content
            )}
          </View>
        </BackdropModal>
      )}
    </View>
  );
}

const sameTooltipSize = (current: TooltipSize | null, next: TooltipSize): boolean =>
  current !== null &&
  Math.abs(current.width - next.width) <= LAYOUT_EPSILON &&
  Math.abs(current.height - next.height) <= LAYOUT_EPSILON;

const measureTrigger = (
  node: MeasurableView | null,
  onMeasured: (rect: AnchorRect | null) => void,
) => {
  if (node === null || !Predicate.isFunction(node.measureInWindow)) {
    onMeasured(null);
    return;
  }
  node.measureInWindow((x, y, width, height) => {
    onMeasured(normalizeAnchorRect({ x, y, width, height }));
  });
};

const buildPopoverStyle = ({
  placement,
  shadowColor,
  constrainHeight,
}: {
  readonly placement: TooltipPlacement;
  readonly shadowColor: string;
  readonly constrainHeight: boolean;
}): ViewStyle => {
  const vertical: ViewStyle =
    placement.bottom !== undefined ? { bottom: placement.bottom } : { top: placement.top };
  const base: ViewStyle = {
    left: placement.left,
    maxWidth: placement.maxWidth,
    shadowColor,
    ...vertical,
  };
  return constrainHeight ? { ...base, maxHeight: placement.maxHeight } : base;
};

const styles = StyleSheet.create({
  popover: {
    elevation: 6,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.2,
    shadowRadius: 12,
  },
});
