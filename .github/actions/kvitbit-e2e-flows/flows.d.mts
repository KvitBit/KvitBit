export declare const KVITBIT_E2E_STATUS_CONTEXT: "Kvitbit E2E";
export declare const KVITBIT_E2E_STATUS_MAX_LENGTH: number;
export declare const KVITBIT_E2E_SUPERSEDED_DESCRIPTION: string;
export declare const KVITBIT_E2E_FLOW_IDS: readonly [
  "public-auth",
  "workspace-team",
  "invoicing",
  "proforma-credit",
  "templates-recurring",
  "expenses",
  "contacts-pricelist",
  "payments-reminders",
  "share-links",
  "reports-exports",
  "settings-api-mcp",
  "pwa-ui",
  "roles-rbac",
  "locale-cs",
];
export declare const KVITBIT_E2E_FLOW_SHORT_CODES: Readonly<Record<KvitbitE2EFlowId, string>>;
export type KvitbitE2EFlowId = (typeof KVITBIT_E2E_FLOW_IDS)[number];

export type FlowSelectionResult =
  | {
      readonly ok: true;
      readonly kind: "none" | "all" | "subset";
      readonly flows: string;
      readonly selected: ReadonlyArray<KvitbitE2EFlowId>;
      readonly runE2E: boolean;
    }
  | {
      readonly ok: false;
      readonly error: string;
    };

export declare function sortUniqueFlowIds(
  ids: ReadonlyArray<string>,
): ReadonlyArray<KvitbitE2EFlowId>;
export declare function validFlowListMessage(): string;
export declare function parseFlowTokens(tokens: ReadonlyArray<string>): FlowSelectionResult;
export declare function parseFlowsInput(raw: string | undefined): FlowSelectionResult;
export declare function parsePrBodyE2EFlows(body: string | undefined): FlowSelectionResult;
export declare function encodeFlowShortCodes(flowIds: ReadonlyArray<string>): string;
export declare function decodeFlowShortCodes(
  encoded: string | undefined,
): ReadonlyArray<KvitbitE2EFlowId>;
export declare function formatPassedStatusDescription(passedFlowIds: ReadonlyArray<string>): string;
export declare function parsePassedFlowsFromStatusDescription(
  description: string | undefined,
): ReadonlyArray<KvitbitE2EFlowId>;
export declare function computeMissingFlows(
  requestedFlowIds: ReadonlyArray<string>,
  passedFlowIds: ReadonlyArray<string>,
): ReadonlyArray<KvitbitE2EFlowId>;
