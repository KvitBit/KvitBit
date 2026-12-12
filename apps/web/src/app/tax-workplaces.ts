import { TAX_WORKPLACES, TaxOfficeCode } from "@kvitbit/domain/contract";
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
  // Settings may hold a historical or mismatched code from the former free-text field.
  return current !== "" && !Arr.some(options, (item) => item.value === current)
    ? [{ value: current, label: current }, ...options]
    : options;
};
