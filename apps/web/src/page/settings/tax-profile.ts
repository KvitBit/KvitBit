import { Command } from "@effect/ui";
import type { TaxProfile, WorkspaceId } from "@kvitbit/domain/contract";
import { Api } from "@kvitbit/ui-port";
import { Autosave, type AutosaveStep } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import * as Str from "effect/String";
import { type Failure, lookupStrict, request } from "../../app/api";
import { autosaveFailure, autosaveGate } from "../../app/autosave";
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

const loadProfile = (
  workspaceId: WorkspaceId,
  seq: number,
  policy: "networkFirst" | "serverOnly" = "networkFirst",
) =>
  apiCommand(
    TaxProfileMessage,
    "Settings.LoadTaxProfile",
    lookupStrict({ kind: "taxProfile", workspaceId, policy }).pipe(
      Effect.match({
        onSuccess: (data): TaxProfileMessage => TaxProfileMessage.Got({ seq, data }),
        onFailure: (failure) => TaxProfileMessage.Failed({ seq, failure }),
      }),
    ),
  );

const saveProfile = (
  workspaceId: WorkspaceId,
  revision: number,
  payload: TaxProfile,
  seq: number,
) =>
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
      (data): TaxProfileMessage => TaxProfileMessage.Saved({ seq, data }),
      (failure) => TaxProfileMessage.FailedSave({ seq, failure }),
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
      withDraft(state, {
        ...state.draft,
        fields: {
          ...state.draft.fields,
          workplaceCode:
            field === "officeCode" && value !== state.draft.fields.officeCode
              ? ""
              : state.draft.fields.workplaceCode,
          [field]: value,
        },
      }),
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
  return {
    model: { ...state, remote },
    commands: [loadProfile(id, Remote.seqOf(remote), "serverOnly")],
  };
};

/** A hint inside a tax year: Save switches to that year so the field is visible. */
const YEAR_PATH = /^years\.(\d{4})\./u;
const EMPTY_TARGET = { _tag: "Kinds", kinds: [] } as const;

const gateOf = (state: TaxProfileState, ctx: PageContext) => {
  const first = Arr.head(hintsOf(state.draft, ctx.today));
  const payload = payloadOf(state.draft);
  return {
    first,
    payload,
    gate: autosaveGate({
      valid: Option.isNone(first) && Option.isSome(payload),
      pending: [],
      target: EMPTY_TARGET,
    }),
  };
};

const yearFromHint = (first: Option.Option<{ readonly path: string }>, fallback: string): string =>
  first.pipe(
    Option.flatMap((hint) => Option.fromNullishOr(YEAR_PATH.exec(hint.path)?.[1])),
    Option.getOrElse(() => fallback),
  );

const applyAutosaveStep = (
  state: TaxProfileState,
  step: AutosaveStep<Failure>,
  id: WorkspaceId | undefined,
  payload: Option.Option<TaxProfile>,
  first: Option.Option<{ readonly path: string }>,
): Result => {
  const current = Remote.dataOf(state.remote);
  if (
    step.directive._tag === "Write" &&
    id !== undefined &&
    current !== undefined &&
    Option.isSome(payload)
  ) {
    return {
      model: { ...state, saving: true, failure: null, saved: false, autosave: step.state },
      commands: [saveProfile(id, current.revision, payload.value, step.directive.seq)],
    };
  }
  if (step.state.status._tag === "ValidationError") {
    return {
      model: {
        ...state,
        saving: false,
        showErrors: true,
        saved: false,
        year: yearFromHint(first, state.year),
        autosave: step.state,
      },
    };
  }
  return {
    model: { ...state, saving: step.state.status._tag === "Saving", autosave: step.state },
  };
};

const flushOrRetry = (
  state: TaxProfileState,
  ctx: PageContext,
  id: WorkspaceId | undefined,
  allowRetry: boolean,
): Result => {
  if (id === undefined || Remote.dataOf(state.remote) === undefined) return { model: state };
  const { first, payload, gate } = gateOf(state, ctx);
  const canRetry =
    allowRetry &&
    (state.autosave.status._tag === "Failed" ||
      (state.autosave.status._tag === "WaitingToSync" &&
        state.autosave.status.reason === "PendingSync"));
  const step = canRetry
    ? Autosave.retry(state.autosave, gate)
    : Autosave.flush(state.autosave, gate);
  return applyAutosaveStep(state, step, id, payload, first);
};

const remoteHandlers = (state: TaxProfileState, ctx: PageContext, id: WorkspaceId | undefined) =>
  ({
    Got: ({ seq, data }) => {
      const remote = Remote.succeed(state.remote, seq, data);
      if (remote === state.remote) return { model: state };
      return {
        model: {
          ...state,
          remote,
          draft: draftOf(data.profile),
          saving: false,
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
    Saved: ({ seq, data }) => {
      const { first, payload, gate } = gateOf(state, ctx);
      const step = Autosave.settle(state.autosave, seq, { _tag: "Confirmed" }, gate);
      const settled = step.state.status._tag === "Saved";
      const next: TaxProfileState = {
        ...state,
        remote: { _tag: "Loaded", seq: Remote.seqOf(state.remote) + 1, data },
        draft: settled ? draftOf(data.profile) : state.draft,
        saving: false,
        showErrors: false,
        failure: null,
        saved: settled,
        autosave: step.state,
      };
      return applyAutosaveStep(next, step, id, payload, first);
    },
    FailedSave: ({ seq, failure }) => {
      const { gate } = gateOf(state, ctx);
      const step = Autosave.settle(state.autosave, seq, autosaveFailure(failure), gate);
      return {
        model: {
          ...state,
          saving: false,
          failure,
          autosave: step.state,
        },
      };
    },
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
    ...remoteHandlers(state, ctx, id),
    Save: () => flushOrRetry(state, ctx, id, true),
    Blurred: () => flushOrRetry(state, ctx, id, false),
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
