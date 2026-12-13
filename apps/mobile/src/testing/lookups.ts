interface LookupFixtures {
  readonly workspace?: { readonly revision: number };
  readonly branding?: { readonly revision: number };
  readonly series?: ReadonlyArray<{ readonly id: string }>;
  readonly bankAccounts?: ReadonlyArray<{ readonly id: string }>;
  readonly templates?: ReadonlyArray<{ readonly id: string }>;
}

const entry = (value: LookupFixtures[keyof LookupFixtures]) =>
  value === undefined ? { _tag: "Denied" } : { _tag: "Fresh", tag: "fixture", value };

/** HTTP fixtures supply only the authorized JSON payloads needed by the screen. */
export const lookupResponse = <A extends LookupFixtures>(values: A) =>
  Response.json({
    workspace: entry(values.workspace),
    series: entry(values.series),
    bankAccounts: entry(values.bankAccounts),
    branding: entry(values.branding),
    templates: entry(values.templates),
    taxDefaults: { _tag: "Denied" },
  });
