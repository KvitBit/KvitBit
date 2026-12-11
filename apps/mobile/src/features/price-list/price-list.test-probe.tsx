import type { WorkspaceId } from "@kvitbit/domain/contract";
import type { ApiRunner } from "../../runtime/api-runtime";
import { usePriceList } from "./use-price-list";

export function PriceListProbe({
  api,
  workspaceId,
  sink,
}: {
  readonly api: ApiRunner;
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
