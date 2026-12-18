/** In-app receipt camera for devices whose system camera does not answer IMAGE_CAPTURE. */
import { CameraView } from "expo-camera";
import Camera from "lucide-react-native/icons/camera";
import X from "lucide-react-native/icons/x";
import { useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { Button, FullScreenModal, IconButton } from "../../ui";
import { useInsetPadding } from "../../ui/safe-area";
import { runFeatureEffect } from "../ui-effect";
import {
  attachCameraHost,
  capturePhoto,
  closePhotoRequest,
  type PhotoRequest,
} from "./in-app-camera";

export function InAppCameraHost() {
  const [request, setRequest] = useState<PhotoRequest | null>(null);
  useEffect(() => attachCameraHost(setRequest), []);
  if (request === null) return null;
  return <InAppCameraModal request={request} />;
}

export function InAppCameraModal({ request }: { readonly request: PhotoRequest }) {
  const { local } = useI18n();
  const camera = useRef<CameraView>(null);
  const [busy, setBusy] = useState(false);
  // The preview stays full-bleed; only the controls row clears the home indicator and side cutouts.
  const controls = useInsetPadding({ base: 16, edges: ["bottom", "left", "right"] });
  const finish = (uri: string | null) => closePhotoRequest({ request, uri });
  const shoot = () => {
    if (busy === true) return;
    setBusy(true);
    runFeatureEffect(capturePhoto(request, camera.current));
  };
  return (
    <FullScreenModal visible animationType="slide" onClose={() => finish(null)}>
      <View className="flex-1 bg-black">
        <View className="flex-1">
          <CameraView
            ref={camera}
            style={StyleSheet.absoluteFill}
            facing="back"
            testID="in-app-camera"
          />
        </View>
        <View className="flex-row items-center justify-between" style={controls}>
          <IconButton
            icon={X}
            label={local({
              cs: "Zavřít fotoaparát",
              en: "Close camera",
              pl: "Zamknij aparat",
              sk: "Zavrieť fotoaparát",
              uk: "Закрити камеру",
              vi: "Đóng máy ảnh",
            })}
            onPress={() => finish(null)}
          />
          <Button
            icon={Camera}
            label={local({
              cs: "Vyfotit",
              en: "Take photo",
              pl: "Zrób zdjęcie",
              sk: "Odfotiť",
              uk: "Зробити фото",
              vi: "Chụp ảnh",
            })}
            disabled={busy}
            onPress={shoot}
            testID="in-app-camera-shutter"
          />
        </View>
      </View>
    </FullScreenModal>
  );
}
