import type { ReactNode } from "react";
import { View } from "react-native";
import { useTheme } from "../theme/theme-provider";
import { BackdropModal } from "./backdrop-modal";
import { useKeyboardInset, withKeyboardBottomPadding } from "./keyboard";
import { KeyboardAwareScrollView } from "./keyboard-scroll-view";
import { useInsetPadding } from "./safe-area";

export function PickerSurface(props: {
  readonly inline: boolean;
  readonly open: boolean;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  const theme = useTheme();
  if (props.inline) {
    return props.open ? (
      <View
        className="gap-3 border border-outline-variant bg-surface-container-lowest p-3"
        style={{ borderRadius: theme.shape.panel }}
      >
        {props.children}
      </View>
    ) : null;
  }
  return (
    <PickerDialog visible={props.open} onClose={props.onClose}>
      {props.children}
    </PickerDialog>
  );
}

function PickerDialog(props: {
  readonly visible: boolean;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  const theme = useTheme();
  const keyboardInset = useKeyboardInset();
  const padding = withKeyboardBottomPadding({
    padding: useInsetPadding({ base: 16 }),
    keyboardInset,
    base: 16,
  });
  return (
    <BackdropModal visible={props.visible} onClose={props.onClose} backdropStyle={padding}>
      <View
        className="max-h-[88%] w-full max-w-md bg-surface-container-high p-6"
        style={{ borderRadius: theme.shape.panel + 12 }}
      >
        <KeyboardAwareScrollView
          keyboardInset={keyboardInset}
          keyboardShouldPersistTaps="handled"
          contentContainerClassName="gap-3"
        >
          {props.children}
        </KeyboardAwareScrollView>
      </View>
    </BackdropModal>
  );
}
