/** @jsxImportSource @kvitbit/effect-ui-jsx */
import { Component, Mount } from "@effect/ui";
import type { Action } from "@kvitbit/effect-ui-jsx/runtime";
import type { EditReview } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import { Button, Card } from "../ui/kit";
import { ui } from "../ui/styles";
import { EditReviewFlow, type ReviewAction, type ReviewState } from "./edit-review";
import { textOf, translator } from "./i18n";
import type { PageContext } from "./page";
import { reviewCopy } from "./review-copy";

interface Props {
  readonly state: ReviewState;
  readonly ctx: PageContext;
  readonly act: (action: ReviewAction) => Action;
  readonly ready: boolean;
  readonly field: (key: string) => string;
}

// A reminder opens a fresh page. An outbox event during typing must not move focus.
const focusReview = Mount.make("FocusEditReview", { args: {} }, (node: HTMLElement) =>
  Effect.sync(() => {
    if (node.ownerDocument.activeElement === node.ownerDocument.body)
      node.focus({ preventScroll: true });
    return Component.noop;
  }),
);

const groupName = (ctx: PageContext, key: string) => {
  if (key === "phone" || key === "lines") return reviewCopy.text(ctx.locale, key);
  if (key === "billingEmails") return reviewCopy.text(ctx.locale, "emails");
  const { t } = translator(ctx.locale);
  switch (key) {
    case "roles":
      return t("common.field.role");
    case "identity":
      return t("contacts.detail.particulars");
    case "note":
      return t("common.field.note");
    case "language":
      return t("common.field.language");
    case "orderNumber":
      return t("documents.editor.orderNumber");
    case "defaultNote":
      return t("contacts.editor.defaults.note");
    case "reminderPolicy":
      return t("contacts.editor.defaults.reminders");
    case "emailTexts":
      return t("common.field.email");
    case "terms":
      return t("documents.editor.section.payment");
    default:
      return t("contacts.editor.defaults.title");
  }
};

const groups = ({ state, ctx, act, field }: Props, review: EditReview) => {
  const { locale } = ctx;
  const conflicts = Arr.filter(review.groups, (g) => g.conflict);
  const first = conflicts[0] ?? review.groups[0];
  return (
    <div class={ui.stack}>
      <div class={ui.row}>
        {Arr.map(conflicts, (g) => (
          <a class="underline" href={`#review-${g.key}`}>
            {groupName(ctx, g.key)}
          </a>
        ))}
      </div>
      {Arr.map(review.groups, (g) => (
        <fieldset
          class="min-w-0 scroll-mt-24 break-words border border-outline-variant p-3"
          id={`review-${g.key}`}
          tabIndex={-1}
          onMount={first === g ? focusReview({}) : undefined}
          disabled={state.saving}
        >
          <legend>
            <a class="underline" href={`#${field(g.key)}`}>
              {groupName(ctx, g.key)}
            </a>
          </legend>
          {g.original !== null && (
            <p class="whitespace-pre-wrap">
              {reviewCopy.text(locale, "original")} · {g.original}
            </p>
          )}
          {Arr.map(["mine", "latest"] as const, (version) => (
            <div class="flex flex-wrap items-center gap-2 py-1">
              {g.conflict ? (
                <Button
                  label={reviewCopy.text(locale, version)}
                  variant={
                    state.choices[g.key] === (version === "latest") ? "primary" : "secondary"
                  }
                  {...(state.choices[g.key] === (version === "latest")
                    ? { icon: <span>✓</span> }
                    : {})}
                  onClick={act({ _tag: "Choose", key: g.key, latest: version === "latest" })}
                />
              ) : (
                <strong>{reviewCopy.text(locale, version)}</strong>
              )}
              <span class="min-w-0 whitespace-pre-wrap break-all">
                {g[version] ?? translator(locale).t("error.review.unknown")}
              </span>
            </div>
          ))}
        </fieldset>
      ))}
    </div>
  );
};

export const InlineReview = (props: Props) => {
  const { state, ctx, act, ready } = props;
  const { locale } = ctx;
  const tr = translator(locale);
  const review = state.review;
  if (state.unavailable !== undefined)
    return (
      <Card>
        <p role="alert">{tr.t(state.unavailable.reason)}</p>
        <Button label={tr.t("common.action.discard")} onClick={act({ _tag: "Discard" })} />
        <Button label={tr.t("common.action.retry")} onClick={act({ _tag: "Retry" })} />
      </Card>
    );
  if (state.failure !== null)
    return (
      <Card>
        <p role="alert">{textOf(tr, state.failure.text)}</p>
        <Button label={tr.t("common.action.retry")} onClick={act({ _tag: "Retry" })} />
      </Card>
    );
  if (review === null || !EditReviewFlow.matchesViewer(review, ctx)) return null;
  if (state.later)
    return <Button label={reviewCopy.text(locale, "open")} onClick={act({ _tag: "Toggle" })} />;
  return (
    <Card>
      <h2 role="status">{tr.t("error.staleRevision.title")}</h2>
      <p>{reviewCopy.text(locale, "hint")}</p>
      {groups(props, review)}
      {state.staged !== null && <p role="status">{reviewCopy.text(locale, "manual")}</p>}
      <div class={ui.row}>
        {state.staged === null ? (
          <Button
            label={reviewCopy.text(locale, "stage")}
            disabled={!EditReviewFlow.chosen(state, review)}
            onClick={act({ _tag: "Stage" })}
          />
        ) : (
          <Button
            label={
              review.kind === "documents.editDraft"
                ? reviewCopy.text(locale, "confirm")
                : tr.t("common.action.save")
            }
            variant="primary"
            busy={state.saving}
            disabled={!ready}
            onClick={act({ _tag: "Submit" })}
          />
        )}
        <Button
          label={reviewCopy.text(locale, "later")}
          disabled={state.saving}
          onClick={act({ _tag: "Toggle" })}
        />
      </div>
    </Card>
  );
};
