import type { WorkspaceId } from "@kvitbit/domain";
import {
  type ImportFile,
  type ImportInspection,
  type ImportSelection,
  toggleImportCategory,
} from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import { type Client, type Failure, failureFromUnknown, request } from "../../app/api";
import { apiCommand } from "../../app/commands";
import type { MessageHandlers, PageContext } from "../../app/page";
import { canOpenImport } from "./access";
import { ImportMessage, type Wizard } from "./state";

const uploadHandlers = (
  state: Wizard,
  workspaceId: WorkspaceId,
): Pick<
  Handlers,
  "Choose" | "AddFiles" | "RemoveFile" | "Inspect" | "Inspected" | "InspectFailed"
> => ({
  Choose: ({ provider }) =>
    state._tag === "Choose" ? { model: upload(provider) } : { model: state },
  AddFiles: ({ files }) => {
    if (state._tag !== "Upload" || state.phase !== "idle" || files.length === 0)
      return { model: state };
    const next = new Map(Arr.map(state.files, (file) => [fileIdentity(file), file]));
    for (const file of files) next.set(fileIdentity(file), file);
    return { model: upload(state.provider, [...next.values()], state.picker + 1) };
  },
  RemoveFile: ({ index }) =>
    state._tag === "Upload" && state.phase === "idle"
      ? {
          model: upload(
            state.provider,
            Arr.filter(state.files, (_, i) => i !== index),
            state.picker,
          ),
        }
      : { model: state },
  Inspect: () => {
    if (
      state._tag !== "Upload" ||
      state.phase !== "idle" ||
      !Arr.isReadonlyArrayNonEmpty(state.files)
    )
      return { model: state };
    const { provider, files } = state;
    return {
      model: { ...state, phase: "inspecting", failure: null },
      commands: [
        importCommand(
          "Import.Inspect",
          files,
          (client, payloadFiles) =>
            client.imports.inspect({
              params: { workspaceId },
              payload: { provider, files: payloadFiles },
            }),
          (inspection) => ImportMessage.Inspected({ inspection }),
          (failure) => ImportMessage.InspectFailed({ failure }),
        ),
      ],
    };
  },
  Inspected: ({ inspection }) => {
    if (state._tag !== "Upload" || state.phase !== "inspecting") return { model: state };
    const { provider, files, picker } = state;
    const review = { provider, files, picker, inspection, include: defaultSelection(inspection) };
    return {
      model:
        inspection.lossyWarnings.length > 0
          ? { _tag: "Lossy", ...review }
          : { _tag: "Preview", ...review, details: "closed", failure: null },
    };
  },
  InspectFailed: ({ failure }) =>
    state._tag === "Upload" && state.phase === "inspecting"
      ? { model: { ...state, phase: "idle", failure } }
      : { model: state },
});

interface Return {
  readonly model: Wizard;
  readonly commands?: readonly ReturnType<typeof importCommand>[];
}
type Handlers = MessageHandlers<ImportMessage, Return>;

const reviewHandlers = (
  state: Wizard,
  workspaceId: WorkspaceId,
): Omit<Handlers, keyof ReturnType<typeof uploadHandlers>> => ({
  Back: () => {
    switch (state._tag) {
      case "Lossy":
      case "Preview":
        return { model: upload(state.provider, state.files, state.picker) };
      case "Upload":
        return { model: state.phase === "idle" ? { _tag: "Choose" } : state };
      default:
        return { model: state };
    }
  },
  ReplaceLossy: () => {
    if (state._tag !== "Lossy") return { model: state };
    // Inspection returns one detection per upload in the original order.
    const { detectedFiles } = state.inspection;
    const remaining = Arr.filter(state.files, (_, index) => detectedFiles[index]?.lossy !== true);
    return { model: upload(state.provider, remaining, state.picker) };
  },
  AcceptLossy: () =>
    state._tag === "Lossy" && hasImportSelection(state.include)
      ? { model: { ...state, _tag: "Preview", details: "closed", failure: null } }
      : { model: state },
  SetDetails: ({ details }) =>
    state._tag === "Preview" ? { model: { ...state, details } } : { model: state },
  Include: ({ category }) =>
    state._tag === "Preview"
      ? { model: { ...state, include: toggleImportCategory(state.include, category) } }
      : { model: state },
  Execute: () => {
    if (
      state._tag !== "Preview" ||
      !hasImportSelection(state.include) ||
      !Arr.isReadonlyArrayNonEmpty(state.files)
    )
      return { model: state };
    const { provider, files, picker, inspection, include } = state;
    return {
      model: { _tag: "Running", provider, files, picker, inspection, include },
      commands: [
        importCommand(
          "Import.Execute",
          files,
          (client, payloadFiles) =>
            client.imports.execute({
              params: { workspaceId },
              payload: { provider, files: payloadFiles, include },
            }),
          (result) => ImportMessage.Executed({ result }),
          (failure) => ImportMessage.ExecuteFailed({ failure }),
        ),
      ],
    };
  },
  Executed: ({ result }) =>
    state._tag === "Running" ? { model: { _tag: "Done", result } } : { model: state },
  ExecuteFailed: ({ failure }) =>
    state._tag === "Running"
      ? { model: { ...state, _tag: "Preview", details: "closed", failure } }
      : { model: state },
  Restart: () => ({ model: state._tag === "Done" ? { _tag: "Choose" } : state }),
});

const updateImportImpl = (
  state: Wizard,
  message: ImportMessage,
  ctx: PageContext,
  workspaceId: WorkspaceId | undefined,
): Return => {
  if (!canOpenImport(ctx) || workspaceId === undefined) return { model: state };
  return ImportMessage.match(message, {
    ...uploadHandlers(state, workspaceId),
    ...reviewHandlers(state, workspaceId),
  });
};

export const updateImport: {
  (
    message: ImportMessage,
    ctx: PageContext,
    workspaceId: WorkspaceId | undefined,
  ): (state: Wizard) => Return;
  (
    state: Wizard,
    message: ImportMessage,
    ctx: PageContext,
    workspaceId: WorkspaceId | undefined,
  ): Return;
} = Fn.dual(4, updateImportImpl);

const xmlEncoding = /^<\?xml\s+[^?]*?\bencoding\s*=\s*["']([^"']+)["']/i;

const exportEncoding = (bytes: Uint8Array): string | undefined => {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return "utf-16le";
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return "utf-16be";
  return xmlEncoding.exec(new TextDecoder().decode(bytes.subarray(0, 256)))?.[1];
};

const decodeFile = Effect.fn("Import.decodeFile")((buffer: ArrayBuffer) => {
  const bytes = new Uint8Array(buffer);
  const declared = exportEncoding(bytes);
  const decode = (encoding: string) =>
    Effect.try({
      try: () => new TextDecoder(encoding, { fatal: true }).decode(bytes),
      catch: failureFromUnknown,
    });
  // Unlabelled CSV exports can use the Czech Windows code page.
  return declared === undefined
    ? decode("utf-8").pipe(Effect.catch(() => decode("windows-1250")))
    : decode(declared);
});

const readFile = (file: File) =>
  Effect.tryPromise({
    try: () => file.arrayBuffer(),
    catch: failureFromUnknown,
  }).pipe(
    Effect.flatMap(decodeFile),
    Effect.map((content) => ({ name: file.name, content })),
  );

const importCommand = <A, E>(
  name: string,
  files: readonly [File, ...File[]],
  call: (client: Client, files: readonly [ImportFile, ...ImportFile[]]) => Effect.Effect<A, E>,
  onSuccess: (data: A) => ImportMessage,
  onFailure: (failure: Failure) => ImportMessage,
) =>
  apiCommand(
    ImportMessage,
    name,
    Effect.forEach(files, readFile, { concurrency: 1 }).pipe(
      Effect.flatMap((payload) => request((client) => call(client, payload), onSuccess, onFailure)),
      Effect.catch((failure) => Effect.succeed(onFailure(failure))),
    ),
  );

const defaultSelection = (inspection: ImportInspection): ImportSelection => {
  const counts = inspection.preview;
  const contacts = counts.contactsTotal > 0;
  const documents = contacts && counts.invoicesCount + counts.proformasCount > 0;
  const expenses = counts.expensesCount > 0;
  return {
    contacts,
    documents,
    expenses,
    payments: counts.paymentsCount > 0 && (documents || expenses),
  };
};

export const hasImportSelection = (include: ImportSelection): boolean =>
  include.contacts || include.documents || include.payments || include.expenses;

const upload = (
  provider: Extract<Wizard, { _tag: "Upload" }>["provider"],
  files: ReadonlyArray<File> = [],
  picker = 0,
): Extract<Wizard, { _tag: "Upload" }> => ({
  _tag: "Upload",
  provider,
  files,
  picker,
  phase: "idle",
  failure: null,
});

const fileIdentity = (file: File) => `${file.size}:${file.lastModified}:${file.name}`;
