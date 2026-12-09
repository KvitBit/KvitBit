import { Command } from "@effect/ui";
import type { TaxProfile, WorkspaceId } from "@kvitbit/domain/contract";
import { Api } from "@kvitbit/ui-port";
import { Autosave } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import * as Str from "effect/String";
import { request } from "../../app/api";
import { apiCommand, type PageCommand } from "../../app/commands";
import {
  canManageWorkspaceSettings,
  type MessageHandlers,
  type PageContext,
  type PageReturn,
} from "../../app/page";
import * as Remote from "../../app/remote";
import { canEditSettings, Message, type Model, type SettingsSection } from "./state";
import {
  type ChildDraft,
  type ChildYearDraft,
  childYearOf,
  draftOf,
  hintsOf,
  initialTaxProfile,
  nextChildId,
  payloadOf,
  type TaxProfileDraft,
  TaxProfileMessage,
  type TaxProfileState,
  type YearDraft,
  yearDraft,
} from "./tax-profile-state";

type Result = PageReturn<TaxProfileState, TaxProfileMessage>;
type Handlers = MessageHandlers<TaxProfileMessage, Result>;

const loadProfile = (workspaceId: WorkspaceId, seq: number) =>
  apiCommand(
    TaxProfileMessage,
    "Settings.LoadTaxProfile",
    request(
      (client) => client.taxProfile.get({ params: { workspaceId } }),
      (data): TaxProfileMessage => TaxProfileMessage.Got({ seq, data }),
      (failure) => TaxProfileMessage.Failed({ seq, failure }),
    ),
  );

const saveProfile = (workspaceId: WorkspaceId, revision: number, payload: TaxProfile) =>
  apiCommand(
    TaxProfileMessage,
    "Settings.SaveTaxProfile",
    request(
      (client) =>
        client.taxProfile.save({
          params: { workspaceId },
          headers: Api.ifMatchHeaders(revision),
          payload,
        }),
      (data): TaxProfileMessage => TaxProfileMessage.Saved({ data }),
      (failure) => TaxProfileMessage.FailedSave({ failure }),
    ),
  );

const lift = (command: PageCommand<TaxProfileMessage>): PageCommand<Message> =>
  Command.map(command, (message) => Message.TaxProfile({ message }));

// --- Draft edits --------------------------------------------------------------------------------

const withDraft = (state: TaxProfileState, draft: TaxProfileDraft): Result => ({
  model: {
    ...state,
    draft,
    saved: false,
    failure: null,
    autosave: Autosave.edit(state.autosave, "text").state,
  },
});

const editChild = (
  state: TaxProfileState,
  id: string,
  edit: (child: ChildDraft) => ChildDraft,
): Result =>
  withDraft(state, {
    ...state.draft,
    children: Arr.map(state.draft.children, (child) => (child.id === id ? edit(child) : child)),
  });

const editYear = (state: TaxProfileState, edit: (year: YearDraft) => YearDraft): Result =>
  withDraft(state, {
    ...state.draft,
    years: { ...state.draft.years, [state.year]: edit(yearDraft(state)) },
  });

const addChild = (state: TaxProfileState): Result => {
  const children = state.draft.children;
  const child: ChildDraft = {
    id: nextChildId(children),
    person: { firstName: "", lastName: "", title: "", birthDate: "", birthNumber: "" },
  };
  return withDraft(state, { ...state.draft, children: [...children, child] });
};

/** Edits the child's entry for the shown year; its first edit creates the entry. */
const editChildYear = (
  state: TaxProfileState,
  id: string,
  edit: (entry: ChildYearDraft) => ChildYearDraft,
): Result =>
  editYear(state, (year) => ({
    ...year,
    children: { ...year.children, [id]: edit(childYearOf(state.draft.children, year, id)) },
  }));

/** Drops the child and its months in every year, so no year names an unknown child. */
const removeChild = (state: TaxProfileState, id: string): Result =>
  withDraft(state, {
    ...state.draft,
    children: Arr.filter(state.draft.children, (child) => child.id !== id),
    years: Rec.map(state.draft.years, (year) => ({
      ...year,
      children: Rec.remove(year.children, id),
    })),
  });

const draftHandlers = (state: TaxProfileState) =>
  ({
    ChangedField: ({ field, value }) =>
      withDraft(state, { ...state.draft, fields: { ...state.draft.fields, [field]: value } }),
    ChangedDisability: ({ disability }) => editYear(state, (year) => ({ ...year, disability })),
    ToggledSpouse: ({ enabled }) => withDraft(state, { ...state.draft, hasSpouse: enabled }),
    ChangedSpouse: ({ field, value }) =>
      withDraft(state, { ...state.draft, spouse: { ...state.draft.spouse, [field]: value } }),
    AddedChild: () => addChild(state),
    RemovedChild: ({ id }) => removeChild(state, id),
    ChangedChild: ({ id, field, value }) =>
      editChild(state, id, (child) => ({ ...child, person: { ...child.person, [field]: value } })),
    ChangedChildOrder: ({ id, order }) =>
      editChildYear(state, id, (entry) => ({ ...entry, order })),
    SelectedYear: ({ year }) =>
      Str.isNonEmpty(year) ? { model: { ...state, year } } : { model: state },
    ChangedYear: ({ field, value }) =>
      editYear(state, (year) => ({ ...year, values: { ...year.values, [field]: value } })),
    ToggledMortgagePre2021: ({ value }) =>
      editYear(state, (year) => ({ ...year, mortgagePre2021: value })),
    ChangedChildMonths: ({ id, field, value }) =>
      editChildYear(state, id, (entry) => ({ ...entry, [field]: value })),
  }) satisfies Partial<Handlers>;

// --- Load and save ------------------------------------------------------------------------------

const reload = (state: TaxProfileState, id: WorkspaceId | undefined): Result => {
  if (id === undefined || Remote.isPending(state.remote)) return { model: state };
  const remote = Remote.load(state.remote);
  return { model: { ...state, remote }, commands: [loadProfile(id, Remote.seqOf(remote))] };
};

/** A hint inside a tax year: Save switches to that year so the field is visible. */
const YEAR_PATH = /^years\.(\d{4})\./u;

const save = (state: TaxProfileState, ctx: PageContext, id: WorkspaceId | undefined): Result => {
  const current = Remote.dataOf(state.remote);
  if (id === undefined || current === undefined || state.saving) return { model: state };
  const hints = hintsOf(state.draft, ctx.today);
  const payload = payloadOf(state.draft);
  const first = Arr.head(hints);
  if (Option.isSome(first) || Option.isNone(payload)) {
    const year = Option.flatMap(first, (hint) =>
      Option.fromNullishOr(YEAR_PATH.exec(hint.path)?.[1]),
    );
    return {
      model: {
        ...state,
        showErrors: true,
        saved: false,
        year: Option.getOrElse(year, () => state.year),
      },
    };
  }
  return {
    model: { ...state, saving: true, failure: null, saved: false },
    commands: [saveProfile(id, current.revision, payload.value)],
  };
};

const remoteHandlers = (state: TaxProfileState, id: WorkspaceId | undefined) =>
  ({
    Got: ({ seq, data }) => {
      const remote = Remote.succeed(state.remote, seq, data);
      if (remote === state.remote) return { model: state };
      return {
        model: {
          ...state,
          remote,
          draft: draftOf(data.profile),
          failure: null,
          showErrors: false,
          autosave: Autosave.reloaded(state.autosave),
        },
      };
    },
    Failed: ({ seq, failure }) => ({
      model: { ...state, remote: Remote.fail(state.remote, seq, failure) },
    }),
    Reload: () => reload(state, id),
    Saved: ({ data }) => ({
      model: {
        ...state,
        remote: { _tag: "Loaded", seq: Remote.seqOf(state.remote) + 1, data },
        draft: state.autosave.status._tag === "Dirty" ? state.draft : draftOf(data.profile),
        saving: false,
        showErrors: false,
        failure: null,
        saved: true,
        autosave:
          state.autosave.status._tag === "Dirty"
            ? state.autosave
            : { ...state.autosave, status: { _tag: "Saved" } },
      },
    }),
    FailedSave: ({ failure }) => ({
      model: {
        ...state,
        saving: false,
        failure,
        autosave: {
          ...state.autosave,
          status: failure.staleRevision ? { _tag: "Stale" } : { _tag: "Failed", error: failure },
        },
      },
    }),
  }) satisfies Partial<Handlers>;

/** Replies and reads; every other message edits and needs an editor with no save in flight. */
const READS = new Set<TaxProfileMessage["_tag"]>([
  "Got",
  "Failed",
  "Reload",
  "SelectedYear",
  "Saved",
  "FailedSave",
]);

const updateTaxProfile = (
  state: TaxProfileState,
  message: TaxProfileMessage,
  ctx: PageContext,
  id: WorkspaceId | undefined,
): Result => {
  const onSection = ctx.route._tag === "Settings" && ctx.route.section === "taxProfile";
  const canEdit = onSection && canEditSettings(ctx);
  if (!(READS.has(message._tag) || canEdit)) return { model: state };
  return TaxProfileMessage.match(message, {
    ...draftHandlers(state),
    ...remoteHandlers(state, id),
    Save: () => save(state, ctx, id),
    Blurred: () =>
      state.autosave.status._tag === "Dirty" ? save(state, ctx, id) : { model: state },
  } satisfies Handlers);
};

const handlers = (model: Model, ctx: PageContext, id: WorkspaceId | undefined) => ({
  TaxProfile: ({
    message,
  }: {
    readonly message: TaxProfileMessage;
  }): PageReturn<Model, Message> => {
    const next = updateTaxProfile(model.taxProfile, message, ctx, id);
    return {
      model: { ...model, taxProfile: next.model },
      commands: Arr.map(next.commands ?? [], lift),
    };
  },
});

const startLoads = ({
  start,
  model,
  section,
  ctx,
}: {
  readonly start: <A>(
    remote: Remote.Remote<A>,
    enabled: boolean,
    load: (id: WorkspaceId, seq: number) => PageCommand<Message>,
  ) => Remote.Remote<A>;
  readonly model: Model;
  readonly section: SettingsSection | undefined;
  readonly ctx: PageContext;
}) => ({
  taxProfile: {
    ...model.taxProfile,
    remote: start(
      model.taxProfile.remote,
      section === "taxProfile" && canManageWorkspaceSettings(ctx),
      (id, seq) => lift(loadProfile(id, seq)),
    ),
  },
});

export const TaxProfileSection = { initial: initialTaxProfile, startLoads, handlers };
