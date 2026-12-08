import type { WorkspaceId } from "@kvitbit/domain/contract";
import type { makeApiRunner } from "../../runtime/api-runtime";
import { usePriceList } from "./use-price-list";

export function PriceListProbe({
  api,
  workspaceId,
  sink,
}: {
  readonly api: ReturnType<typeof makeApiRunner>;
  readonly workspaceId: WorkspaceId;
  readonly sink: (value: ReturnType<typeof usePriceList>) => void;
}) {
  const value = usePriceList({
    api,
    workspaceId,
    owner: "test-owner",
    writable: true,
    searchText: "",
    includeArchived: false,
  });
  sink(value);
  return null;
}
