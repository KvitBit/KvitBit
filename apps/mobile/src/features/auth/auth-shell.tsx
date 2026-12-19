import type { ReactNode } from "react";
import { Pressable, View } from "react-native";
import { BrandMark, type BrandMarkProps, BrandPattern, Card, Screen, Text } from "../../ui";

export function AuthBrandMark(props: BrandMarkProps) {
  return <BrandMark {...props} />;
}

export function AuthFooterLink({
  prompt,
  actionLabel,
  onPress,
  testID,
}: {
  readonly prompt: string;
  readonly actionLabel: string;
  readonly onPress: () => void;
  readonly testID: string;
}) {
  return (
    <View className="flex-row flex-wrap items-center gap-1.5">
      <Text variant="bodySmall" color="onSurfaceVariant">
        {prompt}
      </Text>
      <Pressable
        accessibilityRole="button"
        onPress={onPress}
        testID={testID}
        className="min-h-12 min-w-12 items-center justify-center py-1 active:opacity-70"
      >
        <Text variant="labelLarge" color="primary">
          {actionLabel}
        </Text>
      </Pressable>
    </View>
  );
}

export function AuthShell({
  brandName,
  title,
  compactTitle,
  subtitle,
  footer,
  isWide,
  shellTestID,
  brandRailTestID,
  mobileBrandTestID,
  formCenterTestID,
  children,
}: {
  readonly brandName: string;
  readonly title: string;
  readonly compactTitle: string;
  readonly subtitle: string;
  readonly footer: ReactNode;
  readonly isWide: boolean;
  readonly shellTestID: string;
  readonly brandRailTestID: string;
  readonly mobileBrandTestID: string;
  readonly formCenterTestID: string;
  readonly children: ReactNode;
}) {
  if (isWide) {
    return (
      <Screen maxWidth="default" verticalAlign="center">
        <View
          testID={shellTestID}
          className="w-full max-w-3xl flex-row self-center overflow-hidden rounded-panel border border-outline-variant bg-surface-container-lowest"
        >
          <View
            testID={brandRailTestID}
            className="relative w-64 justify-between gap-6 overflow-hidden border-r border-outline-variant bg-surface-container-low p-6"
          >
            <BrandPattern testID="brand-pattern-kb-t4-rail" />
            <View className="gap-4">
              <AuthBrandMark size={28} />
              <View className="gap-1.5">
                <Text variant="headlineSmall" accessibilityRole="header">
                  {title}
                </Text>
                <Text variant="bodySmall" color="onSurfaceVariant">
                  {subtitle}
                </Text>
              </View>
            </View>
            {footer}
          </View>
          <View className="flex-1 p-6">{children}</View>
        </View>
      </Screen>
    );
  }

  return (
    <Screen
      maxWidth="narrow"
      verticalAlign="fill"
      background={<BrandPattern testID="brand-pattern-kb-t4-screen" />}
    >
      <View testID={mobileBrandTestID} className="items-center gap-2 pt-6 pb-2">
        <AuthBrandMark size={40} />
        <Text variant="headlineSmall" accessibilityRole="header">
          {brandName}
        </Text>
      </View>
      <View testID={formCenterTestID} className="grow justify-center py-4">
        <Card className="gap-4">
          <Text variant="titleLarge" accessibilityRole="header">
            {compactTitle}
          </Text>
          {children}
          {footer}
        </Card>
      </View>
    </Screen>
  );
}
