import { CurrencyCode, IsoDate, type WorkspaceId } from "@kvitbit/domain/contract";
import type { KvitbitApiClient } from "@kvitbit/ui-port/api/transport";
import { parseIsoDate } from "@kvitbit/ui-port/format";
import { useEffect, useMemo } from "react";
import type { useI18n } from "../../i18n/i18n-provider";
import type { useApi } from "../../runtime/api-runtime";
import type { WorkspaceDefaultsView } from "./codecs";
import {
  buildDocumentInput,
  computeLivePreview,
  type EditorDraft,
  type EditorValidation,
  validateEditorDraft,
} from "./editor-model";
import type { EditorControls } from "./editor-state";
import { useServerPreview } from "./server-preview";

function fxRateDate(draft: EditorDraft | null) {
  if (draft === null) return null;
  if (parseIsoDate(draft.taxableSupplyOn) !== undefined) return draft.taxableSupplyOn;
  return parseIsoDate(draft.issuedOn) === undefined ? null : draft.issuedOn;
}

export function useEditorFx({
  draft,
  run,
  workspaceId,
  controls: { setCnbFx, setFxLoading, setFxUnavailable },
}: {
  readonly draft: EditorDraft | null;
  readonly run: ReturnType<typeof useApi>["run"];
  readonly workspaceId: WorkspaceId;
  readonly controls: EditorControls;
}) {
  // Fetch CNB FX rate whenever non-CZK currency & CNB mode are active.
  const fxCurrency = draft?.currency ?? CurrencyCode.make("CZK");
  const fxMode = draft?.fxMode ?? "cnb";
  const fxDate = fxRateDate(draft);

  useEffect(() => {
    if (fxCurrency === "CZK" || fxMode !== "cnb" || fxDate === null) {
      setCnbFx(null);
      setFxUnavailable(false);
      setFxLoading(false);
      return;
    }
    let live = true;
    setFxLoading(true);
    setFxUnavailable(false);
    run((api) =>
      api.reports.fxRate({
        params: { workspaceId, currency: fxCurrency },
        query: { on: IsoDate.make(fxDate) },
      }),
    )
      .then((res) => {
        if (!live) return;
        setFxLoading(false);
        if (res._tag === "Ok") {
          setCnbFx(res.value);
          setFxUnavailable(false);
        } else {
          setCnbFx(null);
          setFxUnavailable(true);
        }
      })
      .catch(() => {
        if (!live) return;
        setFxLoading(false);
        setCnbFx(null);
        setFxUnavailable(true);
      });
    return () => {
      live = false;
    };
  }, [fxCurrency, fxMode, fxDate, run, workspaceId, setCnbFx, setFxLoading, setFxUnavailable]);
}

export function useEditorCalculation({
  draft,
  workspaceDefaults,
  cnbFx,
  local,
}: {
  readonly draft: EditorDraft | null;
  readonly workspaceDefaults: WorkspaceDefaultsView;
  readonly cnbFx: EditorControls["cnbFx"];
  readonly local: ReturnType<typeof useI18n>["local"];
}) {
  const preview = useMemo(
    () =>
      draft === null
        ? null
        : computeLivePreview(
            draft,
            workspaceDefaults.taxRegime,
            workspaceDefaults.paymentRounding,
            cnbFx,
          ),
    [draft, workspaceDefaults.taxRegime, workspaceDefaults.paymentRounding, cnbFx],
  );

  const validation = useMemo(
    () =>
      draft === null
        ? null
        : validateEditorDraft(draft, {
            contactRequired: local({
              cs: "Vyberte odběratele.",
              en: "Select a customer.",
              pl: "Wybierz nabywcę.",
              sk: "Vyberte odberateľa.",
              uk: "Виберіть клієнта.",
              vi: "Chọn khách hàng.",
            }),
            invalidDate: local({
              cs: "Použijte formát RRRR-MM-DD.",
              en: "Use YYYY-MM-DD format.",
              pl: "Użyj formatu RRRR-MM-DD.",
              sk: "Použite formát RRRR-MM-DD.",
              uk: "Використовуйте формат РРРР-ММ-ДД.",
              vi: "Dùng định dạng YYYY-MM-DD.",
            }),
            dueBeforeIssue: local({
              cs: "Splatnost nesmí být před datem vystavení.",
              en: "Due date cannot be before issue date.",
              pl: "Termin płatności nie może być wcześniejszy niż data wystawienia.",
              sk: "Dátum splatnosti nemôže byť skôr ako dátum vystavenia.",
              uk: "Термін оплати не може бути раніше дати виставлення.",
              vi: "Hạn thanh toán không được trước ngày phát hành.",
            }),
            invalidLine: local({
              cs: "Vyplňte popis, kladné množství a jednotkovou cenu.",
              en: "Enter description, positive quantity and unit price.",
              pl: "Wpisz opis, dodatnią ilość i cenę jednostkową.",
              sk: "Vyplňte popis, kladné množstvo a cenu za jednotku.",
              uk: "Введіть опис, додатну кількість і ціну за одиницю.",
              vi: "Nhập mô tả, số lượng dương và đơn giá.",
            }),
            invalidFx: local({
              cs: "Zadejte kladný kurz a počet jednotek.",
              en: "Enter a positive rate and unit quantity.",
              pl: "Wpisz dodatni kurs i liczbę jednostek.",
              sk: "Zadajte kladný kurz a počet jednotiek.",
              uk: "Введіть додатні курс і кількість одиниць.",
              vi: "Nhập tỷ giá và số đơn vị là số dương.",
            }),
          }),
    [draft, local],
  );

  return { preview, validation };
}

export type EditorCalculation = ReturnType<typeof useEditorCalculation>;

/** Server totals for a locally valid draft. Each edit makes a new draft object, which keys it. */
export function useEditorServerPreview({
  draft,
  validation,
  workspaceId,
  showVat,
}: {
  readonly draft: EditorDraft | null;
  readonly validation: EditorValidation | null;
  readonly workspaceId: WorkspaceId;
  readonly showVat: boolean;
}) {
  const ready =
    draft !== null &&
    validation !== null &&
    !validation.hasErrors &&
    (draft.pricesIncludeVat !== null || !showVat);
  return useServerPreview(
    useMemo(
      () =>
        !ready || draft === null
          ? null
          : {
              key: draft,
              call: (api: KvitbitApiClient) =>
                api.documents.preview({
                  params: { workspaceId },
                  payload: buildDocumentInput(draft),
                }),
            },
      [ready, draft, workspaceId],
    ),
  );
}
