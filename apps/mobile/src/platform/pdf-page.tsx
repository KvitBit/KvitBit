import { requireNativeView } from "expo";
import ChevronLeft from "lucide-react-native/icons/chevron-left";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import { useState } from "react";
import { StyleSheet, View, type ViewProps } from "react-native";
import { useI18n } from "../i18n/i18n-provider";
import { IconButton, Text } from "../ui";

export interface PdfPageProps {
  readonly pdf: string;
  readonly downloadLabel: string;
  readonly accessibilityLabel: string;
  readonly onRenderError: () => void;
}

const NativePage = requireNativeView<
  Omit<PdfPageProps, "downloadLabel"> &
    ViewProps & {
      readonly pageIndex: number;
      readonly onPageCount: (event: { nativeEvent: { count: number } }) => void;
    }
>("KvitbitPdf");

const styles = StyleSheet.create({ page: { width: "100%", aspectRatio: 210 / 297 } });
export function PdfPage({ downloadLabel: _downloadLabel, ...props }: PdfPageProps) {
  const { t } = useI18n();
  const [index, setIndex] = useState(0);
  const [count, setCount] = useState(1);
  return (
    <>
      {count > 1 && (
        <View className="flex-row items-center justify-center">
          <IconButton
            icon={ChevronLeft}
            label={t("common.action.back")}
            disabled={index === 0}
            onPress={() => setIndex(index - 1)}
          />
          <Text numeric>
            {index + 1} / {count}
          </Text>
          <IconButton
            icon={ChevronRight}
            label={t("common.action.next")}
            disabled={index >= count - 1}
            onPress={() => setIndex(index + 1)}
          />
        </View>
      )}
      <NativePage
        {...props}
        pageIndex={index}
        onPageCount={({ nativeEvent }) => {
          setCount(nativeEvent.count);
          setIndex((current) => Math.min(current, nativeEvent.count - 1));
        }}
        style={styles.page}
        accessible
        accessibilityRole="image"
      />
    </>
  );
}
