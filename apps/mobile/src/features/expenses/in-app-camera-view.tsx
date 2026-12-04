/** In-app receipt camera for devices whose system camera does not answer IMAGE_CAPTURE. */
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { CameraView } from "expo-camera";
import { Camera, X } from "lucide-react-native";
import { useEffect, useRef, useState } from "react";
import { Modal, StyleSheet, View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { fromMobilePromise } from "../../runtime/request-intent";
import { Button, IconButton } from "../../ui";
import { runFeatureEffect } from "../ui-effect";
import { attachCameraHost, type PhotoRequest } from "./in-app-camera";

export function InAppCameraHost() {
  const [request, setRequest] = useState<PhotoRequest | null>(null);
  useEffect(() => attachCameraHost(setRequest), []);
  if (request === null) return null;
  return <InAppCameraModal request={request} />;
}

function InAppCameraModal({ request }: { readonly request: PhotoRequest }) {
  const { local } = useI18n();
  const camera = useRef<CameraView>(null);
  const [busy, setBusy] = useState(false);
  const finish = (uri: string | null) => {
    Deferred.doneUnsafe(request, Effect.succeed(uri));
  };
  const shoot = () => {
    const view = camera.current;
    if (view === null || busy === true) return;
    setBusy(true);
    runFeatureEffect(
      fromMobilePromise(() => view.takePictureAsync({ quality: 0.85 })).pipe(
        Effect.map((photo) => photo.uri),
        Effect.orElseSucceed(() => null),
        Effect.tap((uri) => Effect.sync(() => finish(uri))),
      ),
    );
  };
  return (
    <Modal visible animationType="slide" onRequestClose={() => finish(null)}>
      <View className="flex-1 bg-black">
        <View className="flex-1">
          <CameraView
            ref={camera}
            style={StyleSheet.absoluteFill}
            facing="back"
            testID="in-app-camera"
          />
        </View>
        <View className="flex-row items-center justify-between p-4">
          <IconButton
            icon={X}
            label={local({ cs: "Zavřít fotoaparát", en: "Close camera" })}
            onPress={() => finish(null)}
          />
          <Button
            icon={Camera}
            label={local({ cs: "Vyfotit", en: "Take photo" })}
            disabled={busy}
            onPress={shoot}
            testID="in-app-camera-shutter"
          />
        </View>
      </View>
    </Modal>
  );
}
