import { CurrencyCode, type RegistryResult } from "@kvitbit/domain/contract";
import { describeError, type UiError } from "@kvitbit/ui-port/api";
import { type AddressField, applyAddressInputChange } from "@kvitbit/ui-port/format";
import type { Locale } from "@kvitbit/ui-port/i18n";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Str from "effect/String";
import { type Dispatch, type SetStateAction, useEffect, useState } from "react";
import { useI18n } from "../../i18n/i18n-provider";
import { navigate } from "../../navigation/routes";
import { type ApiRunner, useApi } from "../../runtime/api-runtime";
import {
  isRequestIntentExpired,
  requestIntentReconciliationCopy,
} from "../../runtime/request-intent";
import { useSession } from "../../session/session-provider";
import { lastWorkspace } from "../../workspace/last-workspace";
import { forkFeatureEffect, runFeatureCallback } from "../ui-effect";
import { onboardingInput } from "./onboarding-input";
import {
  type OnboardingFormFields,
  type OnboardingProgress,
  type OnboardingStep,
  onboardingStore,
} from "./onboarding-persistence";
import { saveOnboarding } from "./save-onboarding";

export type AresStatus =
  | { readonly _tag: "idle" }
  | { readonly _tag: "loading" }
  | { readonly _tag: "found"; readonly terminatedOn: string | null }
  | { readonly _tag: "not_found" }
  | { readonly _tag: "unavailable" }
  | { readonly _tag: "error"; readonly message: string };

function initialFields(locale: Locale): OnboardingFormFields {
  return {
    ico: "",
    name: "",
    slug: "",
    dic: "",
    street: "",
    city: "",
    postalCode: "",
    country: "CZ",
    registerEntry: "",
    taxRegime: "non_vat_payer",
    currency: CurrencyCode.make("CZK"),
    docLocale: locale,
    iban: "",
    bic: "",
  };
}

function initialOnboardingStep(step: number | undefined): OnboardingStep {
  return step === 2 || step === 3 ? step : 1;
}

type SetFields = Dispatch<SetStateAction<OnboardingFormFields>>;

function useOnboardingProgress(
  stepAtMount: number | undefined,
  origin: string,
  userId: string | null,
  setFields: SetFields,
) {
  const [step, setStep] = useState<OnboardingStep>(initialOnboardingStep(stepAtMount));
  const [progress, setProgress] = useState<OnboardingProgress | null>(null);
  const [hydratedScope, setHydratedScope] = useState<string | null>(null);
  const activeScope = userId === null ? null : `${origin}\0${userId}`;
  const hydrating = activeScope !== null && hydratedScope !== activeScope;

  useEffect(() => {
    if (userId === null || activeScope === null) {
      setHydratedScope(null);
      return;
    }
    const interrupt = runFeatureCallback({
      effect: Effect.promise(() => onboardingStore.read(origin, userId)),
      onExit: (exit) => {
        if (!Exit.isSuccess(exit)) return;
        const saved = exit.value;
        if (saved !== null) {
          setStep(saved.step);
          setProgress(saved.progress);
          setFields(saved.fields);
        }
        setHydratedScope(activeScope);
      },
    });
    return () => interrupt();
  }, [origin, userId, activeScope, setFields]);

  return { step, setStep, progress, setProgress, hydrating };
}

function aresFields(result: RegistryResult): Partial<OnboardingFormFields> {
  return {
    ico: result.ico,
    name: result.name,
    dic: result.dic ?? "",
    street: result.address.street,
    city: result.address.city,
    postalCode: result.address.postalCode,
    country: result.address.country || "CZ",
    registerEntry: result.registerEntry ?? "",
  };
}

function aresFailure(error: UiError, message: () => string): AresStatus {
  switch (error._tag) {
    case "NotFound":
      return { _tag: "not_found" };
    case "Unavailable":
    case "RateLimited":
      return { _tag: "unavailable" };
    default:
      return { _tag: "error", message: message() };
  }
}

function useOnboardingEntity(
  api: ApiRunner,
  fields: OnboardingFormFields,
  setFields: SetFields,
  clearError: () => void,
) {
  const { t, text } = useI18n();
  const [aresStatus, setAresStatus] = useState<AresStatus>({ _tag: "idle" });
  const [nameError, setNameError] = useState<string | null>(null);
  const trimmedName = Str.trim(fields.name);

  const onNameChange = (value: string) => {
    setFields((previous) => ({ ...previous, name: value }));
    if (nameError !== null) setNameError(null);
  };

  const requireName = () => {
    if (trimmedName !== "") return true;
    setNameError(t("issue.form.required"));
    return false;
  };

  const updateAddressField = (field: Exclude<AddressField, "country">, value: string) => {
    const pasted = applyAddressInputChange(fields, field, value, { includeCountry: false });
    const patch =
      pasted === undefined
        ? { [field]: value }
        : { street: pasted.street, city: pasted.city, postalCode: pasted.postalCode };
    setFields((previous) => ({ ...previous, ...patch }));
  };

  const lookup = Effect.fn("onboarding-screen.handleAresLookup")(function* () {
    const cleaned = Str.replace(/\s+/g, "")(fields.ico);
    if (cleaned.length === 0) return;
    setAresStatus({ _tag: "loading" });
    clearError();
    const result = yield* Effect.promise(() =>
      api.run((client) => client.registry.lookupCompany({ params: { ico: cleaned } })),
    );
    if (result._tag === "Err") {
      setAresStatus(aresFailure(result.error, () => text(describeError(result.error).text)));
      return;
    }
    const prefill = aresFields(result.value);
    setFields((previous) => ({ ...previous, ...prefill }));
    setAresStatus({ _tag: "found", terminatedOn: result.value.terminatedOn });
  });

  return {
    aresStatus,
    nameError,
    onLookup: () => forkFeatureEffect(lookup()),
    onNameChange,
    updateAddressField,
    requireName,
    clearNameError: () => setNameError(null),
  };
}

export function useOnboarding(initialStep: number | undefined) {
  const { locale } = useI18n();
  const api = useApi();
  const { state: session } = useSession();
  const userId = session.status === "signed-in" ? session.user.id : null;
  const [fields, setFields] = useState(() => initialFields(locale));
  const wizard = useOnboardingProgress(initialStep, api.origin, userId, setFields);
  const { step, setStep, progress, hydrating } = wizard;
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const entity = useOnboardingEntity(api, fields, setFields, () => setErrorBanner(null));
  const { requireName, clearNameError } = entity;

  const updateField = <K extends keyof OnboardingFormFields>(
    field: K,
    value: OnboardingFormFields[K],
  ) => setFields((previous) => ({ ...previous, [field]: value }));

  const handleNext = () => {
    setErrorBanner(null);
    advanceStep(step, setStep, requireName, clearNameError);
  };

  const { busy, handleCreate } = useOnboardingSubmit({
    api,
    userId,
    fields,
    wizard,
    requireName,
    setErrorBanner,
  });

  return {
    step,
    fields,
    busy,
    hydrating,
    progress,
    errorBanner,
    updateField,
    entity,
    handleBack: () => setStep((current) => (current === 3 ? 2 : 1)),
    handleNext,
    handleCreate,
  };
}

function advanceStep(
  step: OnboardingStep,
  setStep: (next: OnboardingStep) => void,
  requireName: () => boolean,
  clearNameError: () => void,
) {
  if (step === 1) {
    if (!requireName()) return;
    clearNameError();
    setStep(2);
  } else if (step === 2) {
    setStep(3);
  }
}

function useOnboardingSubmit(input: {
  readonly api: ApiRunner;
  readonly userId: string | null;
  readonly fields: OnboardingFormFields;
  readonly wizard: ReturnType<typeof useOnboardingProgress>;
  readonly requireName: () => boolean;
  readonly setErrorBanner: (message: string | null) => void;
}) {
  const { api, userId, fields, wizard, requireName, setErrorBanner } = input;
  const { text, local } = useI18n();
  const [busy, setBusy] = useState(false);

  const create = Effect.fn("onboarding-screen.handleCreate")(function* () {
    if (userId === null || busy === true || wizard.hydrating === true) return;
    if (!requireName()) {
      wizard.setStep(1);
      return;
    }
    setBusy(true);
    setErrorBanner(null);
    yield* saveAndOpenWorkspace({
      api,
      userId,
      fields,
      wizard,
      onError: (error) =>
        setErrorBanner(
          isRequestIntentExpired(error)
            ? local(requestIntentReconciliationCopy)
            : text(describeError(error).text),
        ),
      onDone: () => setBusy(false),
    });
  });

  return { busy, handleCreate: () => forkFeatureEffect(create()) };
}

const saveAndOpenWorkspace = Effect.fn("Onboarding.saveAndOpenWorkspace")(function* (input: {
  readonly api: ApiRunner;
  readonly userId: string;
  readonly fields: OnboardingFormFields;
  readonly wizard: ReturnType<typeof useOnboardingProgress>;
  readonly onError: (error: UiError) => void;
  readonly onDone: () => void;
}) {
  const { api, userId, fields, wizard, onError, onDone } = input;
  const payload = onboardingInput(fields);
  const saved = yield* Effect.promise(() =>
    saveOnboarding(api, payload, {
      scope: { origin: api.origin, userId },
      fields,
      step: wizard.step,
      progress: wizard.progress,
      onProgress: wizard.setProgress,
    }),
  );
  if (saved.result._tag === "Err") {
    onDone();
    onError(saved.result.error);
    if (saved.step === "issuer") wizard.setStep(1);
    return;
  }
  const ws = saved.result.value;
  yield* Effect.promise(() => lastWorkspace.write(ws.slug));
  onDone();
  navigate({ _tag: "Dashboard", ws: ws.slug }, { replace: true });
});
