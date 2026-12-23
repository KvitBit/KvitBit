import {
  AddressBookInput,
  type AddressBookView,
  type ContactsBackendSetting,
} from "@kvitbit/api-contract";
import { AddressBookId, type WorkspaceId } from "@kvitbit/domain/contract";
import { Api } from "@kvitbit/ui-port";
import { Autosave, type AutosaveInput, type AutosaveStep } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { type Failure, request } from "../../app/api";
import { autosaveCommands, autosaveFailure, autosaveGate } from "../../app/autosave";
import { apiCommand } from "../../app/commands";
import {
  canManageWorkspaceSettings,
  canSwitchContactsBackend,
  type MessageHandlers,
  type PageContext,
  type PageReturn,
} from "../../app/page";
import * as Remote from "../../app/remote";
import {
  type AddressBookDraft,
  canEditSettings,
  Message,
  type Model,
  type SettingsSection,
} from "./state";

const initialAddressBookEditor: Model["addressBookEditor"] = {
  open: false,
  bookId: null,
  detail: Remote.idle,
  draft: {
    name: "",
    url: "",
    kind: "carddav",
    username: "",
    password: "",
    clearCredentials: false,
  },
  busy: false,
  dirty: false,
  confirming: false,
  failure: null,
  createKey: null,
  autosave: Autosave.init("debounced"),
};

const loadAddressBooks = (workspaceId: WorkspaceId, seq: number) =>
  apiCommand(
    Message,
    "Settings.LoadAddressBooks",
    request(
      (client) => client.addressBooks.list({ params: { workspaceId } }),
      (data): Message => Message.GotAddressBooks({ seq, data }),
      (failure) => Message.FailedAddressBooks({ seq, failure }),
    ),
  );

const loadContactsBackend = (workspaceId: WorkspaceId, seq: number) =>
  apiCommand(
    Message,
    "Settings.LoadContactsBackend",
    request(
      (client) => client.addressBooks.getBackend({ params: { workspaceId } }),
      (data): Message => Message.GotContactsBackend({ seq, data }),
      (failure) => Message.FailedContactsBackend({ seq, failure }),
    ),
  );

const switchBackend = (workspaceId: WorkspaceId, setting: ContactsBackendSetting) =>
  apiCommand(
    Message,
    "Settings.SwitchContactsBackend",
    request(
      (client) => client.addressBooks.setBackend({ params: { workspaceId }, payload: setting }),
      (saved): Message => Message.SwitchedContactsBackend({ setting: saved }),
      (failure) => Message.FailedContactsBackendSwitch({ failure }),
    ),
  );

const loadBook = (workspaceId: WorkspaceId, bookId: string, seq: number) =>
  apiCommand(
    Message,
    "Settings.LoadAddressBook",
    request(
      (client) =>
        client.addressBooks.get({ params: { workspaceId, bookId: AddressBookId.make(bookId) } }),
      (book): Message => Message.GotAddressBook({ seq, book }),
      (failure) => Message.FailedAddressBook({ seq, failure }),
    ),
  );

const isAddressBookInput = Schema.is(AddressBookInput);

export const addressBookPayload = (draft: AddressBookDraft) => {
  const name = Str.trim(draft.name);
  const url = Str.trim(draft.url);
  if (name === "" || url === "") return;
  if (!draft.clearCredentials && draft.username === "" && draft.password !== "") return;

  const fields = { name, url, kind: draft.kind };
  let payload:
    | typeof fields
    | (typeof fields & { readonly credentials: null })
    | (typeof fields & {
        readonly credentials: { readonly username: string; readonly password: string };
      });
  if (draft.clearCredentials) {
    payload = { ...fields, credentials: null };
  } else if (draft.username === "") {
    payload = fields;
  } else {
    payload = { ...fields, credentials: { username: draft.username, password: draft.password } };
  }
  return isAddressBookInput(payload) ? payload : undefined;
};

const EMPTY_TARGET = { _tag: "Kinds", kinds: [] } as const;

const bookAutosaveGate = (draft: AddressBookDraft) =>
  autosaveGate({
    valid: addressBookPayload(draft) !== undefined,
    pending: [],
    target: EMPTY_TARGET,
  });

const saveBook = (
  workspaceId: WorkspaceId,
  payload: NonNullable<ReturnType<typeof addressBookPayload>>,
  book: AddressBookView | undefined,
  createKey: string | null,
  seq?: number,
) => {
  if (book === undefined) {
    return apiCommand(
      Message,
      "Settings.CreateAddressBook",
      Effect.flatMap(createKey === null ? Api.uuidV7 : Effect.succeed(createKey), (key) =>
        request(
          (client) =>
            client.addressBooks.create({
              params: { workspaceId },
              headers: Api.idempotencyHeaders(key),
              payload,
            }),
          (saved): Message => Message.SavedAddressBook({ book: saved }),
          (failure) => Message.FailedAddressBookMutation({ failure, createKey: key }),
        ),
      ),
    );
  }
  return apiCommand(
    Message,
    "Settings.UpdateAddressBook",
    request(
      (client) =>
        client.addressBooks.update({
          params: { workspaceId, bookId: book.id },
          headers: Api.ifMatchHeaders(book.revision),
          payload,
        }),
      (saved): Message => Message.SavedAddressBook({ book: saved, seq }),
      (failure) =>
        Message.FailedAddressBookMutation({ failure, createKey: null, seq, bookId: book.id }),
    ),
  );
};

const removeBook = (workspaceId: WorkspaceId, book: AddressBookView) =>
  apiCommand(
    Message,
    "Settings.RemoveAddressBook",
    request(
      (client) =>
        client.addressBooks.remove({
          params: { workspaceId, bookId: book.id },
          headers: Api.ifMatchHeaders(book.revision),
        }),
      (): Message => Message.RemovedAddressBook({ bookId: book.id }),
      (failure) => Message.FailedAddressBookMutation({ failure, createKey: null }),
    ),
  );

type Result = PageReturn<Model, Message>;
type Handlers = MessageHandlers<Message, Result>;

const replaceBooks = (
  model: Model,
  update: (books: ReadonlyArray<AddressBookView>) => ReadonlyArray<AddressBookView>,
): Result => {
  const books = Remote.dataOf(model.addressBooks);
  return {
    model: {
      ...model,
      addressBooks:
        books === undefined
          ? model.addressBooks
          : { _tag: "Loaded", seq: Remote.seqOf(model.addressBooks) + 1, data: update(books) },
      addressBookEditor: {
        ...initialAddressBookEditor,
        detail: model.addressBookEditor.detail,
        autosave: Autosave.reloaded(model.addressBookEditor.autosave),
      },
    },
  };
};

const editBook =
  (model: Model) =>
  (patch: Partial<Model["addressBookEditor"]>): Result => ({
    model: { ...model, addressBookEditor: { ...model.addressBookEditor, ...patch } },
  });

const bookLoadHandlers = (
  model: Model,
  onSection: boolean,
  canList: boolean,
  id: WorkspaceId | undefined,
) =>
  ({
    GotAddressBooks: ({ seq, data }) => ({
      model: { ...model, addressBooks: Remote.succeed(model.addressBooks, seq, data) },
    }),
    FailedAddressBooks: ({ seq, failure }) => ({
      model: { ...model, addressBooks: Remote.fail(model.addressBooks, seq, failure) },
    }),
    GotContactsBackend: ({ seq, data }) => ({
      model: { ...model, contactsBackend: Remote.succeed(model.contactsBackend, seq, data) },
    }),
    FailedContactsBackend: ({ seq, failure }) => ({
      model: { ...model, contactsBackend: Remote.fail(model.contactsBackend, seq, failure) },
    }),
    RetryAddressBooks: () => {
      if (!onSection || id === undefined || model.addressBookEditor.open) return { model };
      const contactsBackend = Remote.load(model.contactsBackend);
      const addressBooks = canList ? Remote.load(model.addressBooks) : model.addressBooks;
      const commands = [loadContactsBackend(id, Remote.seqOf(contactsBackend))];
      if (canList) commands.push(loadAddressBooks(id, Remote.seqOf(addressBooks)));
      return { model: { ...model, contactsBackend, addressBooks }, commands };
    },
  }) satisfies Partial<Handlers>;

const applyBookAutosaveStep = (
  model: Model,
  step: AutosaveStep<Failure>,
  id: WorkspaceId | undefined,
): Result => {
  const editor = model.addressBookEditor;
  const current = Remote.dataOf(editor.detail);
  const payload = addressBookPayload(editor.draft);
  const next: Model = {
    ...model,
    addressBookEditor: {
      ...editor,
      autosave: step.state,
      failure: step.directive._tag === "Write" ? null : editor.failure,
    },
  };
  if (id === undefined || current?.id !== editor.bookId) return { model: next };
  if (step.directive._tag === "Schedule") {
    return {
      model: next,
      commands: autosaveCommands(step.directive, {
        timer: "Settings.AddressBookAutosave",
        due: (seq) => Message.AddressBookAutosaveDue({ seq }),
        write: (seq) =>
          payload === undefined
            ? saveBook(id, { name: "", url: "", kind: "carddav" }, current, null, seq)
            : saveBook(id, payload, current, null, seq),
      }),
    };
  }
  if (payload === undefined) return { model: next };
  return {
    model: next,
    commands: autosaveCommands(step.directive, {
      timer: "Settings.AddressBookAutosave",
      due: (seq) => Message.AddressBookAutosaveDue({ seq }),
      write: (seq) => saveBook(id, payload, current, null, seq),
    }),
  };
};

const bookEditorHandlers = (model: Model, canEdit: boolean, id: WorkspaceId | undefined) => {
  const editor = model.addressBookEditor;
  const withEditor = editBook(model);
  const withDraft = (patch: Partial<AddressBookDraft>, input: AutosaveInput): Result => {
    if (!(canEdit && editor.open) || editor.busy) return { model };
    const draft = { ...editor.draft, ...patch };
    if (editor.bookId === null) {
      return withEditor({ draft, dirty: true, createKey: null });
    }
    const step = Autosave.edit(editor.autosave, input);
    return applyBookAutosaveStep(
      { ...model, addressBookEditor: { ...editor, draft, dirty: true, createKey: null } },
      step,
      id,
    );
  };
  return {
    OpenAddressBook: ({ bookId }) => {
      if (!canEdit || id === undefined || editor.busy) return { model };
      if (bookId === null) {
        return withEditor({
          ...initialAddressBookEditor,
          open: true,
          detail: editor.detail,
          autosave: Autosave.reloaded(editor.autosave),
        });
      }
      const seq = Remote.seqOf(editor.detail) + 1;
      return {
        ...withEditor({
          ...initialAddressBookEditor,
          open: true,
          bookId,
          detail: { _tag: "Loading", seq },
          autosave: Autosave.reloaded(editor.autosave),
        }),
        commands: [loadBook(id, bookId, seq)],
      };
    },
    GotAddressBook: ({ seq, book: loaded }) => {
      const detail = Remote.succeed(editor.detail, seq, loaded);
      if (!editor.open || editor.bookId !== loaded.id || detail === editor.detail) return { model };
      const { name, url, kind } = loaded;
      return withEditor({
        detail,
        draft: { ...initialAddressBookEditor.draft, name, url, kind },
        dirty: false,
        failure: null,
        autosave: Autosave.reloaded(editor.autosave),
      });
    },
    FailedAddressBook: ({ seq, failure }) =>
      withEditor({ detail: Remote.fail(editor.detail, seq, failure) }),
    CloseAddressBook: () =>
      editor.busy
        ? { model }
        : withEditor({
            ...initialAddressBookEditor,
            detail: editor.detail,
            autosave: Autosave.reloaded(editor.autosave),
          }),
    ChangeAddressBookField: ({ field, value }) => withDraft({ [field]: value }, "text"),
    ChangeAddressBookKind: ({ kind }) => withDraft({ kind }, "discrete"),
    ClearAddressBookCredentials: ({ clear }) => withDraft({ clearCredentials: clear }, "discrete"),
  } satisfies Partial<Handlers>;
};

const runBookAutosave = (
  model: Model,
  canChange: boolean,
  id: WorkspaceId | undefined,
  stepFor: (editor: Model["addressBookEditor"]) => AutosaveStep<Failure>,
): Result => {
  const editor = model.addressBookEditor;
  if (!canChange || editor.bookId === null || editor.confirming) return { model };
  return applyBookAutosaveStep(model, stepFor(editor), id);
};

const reloadAddressBookAutosave = (
  model: Model,
  canChange: boolean,
  id: WorkspaceId | undefined,
): Result => {
  const editor = model.addressBookEditor;
  if (!canChange || editor.bookId === null || id === undefined) return { model };
  const seq = Remote.seqOf(editor.detail) + 1;
  return {
    ...editBook(model)({
      detail: { _tag: "Loading", seq },
      autosave: Autosave.reloaded(editor.autosave),
    }),
    commands: [loadBook(id, editor.bookId, seq)],
  };
};

const savedAddressBook = (
  model: Model,
  saved: AddressBookView,
  seq: number | undefined,
  id: WorkspaceId | undefined,
): Result => {
  const editor = model.addressBookEditor;
  if (seq === undefined) return replaceBooks(model, (list) => [...list, saved]);
  const books = Remote.dataOf(model.addressBooks);
  const nextBooks =
    books === undefined
      ? model.addressBooks
      : ({
          _tag: "Loaded",
          seq: Remote.seqOf(model.addressBooks) + 1,
          data: Arr.map(books, (item) => (item.id === saved.id ? saved : item)),
        } as const);
  if (
    !editor.open ||
    editor.bookId !== saved.id ||
    editor.autosave.status._tag !== "Saving" ||
    editor.autosave.status.seq !== seq
  ) {
    return { model: { ...model, addressBooks: nextBooks } };
  }
  const updated: Model = {
    ...model,
    addressBooks: nextBooks,
    addressBookEditor: {
      ...editor,
      busy: false,
      dirty: false,
      failure: null,
      detail: { _tag: "Loaded", seq: Remote.seqOf(editor.detail) + 1, data: saved },
    },
  };
  const step = Autosave.settle(
    editor.autosave,
    seq,
    { _tag: "Confirmed" },
    bookAutosaveGate(editor.draft),
  );
  return applyBookAutosaveStep(updated, step, id);
};

const failedAddressBookMutation = (
  model: Model,
  failure: Failure,
  createKey: string | null,
  seq: number | undefined,
  bookId: string | undefined,
): Result => {
  const editor = model.addressBookEditor;
  const patch = { busy: false, confirming: false, failure, createKey };
  if (seq === undefined) return editBook(model)(patch);
  if (
    !editor.open ||
    editor.bookId !== bookId ||
    editor.autosave.status._tag !== "Saving" ||
    editor.autosave.status.seq !== seq
  ) {
    return { model };
  }
  const step = Autosave.settle(
    editor.autosave,
    seq,
    autosaveFailure(failure),
    bookAutosaveGate(editor.draft),
  );
  return editBook(model)({ ...patch, autosave: step.state });
};

const bookMutationHandlers = (model: Model, canEdit: boolean, id: WorkspaceId | undefined) => {
  const editor = model.addressBookEditor;
  const book = Remote.dataOf(editor.detail);
  const canChange = canEdit && editor.open && !editor.busy;
  return {
    SaveAddressBook: () => saveSelectedBook(model, canChange, id),
    AddressBookAutosaveDue: ({ seq }) =>
      runBookAutosave(model, canChange, id, (ed) =>
        Autosave.due(ed.autosave, seq, bookAutosaveGate(ed.draft)),
      ),
    RetryAddressBookAutosave: () =>
      runBookAutosave(model, canChange, id, (ed) =>
        Autosave.retry(ed.autosave, bookAutosaveGate(ed.draft)),
      ),
    ReloadAddressBookAutosave: () => reloadAddressBookAutosave(model, canChange, id),
    SavedAddressBook: ({ book: saved, seq }) => savedAddressBook(model, saved, seq, id),
    ConfirmRemoveAddressBook: ({ confirming }) =>
      canChange && book !== undefined ? editBook(model)({ confirming }) : { model },
    RemoveAddressBook: () => removeSelectedBook(model, canChange, id),
    RemovedAddressBook: ({ bookId }) =>
      replaceBooks(model, (books) => Arr.filter(books, (item) => item.id !== bookId)),
    FailedAddressBookMutation: ({ failure, createKey, seq, bookId }) =>
      failedAddressBookMutation(model, failure, createKey, seq, bookId),
  } satisfies Partial<Handlers>;
};

const saveSelectedBook = (
  model: Model,
  canChange: boolean,
  id: WorkspaceId | undefined,
): Result => {
  const editor = model.addressBookEditor;
  const book = Remote.dataOf(editor.detail);
  if (!canChange || id === undefined || editor.confirming) return { model };
  if (editor.bookId !== null) {
    if (book?.id !== editor.bookId) return { model };
    return applyBookAutosaveStep(
      model,
      Autosave.flush(editor.autosave, bookAutosaveGate(editor.draft)),
      id,
    );
  }
  const payload = addressBookPayload(editor.draft);
  if (payload === undefined) return { model };
  return {
    ...editBook(model)({ busy: true, failure: null }),
    commands: [saveBook(id, payload, undefined, editor.createKey)],
  };
};

const removeSelectedBook = (
  model: Model,
  canChange: boolean,
  id: WorkspaceId | undefined,
): Result => {
  const editor = model.addressBookEditor;
  const book = Remote.dataOf(editor.detail);
  const backend = Remote.dataOf(model.contactsBackend);
  if (!(canChange && editor.confirming) || id === undefined || book?.id !== editor.bookId) {
    return { model };
  }
  if (backend === undefined || (backend.backend === "byo" && backend.addressBookId === book.id)) {
    return { model };
  }
  return {
    ...editBook(model)({ busy: true, failure: null }),
    commands: [removeBook(id, book)],
  };
};

const backendSwitchHandlers = (model: Model, canSwitch: boolean, id: WorkspaceId | undefined) =>
  ({
    SwitchContactsBackend: ({ setting }) =>
      !canSwitch || id === undefined || model.backendSwitch.busy
        ? { model }
        : {
            model: { ...model, backendSwitch: { busy: true, failure: null } },
            commands: [switchBackend(id, setting)],
          },
    SwitchedContactsBackend: ({ setting }) => ({
      model: {
        ...model,
        backendSwitch: { busy: false, failure: null },
        contactsBackend: {
          _tag: "Loaded",
          seq: Remote.seqOf(model.contactsBackend) + 1,
          data: setting,
        },
      },
    }),
    FailedContactsBackendSwitch: ({ failure }) => ({
      model: { ...model, backendSwitch: { busy: false, failure } },
    }),
  }) satisfies Partial<Handlers>;

const startLoads = ({
  start,
  model,
  section,
  ctx,
}: {
  readonly start: <A>(
    remote: Remote.Remote<A>,
    enabled: boolean,
    load: typeof loadAddressBooks,
  ) => Remote.Remote<A>;
  readonly model: Model;
  readonly section: SettingsSection | undefined;
  readonly ctx: PageContext;
}) => ({
  addressBooks: start(
    model.addressBooks,
    section === "addressBooks" && canManageWorkspaceSettings(ctx),
    loadAddressBooks,
  ),
  contactsBackend: start(model.contactsBackend, section === "addressBooks", loadContactsBackend),
});

const addressBookHandlers = (model: Model, ctx: PageContext, id: WorkspaceId | undefined) => {
  const onSection = ctx.route._tag === "Settings" && ctx.route.section === "addressBooks";
  const canEdit = onSection && canEditSettings(ctx);
  return {
    ...bookLoadHandlers(model, onSection, canManageWorkspaceSettings(ctx), id),
    ...bookEditorHandlers(model, canEdit, id),
    ...bookMutationHandlers(model, canEdit, id),
    ...backendSwitchHandlers(model, canEdit && canSwitchContactsBackend(ctx), id),
  };
};

export const AddressBooks = { initialAddressBookEditor, startLoads, handlers: addressBookHandlers };
