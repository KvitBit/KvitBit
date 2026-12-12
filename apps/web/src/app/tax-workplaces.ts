import { TAX_WORKPLACES, TaxOfficeCode, workplaceOffice } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";

const isOffice = Schema.is(TaxOfficeCode);
export const workplaceOptions = ({
  office,
  current,
}: {
  readonly office: string | null;
  readonly current: string;
}) => {
  const rows = isOffice(office) ? TAX_WORKPLACES[office] : Arr.flatten(Rec.values(TAX_WORKPLACES));
  const options = Arr.map(rows, ([value, name]) => ({ value, label: `${name} (${value})` }));
  // Keep a saved historic code visible and clearable even if the directory no longer lists it.
  return current !== "" && workplaceOffice(current) === undefined
    ? [{ value: current, label: current }, ...options]
    : options;
};
