import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Effect from "effect/Effect";
import type { CaptureStorage } from "./capture-storage-port";

export interface CaptureBinding {
  readonly storage: CaptureStorage;
  readonly stamps: Pick<typeof AsyncStorage, "getItem" | "setItem" | "removeItem">;
  readonly transition: <A>(work: () => Promise<A>) => Promise<A>;
  readonly retire: (keep: string | null, shared: boolean) => Promise<void>;
}

// The native database scope owns the bridge. Neither PWA nor legacy builds install it.
const bindings = new Set<CaptureBinding>();
export const currentBinding = () => bindings.values().next().value;
export const captureStamps = () => currentBinding()?.stamps ?? AsyncStorage;
export const bindCapture = (next: CaptureBinding) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      bindings.add(next);
    }),
    () =>
      Effect.sync(() => {
        bindings.delete(next);
      }),
  );
