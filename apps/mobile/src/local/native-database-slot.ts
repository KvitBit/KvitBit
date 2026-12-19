import type {
  LocalCoordinationShape,
  LocalPersistenceShape,
  StorageError,
} from "@kvitbit/ui-port/local";
import type * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import type { CaptureBinding } from "../platform/capture/capture-binding";

export interface NativeDatabase {
  readonly persistence: LocalPersistenceShape;
  readonly capture: CaptureBinding;
  readonly coordinate: (base: LocalCoordinationShape) => LocalCoordinationShape;
}

export type NativeDatabaseOpener = () => Effect.Effect<NativeDatabase, StorageError, Scope.Scope>;

let nativeOpener: NativeDatabaseOpener | null = null;

export const registerNativeDatabase = (opener: NativeDatabaseOpener): void => {
  nativeOpener = opener;
};

export const nativeDatabaseOpener = (): NativeDatabaseOpener | null => nativeOpener;
