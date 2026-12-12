import type { Dphdp3Field } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import type { XmlElement } from "./xml";

type Field = Omit<Dphdp3Field, "valueCzk">;

const output = (row: number, base: string, tax: string): ReadonlyArray<Field> => [
  { row, record: "Veta1", column: "base", attribute: base },
  { row, record: "Veta1", column: "tax", attribute: tax },
];

const deduction = (row: number, base: string, amount: string): ReadonlyArray<Field> => [
  { row, record: "Veta4", column: "base", attribute: base },
  { row, record: "Veta4", column: "deduction", attribute: amount },
];

// The standard-rate row is followed by its reduced-rate counterpart.
export const CHANNEL_ROWS = [
  ["eu_goods", 3, "p_zb23", "dan_pzb23", "p_zb5", "dan_pzb5"],
  ["eu_services", 5, "p_sl23_e", "dan_psl23_e", "p_sl5_e", "dan_psl5_e"],
  ["domestic", 10, "rez_pren23", "dan_rpren23", "rez_pren5", "dan_rpren5"],
  ["third_country", 12, "p_sl23_z", "dan_psl23_z", "p_sl5_z", "dan_psl5_z"],
] as const;

// Form order differs from XML order, especially for the deduction bases and amounts.
const fields: ReadonlyArray<Field> = [
  ...output(1, "obrat23", "dan23"),
  ...output(2, "obrat5", "dan5"),
  ...EffectArray.flatMap(CHANNEL_ROWS, ([, first, base, tax, reducedBase, reducedTax]) => [
    ...output(first, base, tax),
    ...output(first + 1, reducedBase, reducedTax),
  ]),
  { row: 20, record: "Veta2", column: "base", attribute: "dod_zb" },
  { row: 21, record: "Veta2", column: "base", attribute: "pln_sluzby" },
  { row: 25, record: "Veta2", column: "base", attribute: "pln_rez_pren" },
  { row: 26, record: "Veta2", column: "base", attribute: "pln_ost" },
  ...deduction(40, "pln23", "odp_tuz23_nar"),
  ...deduction(41, "pln5", "odp_tuz5_nar"),
  ...deduction(43, "nar_zdp23", "od_zdp23"),
  ...deduction(44, "nar_zdp5", "od_zdp5"),
  { row: 46, record: "Veta4", column: "total", attribute: "odp_sum_nar" },
  { row: 62, record: "Veta6", column: "total", attribute: "dan_zocelk" },
  { row: 63, record: "Veta6", column: "total", attribute: "odp_zocelk" },
  { row: 64, record: "Veta6", column: "total", attribute: "dano_da" },
  { row: 65, record: "Veta6", column: "total", attribute: "dano_no" },
  { row: 66, record: "Veta6", column: "total", attribute: "dano" },
];

/** Read the final attributes so differences, rounding and explicit zero ř.66 match the file. */
export const previewRows = (body: ReadonlyArray<XmlElement>): ReadonlyArray<Dphdp3Field> => {
  const records = new Map(EffectArray.map(body, (v) => [v.name, new Map(v.attrs)] as const));
  return EffectArray.flatMap(fields, (field) => {
    const valueCzk = records.get(field.record)?.get(field.attribute);
    return valueCzk === undefined ? [] : [{ ...field, valueCzk }];
  });
};
