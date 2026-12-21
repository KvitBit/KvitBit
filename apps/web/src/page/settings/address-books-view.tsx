/** @jsxImportSource @kvitbit/effect-ui-jsx */
import type { AddressBookView } from "@kvitbit/api-contract";
import { AddressBookId } from "@kvitbit/domain/contract";
import type { Send } from "@kvitbit/effect-ui-jsx/runtime";
import * as Arr from "effect/Array";
import * as Fn from "effect/Function";
import type { Failure } from "../../app/api";
import { AutosaveStatus } from "../../app/autosave-view";
import { copy, textOf, translator } from "../../app/i18n";
import {
  canManageWorkspaceSettings,
  canSwitchContactsBackend,
  type PageContext,
} from "../../app/page";
import * as Remote from "../../app/remote";
import type { Markup } from "../../ui/html";
import {
  Banner,
  Button,
  Card,
  CardTitle,
  Checkbox,
  Dialog,
  SelectField,
  Skeleton,
  SkeletonTable,
  Table,
  TextField,
} from "../../ui/kit";
import { SkeletonFieldGrid } from "../../ui/skeletons";
import { ui } from "../../ui/styles";
import { addressBookPayload } from "./address-books";
import { canEditSettings, Message, type Model } from "./state";

const text = copy({
  cs: {
    urlRefused: "Tuto adresu adresáře nelze použít.",
    inUse: "Tento adresář se používá a nelze ho odebrat.",
    fieldName: "Název",
    fieldUrl: "Adresa HTTPS",
    fieldUsername: "Uživatelské jméno",
    fieldPassword: "Heslo",
    kind: "Typ",
    credentialsHint:
      "Při změně adresy nebo typu zadejte přihlašovací údaje znovu. Jinak je ponechte prázdné, chcete-li uložené údaje zachovat.",
    clearCredentials: "Odstranit přihlašovací údaje",
    connect: "Připojit adresář",
    edit: "Upravit adresář",
    editNamed: "Upravit {name}",
    removeTitle: "Odebrat adresář?",
    status: "Stav",
    sourceBuiltin: "Zdroj kontaktů: vestavěný adresář",
    sourceConnected: "Zdroj kontaktů: připojený adresář ({id})",
    contactSource: "Zdroj kontaktů",
    builtin: "Vestavěný adresář",
    empty: "Žádné připojené adresáře.",
    healthy: "V pořádku",
    unstable: "Nestabilní",
    damaged: "Nedostupný",
    activeSource: "Aktivní zdroj",
  },
  en: {
    urlRefused: "This address book URL cannot be used.",
    inUse: "This address book is in use and cannot be removed.",
    fieldName: "Name",
    fieldUrl: "HTTPS URL",
    fieldUsername: "Username",
    fieldPassword: "Password",
    kind: "Type",
    credentialsHint:
      "Re-enter credentials when changing the URL or type. Otherwise, leave them blank to keep the saved credentials.",
    clearCredentials: "Clear saved credentials",
    connect: "Connect address book",
    edit: "Edit address book",
    editNamed: "Edit {name}",
    removeTitle: "Remove address book?",
    status: "Status",
    sourceBuiltin: "Contact source: built-in address book",
    sourceConnected: "Contact source: connected address book ({id})",
    contactSource: "Contact source",
    builtin: "Built-in address book",
    empty: "No connected address books.",
    healthy: "Healthy",
    unstable: "Unstable",
    damaged: "Unavailable",
    activeSource: "Active source",
  },
  pl: {
    urlRefused: "Tego adresu książki adresowej nie można użyć.",
    inUse: "Ta książka adresowa jest używana i nie można jej usunąć.",
    fieldName: "Nazwa",
    fieldUrl: "Adres HTTPS",
    fieldUsername: "Nazwa użytkownika",
    fieldPassword: "Hasło",
    kind: "Typ",
    credentialsHint:
      "Po zmianie adresu lub typu wpisz dane logowania ponownie. W przeciwnym razie zostaw te pola puste, aby zachować zapisane dane logowania.",
    clearCredentials: "Usuń zapisane dane logowania",
    connect: "Połącz książkę adresową",
    edit: "Edytuj książkę adresową",
    editNamed: "Edytuj {name}",
    removeTitle: "Usunąć książkę adresową?",
    status: "Stan",
    sourceBuiltin: "Źródło kontaktów: wbudowana książka adresowa",
    sourceConnected: "Źródło kontaktów: połączona książka adresowa ({id})",
    contactSource: "Źródło kontaktów",
    builtin: "Wbudowana książka adresowa",
    empty: "Brak połączonych książek adresowych.",
    healthy: "Działa poprawnie",
    unstable: "Niestabilna",
    damaged: "Niedostępna",
    activeSource: "Aktywne źródło",
  },
  sk: {
    urlRefused: "Túto adresu adresára nie je možné použiť.",
    inUse: "Tento adresár sa používa a nie je možné ho odobrať.",
    fieldName: "Názov",
    fieldUrl: "Adresa HTTPS",
    fieldUsername: "Používateľské meno",
    fieldPassword: "Heslo",
    kind: "Typ",
    credentialsHint:
      "Pri zmene adresy alebo typu zadajte prihlasovacie údaje znova. Inak ich nechajte prázdne, ak chcete uložené údaje zachovať.",
    clearCredentials: "Odstrániť uložené prihlasovacie údaje",
    connect: "Pripojiť adresár",
    edit: "Upraviť adresár",
    editNamed: "Upraviť {name}",
    removeTitle: "Odobrať adresár?",
    status: "Stav",
    sourceBuiltin: "Zdroj kontaktov: vstavaný adresár",
    sourceConnected: "Zdroj kontaktov: pripojený adresár ({id})",
    contactSource: "Zdroj kontaktov",
    builtin: "Vstavaný adresár",
    empty: "Žiadne pripojené adresáre.",
    healthy: "V poriadku",
    unstable: "Nestabilný",
    damaged: "Nedostupný",
    activeSource: "Aktívny zdroj",
  },
  uk: {
    urlRefused: "Цю адресу адресної книги не можна використати.",
    inUse: "Ця адресна книга використовується, тому її не можна прибрати.",
    fieldName: "Назва",
    fieldUrl: "Адреса HTTPS",
    fieldUsername: "Ім’я користувача",
    fieldPassword: "Пароль",
    kind: "Тип",
    credentialsHint:
      "Якщо змінюєте адресу або тип, введіть облікові дані знову. Інакше залиште ці поля порожніми, щоб зберегти наявні облікові дані.",
    clearCredentials: "Видалити збережені облікові дані",
    connect: "Підключити адресну книгу",
    edit: "Редагувати адресну книгу",
    editNamed: "Редагувати {name}",
    removeTitle: "Прибрати адресну книгу?",
    status: "Стан",
    sourceBuiltin: "Джерело контактів: вбудована адресна книга",
    sourceConnected: "Джерело контактів: підключена адресна книга ({id})",
    contactSource: "Джерело контактів",
    builtin: "Вбудована адресна книга",
    empty: "Немає підключених адресних книг.",
    healthy: "Працює",
    unstable: "Нестабільна",
    damaged: "Недоступна",
    activeSource: "Активне джерело",
  },
  vi: {
    urlRefused: "Không thể dùng URL sổ địa chỉ này.",
    inUse: "Sổ địa chỉ này đang được sử dụng nên không thể gỡ.",
    fieldName: "Tên",
    fieldUrl: "URL HTTPS",
    fieldUsername: "Tên người dùng",
    fieldPassword: "Mật khẩu",
    kind: "Loại",
    credentialsHint:
      "Nhập lại thông tin đăng nhập khi thay đổi URL hoặc loại. Nếu không, hãy để trống để giữ thông tin đăng nhập đã lưu.",
    clearCredentials: "Xóa thông tin đăng nhập đã lưu",
    connect: "Kết nối sổ địa chỉ",
    edit: "Sửa sổ địa chỉ",
    editNamed: "Sửa {name}",
    removeTitle: "Gỡ sổ địa chỉ?",
    status: "Trạng thái",
    sourceBuiltin: "Nguồn liên hệ: sổ địa chỉ tích hợp",
    sourceConnected: "Nguồn liên hệ: sổ địa chỉ đã kết nối ({id})",
    contactSource: "Nguồn liên hệ",
    builtin: "Sổ địa chỉ tích hợp",
    empty: "Chưa có sổ địa chỉ nào được kết nối.",
    healthy: "Hoạt động tốt",
    unstable: "Không ổn định",
    damaged: "Không khả dụng",
    activeSource: "Nguồn đang dùng",
  },
});
type AddressBookCopyKey = Parameters<typeof text>[1];
const localOf =
  (ctx: PageContext) =>
  (key: AddressBookCopyKey, params?: Readonly<Record<string, string>>): string =>
    text(ctx.locale, key, params);
const formatKind = (kind: AddressBookView["kind"]) => (kind === "carddav" ? "CardDAV" : "VCF");

const mutationErrorText = (failure: Failure, ctx: PageContext): string => {
  const local = localOf(ctx);
  for (const issue of failure.issues) {
    if (issue.text.key === "issue.address_book.url_refused") {
      return local("urlRefused");
    }
    if (issue.text.key === "issue.address_book.in_use") {
      return local("inUse");
    }
  }
  return textOf(translator(ctx.locale), failure.text);
};

const viewAddressBookFields = (
  editor: Model["addressBookEditor"],
  ctx: PageContext,
  send: Send<Message>,
) => {
  const local = localOf(ctx);
  const draft = editor.draft;
  const disabled = editor.busy || !canEditSettings(ctx);
  const hasCredentials =
    Remote.dataOf(editor.detail)?.hasCredentials === true && editor.bookId !== null;
  const fields = [
    { field: "name", label: local("fieldName"), type: "text" },
    { field: "url", label: local("fieldUrl"), type: "url" },
    { field: "username", label: local("fieldUsername"), type: "text" },
    { field: "password", label: local("fieldPassword"), type: "password" },
  ] as const;
  return [
    <SelectField
      id="kb-address-book-kind"
      label={local("kind")}
      value={draft.kind}
      disabled={disabled}
      options={[
        { value: "carddav", label: "CardDAV" },
        { value: "vcf_url", label: "VCF" },
      ]}
      onChange={(kind) =>
        kind === "carddav" || kind === "vcf_url"
          ? send(Message.ChangeAddressBookKind({ kind }))
          : undefined
      }
    />,
    ...Arr.map(fields, ({ field, label, type }) => (
      <TextField
        id={`kb-address-book-${field}`}
        label={label}
        type={type}
        value={draft[field]}
        disabled={
          disabled || (draft.clearCredentials && (field === "username" || field === "password"))
        }
        required={field === "name" || field === "url"}
        autocomplete={field === "password" ? "new-password" : "off"}
        {...(field === "username" && hasCredentials
          ? {
              hint: local("credentialsHint"),
            }
          : {})}
        onInput={(value) => send(Message.ChangeAddressBookField({ field, value }))}
      />
    )),
    ...(hasCredentials
      ? [
          <Checkbox
            id="kb-address-book-clear-credentials"
            label={local("clearCredentials")}
            checked={draft.clearCredentials}
            disabled={disabled}
            onToggle={(clear) => send(Message.ClearAddressBookCredentials({ clear }))}
          />,
        ]
      : []),
  ];
};

const canRemoveBook = (
  book: AddressBookView | undefined,
  backend: Model["contactsBackend"],
): boolean => {
  const b = Remote.dataOf(backend);
  if (book === undefined || b === undefined) return false;
  return b.backend !== "byo" || b.addressBookId !== book.id;
};

const editorFooter = (
  editor: Model["addressBookEditor"],
  isCreate: boolean,
  canRemove: boolean,
  saveDisabled: boolean,
  ctx: PageContext,
  send: Send<Message>,
): Markup => {
  const t = translator(ctx.locale);
  return (
    <div class="flex flex-wrap items-center justify-end gap-2">
      {!isCreate && (
        <AutosaveStatus
          locale={ctx.locale}
          state={editor.autosave}
          onRetry={send(Message.RetryAddressBookAutosave())}
          onReload={send(Message.ReloadAddressBookAutosave())}
        />
      )}
      {canRemove && (
        <Button
          label={t.t("common.action.remove")}
          variant="danger"
          disabled={editor.busy || !canEditSettings(ctx)}
          onClick={send(Message.ConfirmRemoveAddressBook({ confirming: true }))}
        />
      )}
      {isCreate && (
        <Button
          label={t.t("common.action.create")}
          type="submit"
          variant="primary"
          disabled={saveDisabled}
          busy={editor.busy}
        />
      )}
    </div>
  );
};

const viewEditor = (model: Model, ctx: PageContext, send: Send<Message>): Markup => {
  const local = localOf(ctx);
  const editor = model.addressBookEditor;
  const book = editor.bookId === null ? undefined : Remote.dataOf(editor.detail);
  const canRemove = canRemoveBook(book, model.contactsBackend);
  if (editor.confirming && book !== undefined) {
    return viewRemoveConfirmation(editor, book, canRemove, ctx, send);
  }
  const onClose = send(Message.CloseAddressBook());
  const isCreate = editor.bookId === null;
  const saveDisabled =
    !canEditSettings(ctx) ||
    (!isCreate && book === undefined) ||
    addressBookPayload(editor.draft) === undefined;

  return (
    <Dialog
      id="kb-address-book-editor"
      title={isCreate ? local("connect") : local("edit")}
      body={[
        <form
          class={ui.stack}
          data-feedback-private=""
          aria-labelledby="kb-address-book-editor-title"
          use={(element) => {
            const withSubmit = element.on("submit", send(Message.SaveAddressBook()), {
              preventDefault: true,
            });
            return isCreate
              ? withSubmit
              : withSubmit.on("focusout", send(Message.SaveAddressBook()));
          }}
        >
          {editorBody(editor, ctx, send)}
          {editorFooter(editor, isCreate, canRemove, saveDisabled, ctx, send)}
        </form>,
      ]}
      actions={[]}
      onClose={onClose}
    />
  );
};

const viewRemoveConfirmation = (
  editor: Model["addressBookEditor"],
  book: AddressBookView,
  canRemove: boolean,
  ctx: PageContext,
  send: Send<Message>,
): Markup => {
  const local = localOf(ctx);
  const t = translator(ctx.locale);
  const cancel = send(Message.ConfirmRemoveAddressBook({ confirming: false }));
  return (
    <Dialog
      id="kb-address-book-remove"
      title={local("removeTitle")}
      alert
      body={[<p>{book.name}</p>]}
      actions={[
        <Button label={t.t("common.action.cancel")} disabled={editor.busy} onClick={cancel} />,
        <Button
          label={t.t("common.action.remove")}
          variant="danger"
          busy={editor.busy}
          disabled={!(canRemove && canEditSettings(ctx))}
          onClick={send(Message.RemoveAddressBook())}
        />,
      ]}
      onClose={cancel}
    />
  );
};

const editorBody = (editor: Model["addressBookEditor"], ctx: PageContext, send: Send<Message>) => {
  const t = translator(ctx.locale);
  if (editor.bookId !== null && editor.detail._tag === "Failed") {
    return [
      <Banner
        tone="error"
        text={textOf(t, editor.detail.failure.text)}
        action={
          <Button
            label={t.t("common.action.retry")}
            onClick={send(Message.OpenAddressBook({ bookId: editor.bookId }))}
          />
        }
      />,
    ];
  }
  if (editor.bookId !== null && editor.detail._tag === "Loading") {
    return [<SkeletonFieldGrid fields={5} gridClass={ui.stack} />];
  }
  return [
    ...(editor.failure === null
      ? []
      : [<Banner tone="error" text={mutationErrorText(editor.failure, ctx)} />]),
    ...viewAddressBookFields(editor, ctx, send),
  ];
};

export const viewAddressBooks: {
  (ctx: PageContext, send: Send<Message>): (model: Model) => Markup;
  (model: Model, ctx: PageContext, send: Send<Message>): Markup;
} = Fn.dual(3, (model: Model, ctx: PageContext, send: Send<Message>): Markup => {
  const t = translator(ctx.locale);
  const local = localOf(ctx);
  const title = t.t("settings.nav.addressBooks");
  const editable = canEditSettings(ctx);
  const backend = model.contactsBackend;
  const books = model.addressBooks;
  const retry = (
    <Button label={t.t("common.action.retry")} onClick={send(Message.RetryAddressBooks())} />
  );
  const kindLabel = local("kind");
  const healthLabel = local("status");
  const editLabel = t.t("common.action.edit");

  const backendSection = viewAddressBooksBackendSection({
    backend,
    editable,
    model,
    ctx,
    send,
    t,
    retry,
    local,
  });

  return (
    <Card>
      <CardTitle
        title={title}
        actions={
          editable
            ? [
                <Button
                  label={local("connect")}
                  variant="primary"
                  disabled={books._tag !== "Loaded"}
                  onClick={send(Message.OpenAddressBook({ bookId: null }))}
                />,
              ]
            : []
        }
      />
      {backendSection}
      {canManageWorkspaceSettings(ctx) &&
        viewAddressBookList(model, ctx, send, {
          title,
          kindLabel,
          healthLabel,
          editLabel,
          retry,
        })}
      {model.addressBookEditor.open && viewEditor(model, ctx, send)}
    </Card>
  );
});

const viewAddressBooksBackendSection = ({
  backend,
  editable,
  model,
  ctx,
  send,
  t,
  retry,
  local,
}: {
  readonly backend: Model["contactsBackend"];
  readonly editable: boolean;
  readonly model: Model;
  readonly ctx: PageContext;
  readonly send: Send<Message>;
  readonly t: ReturnType<typeof translator>;
  readonly retry: Markup;
  readonly local: ReturnType<typeof localOf>;
}): ReadonlyArray<Markup> => {
  if (backend._tag === "Failed") {
    return [<Banner tone="error" text={textOf(t, backend.failure.text)} action={retry} />];
  }
  const source = Remote.dataOf(backend);
  if (editable && canSwitchContactsBackend(ctx) && source !== undefined) {
    return viewBackendSwitch(model, ctx, send);
  }
  let label: Markup | string;
  if (source === undefined) label = <Skeleton width="12rem" height="1rem" />;
  else if (source.backend === "builtin") label = local("sourceBuiltin");
  else label = local("sourceConnected", { id: source.addressBookId });
  return [<p class={ui.muted}>{label}</p>];
};

const BUILTIN = "builtin";

/** Owner only: picks the contact source among the built-in book and the connected ones. */
const viewBackendSwitch = (model: Model, ctx: PageContext, send: Send<Message>): Markup[] => {
  const local = localOf(ctx);
  const source = Remote.dataOf(model.contactsBackend);
  const books = Remote.dataOf(model.addressBooks);
  const failure = model.backendSwitch.failure;
  return [
    ...(failure === null ? [] : [<Banner tone="error" text={mutationErrorText(failure, ctx)} />]),
    <SelectField
      id="kb-contacts-backend"
      label={local("contactSource")}
      value={source?.backend === "byo" ? source.addressBookId : BUILTIN}
      disabled={model.backendSwitch.busy || books === undefined}
      options={[
        { value: BUILTIN, label: local("builtin") },
        ...Arr.map(books ?? [], (book) => ({ value: book.id, label: book.name })),
      ]}
      onChange={(value) =>
        send(
          Message.SwitchContactsBackend({
            setting:
              value === BUILTIN
                ? { backend: "builtin" }
                : { backend: "byo", addressBookId: AddressBookId.make(value) },
          }),
        )
      }
    />,
  ];
};

const viewAddressBookList = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  labels: {
    title: string;
    kindLabel: string;
    healthLabel: string;
    editLabel: string;
    retry: Markup;
  },
): Markup => {
  const local = localOf(ctx);
  const t = translator(ctx.locale);
  const books = model.addressBooks;
  const source = Remote.dataOf(model.contactsBackend);
  const name = t.t("common.field.name");
  if (books._tag === "Failed") {
    return <Banner tone="error" text={textOf(t, books.failure.text)} action={labels.retry} />;
  }
  const data = Remote.dataOf(books);
  if (data === undefined) {
    return (
      <SkeletonTable
        headers={[
          name,
          labels.kindLabel,
          labels.healthLabel,
          ...(canEditSettings(ctx) ? [{ label: labels.editLabel, align: "end" as const }] : []),
        ]}
        rows={1}
      />
    );
  }
  if (data.length === 0) {
    return <p class={ui.muted}>{local("empty")}</p>;
  }
  const health = {
    healthy: local("healthy"),
    unstable: local("unstable"),
    damaged: local("damaged"),
  };
  return Table<AddressBookView>({
    caption: labels.title,
    rows: data,
    rowKey: (book) => book.id,
    columns: [
      {
        header: name,
        cell: (book) => (
          <div class="min-w-0 break-words">
            <div>{book.name}</div>
            {source?.backend === "byo" && source.addressBookId === book.id && (
              <span class={ui.muted}>{local("activeSource")}</span>
            )}
          </div>
        ),
      },
      { header: labels.kindLabel, cell: (book) => formatKind(book.kind) },
      { header: labels.healthLabel, cell: (book) => health[book.health] },
      ...(canEditSettings(ctx)
        ? [
            {
              header: labels.editLabel,
              align: "end" as const,
              cell: (book: AddressBookView) => (
                <Button
                  data-row-primary="true"
                  label={labels.editLabel}
                  ariaLabel={local("editNamed", { name: book.name })}
                  onClick={send(Message.OpenAddressBook({ bookId: book.id }))}
                />
              ),
            },
          ]
        : []),
    ],
  });
};
