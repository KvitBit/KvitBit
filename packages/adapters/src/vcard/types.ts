/** Contact fields carried by a vCard. Country is ISO 3166-1 alpha-2 when known. */
export interface VCardContact {
  readonly uid: string | null;
  readonly name: string; // FN
  readonly organization: string | null; // ORG (first component)
  readonly street: string | null;
  readonly city: string | null;
  readonly postalCode: string | null;
  readonly country: string | null;
  readonly emails: ReadonlyArray<string>;
  readonly phone: string | null;
  readonly note: string | null;
  readonly revision: string | null; // REV, ISO 8601 timestamp
  readonly ico: string | null; // X-KVITBIT-ICO
  readonly dic: string | null; // X-KVITBIT-DIC
  readonly legalForm: string | null; // X-KVITBIT-LEGAL-FORM
  readonly roles: ReadonlyArray<string>; // X-KVITBIT-ROLES, comma separated on the wire
  readonly extra: ReadonlyArray<VCardProperty>; // unknown properties, passed through
}

/** One unfolded content line: NAME;PARAM=VALUE:value (group prefix kept in name). */
export interface VCardProperty {
  readonly name: string;
  readonly params: ReadonlyArray<readonly [string, string]>;
  readonly value: string; // raw (still escaped) value
}
