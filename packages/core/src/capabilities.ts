import type {
  BankMovements,
  Contacts,
  Documents,
  Expenses,
  Payments,
  PriceList,
  PublicShareLinks,
  Reports,
  TaxProfiles,
  Templates,
  Workspaces,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Rec from "effect/Record";
import type { AddressBooks } from "./modules/addressBooks/service";
import type { PushDevices } from "./modules/notifications/devices";
import type { Inbox } from "./modules/notifications/inbox";
import type { PersonalWebhooks } from "./modules/notifications/personal-webhooks";
import type { Webhooks } from "./modules/notifications/webhooks";
import type { WorkspaceAlertPreferences } from "./modules/notifications/workspace-preferences";

type CorePortOperations = {
  readonly Workspaces: Workspaces["Service"];
  readonly Documents: Documents["Service"];
  readonly Contacts: Contacts["Service"];
  readonly PriceList: PriceList["Service"];
  readonly Expenses: Expenses["Service"];
  readonly Templates: Templates["Service"];
  readonly Payments: Payments["Service"];
  readonly BankMovements: BankMovements["Service"];
  readonly PublicShareLinks: PublicShareLinks["Service"];
  readonly Reports: Reports["Service"];
  readonly AddressBooks: AddressBooks["Service"];
  readonly TaxProfiles: TaxProfiles["Service"];
  readonly Inbox: Inbox["Service"];
  readonly WorkspaceAlertPreferences: WorkspaceAlertPreferences["Service"];
  readonly Webhooks: Webhooks["Service"];
  readonly PersonalWebhooks: PersonalWebhooks["Service"];
  readonly PushDevices: PushDevices["Service"];
};

type OperationPort = "user" | "runtime";

type CoreCatalog = {
  readonly [Service in keyof CorePortOperations]: {
    readonly [Method in keyof CorePortOperations[Service]]: OperationPort;
  };
};

/** Caller-facing ports and their internal helpers. Port additions require an explicit entry. */
const corePorts = {
  Workspaces: {
    create: "user",
    provision: "user",
    listMine: "user",
    enter: "runtime",
    acceptInvitation: "user",
    lookupCompany: "user",
    peekInvitation: "user",
    current: "user",
    updateIssuingEntity: "user",
    updateSettings: "user",
    saveBankAccount: "user",
    removeBankAccount: "user",
    configureSeries: "user",
    listSeries: "user",
    setBrandingImage: "user",
    brandingImage: "user",
    removeBrandingImage: "user",
    previewBranding: "user",
    members: "user",
    invitations: "user",
    invite: "user",
    resendInvitation: "user",
    revokeInvitation: "user",
    setRole: "user",
    leave: "user",
    transferOwnership: "user",
    close: "user",
    recordAccessEvent: "runtime",
  },
  Documents: {
    preview: "user",
    createDraft: "user",
    discardDraft: "user",
    issue: "user",
    importHistorical: "runtime",
    edit: "user",
    lock: "user",
    unlock: "user",
    cancel: "user",
    correct: "user",
    issueFinalInvoice: "user",
    send: "user",
    previewSend: "user",
    previewFinalInvoice: "user",
    previewCorrection: "user",
    pdf: "user",
    get: "user",
    list: "user",
    history: "user",
  },
  Contacts: {
    fromIco: "user",
    save: "user",
    archive: "user",
    get: "user",
    findByIco: "runtime",
    search: "user",
  },
  PriceList: {
    save: "user",
    archive: "user",
    list: "user",
  },
  Expenses: {
    record: "user",
    edit: "user",
    remove: "user",
    attach: "user",
    detach: "user",
    attachment: "user",
    get: "user",
    list: "user",
  },
  Templates: {
    save: "user",
    archive: "user",
    schedule: "user",
    resume: "user",
    use: "user",
    previewUse: "user",
    get: "user",
    list: "user",
    runs: "user",
  },
  Payments: {
    record: "user",
    remove: "user",
    listFor: "user",
  },
  BankMovements: {
    listFeeds: "user",
    getFeed: "user",
    updateFeed: "user",
    rotateFeed: "user",
    listInboundLogs: "user",
    list: "user",
    get: "user",
    allocate: "user",
    ignore: "user",
    ignoreRemainder: "user",
    reopen: "user",
    ingestEmail: "runtime",
  },
  PublicShareLinks: {
    create: "user",
    revoke: "user",
    views: "user",
    open: "user",
    pdf: "user",
    logo: "user",
  },
  Reports: {
    run: "user",
    taxExportPreview: "user",
    taxExportFile: "user",
    export: "user",
    dashboard: "user",
    fxRate: "user",
    startExport: "user",
    getExport: "user",
    exportFile: "user",
  },
  AddressBooks: {
    list: "user",
    get: "user",
    create: "user",
    update: "user",
    remove: "user",
    getBackend: "user",
    setBackend: "user",
    browse: "user",
    adopt: "user",
    refresh: "user",
  },
  TaxProfiles: {
    defaults: "user",
    get: "user",
    save: "user",
  },
  Inbox: {
    list: "user",
    unreadCount: "user",
    markRead: "user",
    markAllRead: "user",
    preferences: "user",
    setPreferences: "user",
  },
  WorkspaceAlertPreferences: {
    get: "user",
    set: "user",
  },
  Webhooks: {
    list: "user",
    create: "user",
    update: "user",
    remove: "user",
    test: "user",
    rotateSecret: "user",
    expirePreviousSecret: "user",
    listDeliveries: "user",
    redeliver: "user",
  },
  PersonalWebhooks: {
    list: "user",
    create: "user",
    update: "user",
    remove: "user",
    test: "user",
    rotateSecret: "user",
    expirePreviousSecret: "user",
    listDeliveries: "user",
    redeliver: "user",
  },
  PushDevices: {
    list: "user",
    register: "user",
    revoke: "user",
    sendTest: "user",
  },
} satisfies CoreCatalog;

type OperationId<Port extends OperationPort> = {
  [Service in keyof typeof corePorts]: {
    [Method in keyof (typeof corePorts)[Service]]: (typeof corePorts)[Service][Method] extends Port
      ? `${Service}.${Method & string}`
      : never;
  }[keyof (typeof corePorts)[Service]];
}[keyof typeof corePorts];

export type CoreOperationId = OperationId<"user">;
export type RuntimePortOperationId = OperationId<"runtime">;

const assignments = Arr.flatMap(
  Rec.toEntries(corePorts),
  ([service, methods]: readonly [string, Readonly<Record<string, OperationPort>>]) =>
    Arr.map(Rec.toEntries(methods), ([method, port]) => ({ id: `${service}.${method}`, port })),
);

export const userOperationPort = Arr.map(
  Arr.filter(assignments, ({ port }) => port === "user"),
  ({ id }) => id,
);

export const runtimePortOperations = Arr.map(
  Arr.filter(assignments, ({ port }) => port === "runtime"),
  ({ id }) => id,
);
