import type { M3ColorRole } from "@kvitbit/api-contract";
import {
  OPERATE_SCALE_NAMES,
  type OperateScaleName,
  type TypeScaleName,
} from "@kvitbit/ui-port/theme";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import type { ReactNode } from "react";
import {
  Platform,
  Text as RNText,
  type TextProps as RNTextProps,
  type TextStyle,
} from "react-native";
import { useTheme } from "../theme/theme-provider";
import { textStyle } from "./text-style";

export type TextVariant = TypeScaleName | OperateScaleName;

export interface TextProps extends Omit<RNTextProps, "style"> {
  readonly variant?: TextVariant;
  readonly color?: M3ColorRole;
  /** Tabular figures for amounts and dates. */
  readonly numeric?: boolean;
  /** Monospace face for document numbers, IČO/DIČ and support references. */
  readonly mono?: boolean;
  readonly align?: TextStyle["textAlign"];
  readonly style?: TextStyle;
  readonly className?: string;
  readonly children?: ReactNode;
}

const MONO_STYLE: TextStyle = {
  fontFamily: Platform.OS === "web" ? '"JetBrains Mono", ui-monospace, monospace' : "monospace",
};

const isOperateVariant = Schema.is(Schema.Literals(OPERATE_SCALE_NAMES));

const resolveTextColor = (
  color: M3ColorRole | undefined,
  className: string | undefined,
  colors: ReturnType<typeof useTheme>["colors"],
): { readonly color: string } | null => {
  if (color !== undefined) return { color: colors[color] };
  if (className !== undefined && Str.includes("text-")(className)) return null;
  return { color: colors.onSurface };
};

export function Text({
  variant = "body",
  color,
  numeric = false,
  mono = false,
  align,
  style,
  className,
  ...rest
}: TextProps) {
  const theme = useTheme();
  const font = isOperateVariant(variant) ? theme.operateFonts[variant] : theme.fonts[variant];
  return (
    <RNText
      maxFontSizeMultiplier={2}
      {...rest}
      {...(className === undefined ? {} : { className })}
      style={[
        textStyle(font),
        numeric === true ? textStyle(theme.numeric) : null,
        mono === true ? MONO_STYLE : null,
        resolveTextColor(color, className, theme.colors),
        align === undefined ? null : { textAlign: align },
        style,
      ]}
    />
  );
}
