import { describeError } from "@kvitbit/ui-port/api";
import { EditConflicts, type EditReview } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { type ReactNode, useCallback, useContext, useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { type I18n, useI18n } from "../../i18n/i18n-provider";
import { useApi } from "../../runtime/api-runtime";
import { Banner, Button, Text, useOverlay } from "../../ui";
import { KeyboardScrollContext } from "../../ui/keyboard";
import { forkFeatureEffect } from "../ui-effect";

import {
  type Choices,
  candidate,
  type Fields,
  requestedReview,
  type useEditReview,
} from "./edit-model";
import { DiscardReminder } from "./edit-reminders";
import { TargetsContext } from "./review-targets";

interface Props {
  readonly conflict: ReturnType<typeof useEditReview>;
  readonly edits: Fields | null;
  readonly onResolved: () => void;
  readonly preview?: (payload: Fields) => ReactNode;
}
export function InlineReview(props: Props) {
  const { review, unavailable, error, reload } = props.conflict;
  const { t, text } = useI18n();
  if (unavailable !== null)
    return (
      <View>
        <Banner tone="warning" text={t(unavailable.reason)} />
        <DiscardReminder workspaceId={unavailable.workspaceId} row={unavailable} />
        <Button kind="text" label={t("common.action.retry")} onPress={reload} />
      </View>
    );
  if (error !== null)
    return (
      <View>
        <Banner tone="warning" text={text(describeError(error).text)} />
        <Button
          kind="text"
          testID="review-retry"
          label={t("common.action.retry")}
          onPress={reload}
        />
      </View>
    );
  if (props.conflict.waiting) return <Text>{t("common.state.waitingToSync")}</Text>;
  if (review === null) return null;
  return <ReviewForm key={`${review.requestKey}:${review.revision}`} {...props} review={review} />;
}

function groupLabel(key: string, { t }: I18n) {
  switch (key) {
    case "billingEmails":
      return t("contacts.editor.invoicingEmails");
    case "phone":
      return t("common.field.phone");
    case "lines":
      return t("documents.editor.section.lines");
    case "note":
      return t("common.field.note");
    case "terms":
      return t("documents.editor.section.payment");
    case "language":
      return t("contacts.editor.defaults.language");
    case "reminderPolicy":
      return t("contacts.editor.defaults.reminders");
    case "defaultNote":
      return t("contacts.editor.defaults.note");
    case "identity":
    case "roles":
      return t("contacts.editor.title");
    default:
      return t("contacts.editor.defaults.title");
  }
}

type ReviewProps = Props & { readonly review: EditReview };
function ReviewForm(props: ReviewProps) {
  const { review, edits, preview } = props;
  const i18n = useI18n();
  const { local, t } = i18n;
  const [choices, setChoices] = useState<Choices>({});
  const [later, setLater] = useState<boolean>(false);
  const { anchors, focusGroup } = useGroupFocus(review);
  const payload = edits === null ? null : candidate({ review, choices, edits });
  const totals = payload === null || preview === undefined ? null : preview(payload);
  const { busy, save } = useReviewSubmission(props, payload);
  const title = t("error.staleRevision.title");
  if (later) return <Button label={title} onPress={() => setLater(false)} />;
  return (
    <View className="gap-3" testID="edit-review">
      <Text accessibilityRole="header" accessibilityLiveRegion="polite" variant="titleMedium">
        {title}
      </Text>
      <ConflictLinks review={review} focusGroup={focusGroup} />
      {Arr.map(review.groups, (g) => (
        <GroupDetails
          key={g.key}
          g={g}
          anchors={anchors}
          edits={edits}
          choices={choices}
          busy={busy}
          setChoices={setChoices}
        />
      ))}
      {totals}
      <Button
        testID="review-submit"
        label={t("common.action.saveChanges")}
        disabled={payload === null || (preview !== undefined && totals === null)}
        busy={busy}
        onPress={save}
      />
      <Button
        kind="text"
        label={local({
          cs: "Zkontrolovat později",
          en: "Review later",
          pl: "Sprawdź później",
          sk: "Skontrolovať neskôr",
          uk: "Переглянути пізніше",
          vi: "Xem lại sau",
        })}
        onPress={() => setLater(true)}
      />
    </View>
  );
}

function ConflictLinks({
  review,
  focusGroup,
}: {
  readonly review: EditReview;
  readonly focusGroup: (key: string) => void;
}) {
  const i18n = useI18n();
  return (
    <>
      {Arr.map(
        Arr.filter(review.groups, (group) => group.conflict),
        (g) => (
          <Button
            kind="text"
            key={g.key}
            label={groupLabel(g.key, i18n)}
            onPress={() => focusGroup(g.key)}
          />
        ),
      )}
    </>
  );
}

function useGroupFocus(review: EditReview) {
  const api = useApi();
  const scroll = useContext(KeyboardScrollContext);
  const targets = useContext(TargetsContext);
  const anchors = useRef(new Map<string, import("react").ComponentRef<typeof View>>());
  const focusGroup = useCallback(
    (key: string) => {
      const view = targets?.get(key) ?? anchors.current.get(key);
      view?.focus?.();
      if (view !== undefined) scroll?.reveal?.(view);
    },
    [scroll, targets],
  );
  useEffect(() => {
    if (requestedReview.get(api) !== review.requestKey) return;
    const first =
      Option.getOrUndefined(Arr.findFirst(review.groups, (g) => g.conflict)) ?? review.groups[0];
    if (first === undefined) return;
    requestedReview.delete(api);
    focusGroup(first.key);
  }, [api, review, focusGroup]);
  return { focusGroup, anchors };
}

function useReviewSubmission(
  { review, conflict, onResolved }: ReviewProps,
  payload: Fields | null,
) {
  const { store } = useApi();
  const { text } = useI18n();
  const overlay = useOverlay();
  const [busy, setBusy] = useState<boolean>(false);
  const current = useRef<boolean>(true);
  useEffect(() => {
    current.current = true;
    return () => {
      current.current = false;
    };
  }, []);
  const save = () =>
    forkFeatureEffect(
      Effect.gen(function* () {
        if (busy || payload === null) return;
        setBusy(true);
        const res = yield* Effect.promise(() =>
          store((localStore) => EditConflicts.submit(localStore, review, payload)),
        );
        if (!current.current) return;
        setBusy(false);
        if (res._tag === "Err") {
          overlay.toast(text(describeError(res.error).text));
          conflict.reload();
          return;
        }
        conflict.resolved(onResolved);
      }),
    );
  return { busy, save };
}

function GroupDetails({
  g,
  anchors,
  edits,
  choices,
  busy,
  setChoices,
}: {
  readonly g: EditReview["groups"][number];
  readonly anchors: ReturnType<typeof useGroupFocus>["anchors"];
  readonly edits: Props["edits"];
  readonly choices: Choices;
  readonly busy: boolean;
  readonly setChoices: import("react").Dispatch<import("react").SetStateAction<Choices>>;
}) {
  const i18n = useI18n();
  const { local } = i18n;
  const labels = {
    mine: local({ cs: "Vaše", en: "Yours", pl: "Twoje", sk: "Vaše", uk: "Ваше", vi: "Của bạn" }),
    latest: local({
      cs: "Aktuální",
      en: "Latest",
      pl: "Najnowsze",
      sk: "Aktuálne",
      uk: "Останнє",
      vi: "Mới nhất",
    }),
    manual: local({
      cs: "Použít úpravy ve formuláři",
      en: "Use form edits",
      pl: "Użyj zmian z formularza",
      sk: "Použiť úpravy vo formulári",
      uk: "Застосувати зміни з форми",
      vi: "Dùng chỉnh sửa trong biểu mẫu",
    }),
  };
  const original = local({
    cs: "Původní",
    en: "Original",
    pl: "Pierwotne",
    sk: "Pôvodné",
    uk: "Початкове",
    vi: "Ban đầu",
  });
  return (
    <View
      className="gap-2"
      accessible={false}
      focusable
      tabIndex={0}
      ref={(node) => {
        if (node !== null) anchors.current.set(g.key, node);
        else anchors.current.delete(g.key);
      }}
    >
      <Text variant="titleMedium">{groupLabel(g.key, i18n)}</Text>
      {g.original !== null && (
        <Text>
          {original} · {g.original}
        </Text>
      )}
      <Text>
        {labels.mine} · {g.mine}
      </Text>
      <Text>
        {labels.latest} · {g.latest ?? i18n.t("error.review.unknown")}
      </Text>
      {g.conflict &&
        Arr.map(["mine", "latest", "manual"] as const, (choice) => (
          <Button
            key={choice}
            testID={`review-${g.key}-${choice}`}
            kind={choices[g.key] === choice ? "tonal" : "outlined"}
            label={labels[choice]}
            disabled={
              busy ||
              (choice === "manual" && !Arr.some(g.fields, (field) => edits?.[field] !== undefined))
            }
            onPress={() => setChoices((prev) => ({ ...prev, [g.key]: choice }))}
          />
        ))}
    </View>
  );
}
