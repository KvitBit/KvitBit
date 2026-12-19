import * as Context from "effect/Context";
import type * as Option from "effect/Option";
import type { CaptureStorage } from "./capture-storage-port";

export interface CaptureStamps {
  readonly getItem: (key: string) => Promise<string | null>;
  readonly setItem: (key: string, value: string) => Promise<void>;
  readonly removeItem: (key: string) => Promise<void>;
}

export interface CaptureBinding {
  readonly storage: CaptureStorage;
  readonly stamps: CaptureStamps;
  readonly transition: <A>(work: () => Promise<A>) => Promise<A>;
  readonly retire: (keep: string | null, shared: boolean) => Promise<void>;
}

/** Effect service carrying the active native SQLite capture binding when present. */
export class CaptureRuntime extends Context.Service<
  CaptureRuntime,
  Option.Option<CaptureBinding>
>()("@kvitbit/mobile/platform/capture/capture-binding/CaptureRuntime") {}
