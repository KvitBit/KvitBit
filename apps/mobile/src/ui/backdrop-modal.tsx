import type { ReactNode } from "react";
import { Modal, Pressable, View, type ViewStyle } from "react-native";
import { useTheme } from "../theme/theme-provider";
import { FULL_WINDOW_MODAL } from "./safe-area";
import { cn } from "./styles";

export interface BackdropModalProps {
  readonly visible?: boolean;
  readonly animationType?: "none" | "slide" | "fade";
  readonly onClose: () => void;
  readonly dismissible?: boolean;
  readonly backdropClassName?: string;
  readonly backdropStyle?: ViewStyle;
  readonly backdropTestID?: string;
  readonly children: ReactNode;
}

export function BackdropModal(props: BackdropModalProps) {
  const theme = useTheme();
  const dismissible = props.dismissible ?? true;

  return (
    <Modal
      {...FULL_WINDOW_MODAL}
      transparent
      visible={props.visible}
      animationType={props.animationType ?? "fade"}
      onRequestClose={dismissible ? props.onClose : undefined}
    >
      <View
        className={cn("flex-1", props.backdropClassName ?? "items-center justify-center")}
        style={{ backgroundColor: `${theme.colors.scrim}66`, ...props.backdropStyle }}
      >
        <Pressable
          testID={props.backdropTestID ?? "modal-backdrop"}
          accessible={false}
          importantForAccessibility="no"
          className="absolute inset-0"
          disabled={!dismissible}
          onPress={dismissible ? props.onClose : undefined}
        />
        {props.children}
      </View>
    </Modal>
  );
}

export interface FullScreenModalProps {
  readonly visible?: boolean | undefined;
  readonly animationType?: "none" | "slide" | "fade" | undefined;
  readonly onClose: () => void;
  readonly children: ReactNode;
}

export function FullScreenModal(props: FullScreenModalProps) {
  return (
    <Modal
      {...FULL_WINDOW_MODAL}
      visible={props.visible ?? true}
      animationType={props.animationType ?? "slide"}
      onRequestClose={props.onClose}
    >
      {props.children}
    </Modal>
  );
}
