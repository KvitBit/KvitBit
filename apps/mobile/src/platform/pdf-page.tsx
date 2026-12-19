import { requireNativeView } from "expo";
import { StyleSheet, type ViewProps } from "react-native";

export interface PdfPageProps {
  readonly pdf: string;
  readonly accessibilityLabel: string;
  readonly onRenderError: () => void;
}

const NativePage = requireNativeView<PdfPageProps & ViewProps>("KvitbitPdf");

const styles = StyleSheet.create({ page: { width: "100%", aspectRatio: 210 / 297 } });
export function PdfPage(props: PdfPageProps) {
  return <NativePage {...props} style={styles.page} accessible accessibilityRole="image" />;
}
