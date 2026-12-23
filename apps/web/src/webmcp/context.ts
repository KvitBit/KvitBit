import type { LocalStore } from "@kvitbit/ui-port/local";
import type * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import type * as Schema from "effect/Schema";
import type { ToolLockRegistry } from "./register";

export interface ModelContextTool {
  readonly name: string;
  readonly title?: string;
  readonly description: string;
  readonly inputSchema?: object;
  readonly outputSchema?: object;
  readonly annotations?: {
    readonly readOnlyHint?: boolean;
    readonly untrustedContentHint?: boolean;
    readonly consequentialHint?: boolean;
  };
  readonly execute: (
    input: Schema.JsonObject,
    options?: { readonly signal?: AbortSignal },
  ) => Promise<unknown>;
}

export interface ModelContext {
  readonly registerTool: (
    tool: ModelContextTool,
    options: { readonly signal: AbortSignal },
  ) => Promise<void>;
}

interface WebMcpDocument {
  readonly modelContext?: Partial<ModelContext>;
}

export const detectModelContext = (
  source: WebMcpDocument | undefined,
): ModelContext | undefined => {
  const context = source?.modelContext;
  if (!Predicate.isFunction(context?.registerTool)) return undefined;
  return { registerTool: context.registerTool.bind(context) };
};

export type RunTool = <Value, Failure>(
  effect: Effect.Effect<Value, Failure, LocalStore>,
  options: { readonly signal: AbortSignal },
) => Promise<Value>;

export interface ToolNavigation {
  readonly sequence: () => number;
  readonly open: (path: string, expectedSequence: number) => void;
}

export interface BrowserTools {
  readonly run: RunTool;
  readonly navigation: ToolNavigation;
  readonly locks?: ToolLockRegistry;
}

declare global {
  interface Document extends WebMcpDocument {}
}
