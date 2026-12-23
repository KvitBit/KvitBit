import type { Dphdp3Field } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import type { SelfAssessedChannel } from "./ledger";
import type { XmlElement } from "./xml";

type Field = Omit<Dphdp3Field, "valueCzk">;

export interface ChannelRowSpec {
  readonly channel: SelfAssessedChannel;
  readonly standardRow: number;
  readonly reducedRow: number;
  readonly standard: { readonly base: string; readonly tax: string };
  readonly reduced: { readonly base: string; readonly tax: string };
}

const output = (row: number, base: string, tax: string): ReadonlyArray<Field> => [
  { row, record: "Veta1", column: "base", attribute: base },
  { row, record: "Veta1", column: "tax", attribute: tax },
];

const deduction = (row: number, base: string, amount: string): ReadonlyArray<Field> => [
  { row, record: "Veta4", column: "base", attribute: base },
  { row, record: "Veta4", column: "deduction", attribute: amount },
];

// The standard-rate row is followed by its reduced-rate counterpart.
export const CHANNEL_ROWS: ReadonlyArray<ChannelRowSpec> = [
  {
    channel: "eu_goods",
    standardRow: 3,
    reducedRow: 4,
    standard: { base: "p_zb23", tax: "dan_pzb23" },
    reduced: { base: "p_zb5", tax: "dan_pzb5" },
  },
  {
    channel: "eu_services",
    standardRow: 5,
    reducedRow: 6,
    standard: { base: "p_sl23_e", tax: "dan_psl23_e" },
    reduced: { base: "p_sl5_e", tax: "dan_psl5_e" },
  },
  {
    channel: "domestic",
    standardRow: 10,
    reducedRow: 11,
    standard: { base: "rez_pren23", tax: "dan_rpren23" },
    reduced: { base: "rez_pren5", tax: "dan_rpren5" },
  },
  {
    channel: "third_country",
    standardRow: 12,
    reducedRow: 13,
    standard: { base: "p_sl23_z", tax: "dan_psl23_z" },
    reduced: { base: "p_sl5_z", tax: "dan_psl5_z" },
  },
];

// Form order differs from XML order, especially for the deduction bases and amounts.
const fields: ReadonlyArray<Field> = [
  ...output(1, "obrat23", "dan23"),
  ...output(2, "obrat5", "dan5"),
  ...EffectArray.flatMap(CHANNEL_ROWS, (spec) => [
    ...output(spec.standardRow, spec.standard.base, spec.standard.tax),
    ...output(spec.reducedRow, spec.reduced.base, spec.reduced.tax),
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
