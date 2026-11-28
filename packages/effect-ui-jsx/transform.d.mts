import type { PositionEncoding, TransformResult } from "ts-content-mapper";

export function transformEtsx(
  content: string,
  options?: { readonly fileName?: string; readonly positionEncoding?: PositionEncoding },
): TransformResult;
