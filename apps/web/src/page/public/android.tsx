/** @jsxImportSource @kvitbit/effect-ui-jsx */
import { UiSchema } from "@effect/ui";
/**
 * Screen 03 — /android download & Obtainium instructions + /app/ PWA link.
 */
import { ReleaseInfo } from "@kvitbit/api-contract";
import type { Send } from "@kvitbit/effect-ui-jsx/runtime";
import { Api, Format } from "@kvitbit/ui-port";
import type { SiteResponse } from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { Failure, failureFromUnknown, responseText, site } from "../../app/api";
import { browserOrigin } from "../../app/browser";
import { defineApiCommand } from "../../app/commands";
import { copy, translator } from "../../app/i18n";
import { Intent_ } from "../../app/intent";
import {
  type MessageHandlers,
  type PageContext,
  type PageReturn,
  RouteCases,
} from "../../app/page";
import * as Remote from "../../app/remote";
import type { Markup } from "../../ui/html";
import { svgImage } from "../../ui/html";
import { Icon } from "../../ui/icons";
import {
  Badge,
  Banner,
  Button,
  Card,
  CardTitle,
  Dl,
  Mono,
  PageHeader,
  Skeleton,
} from "../../ui/kit";
import { SkeletonButton, SkeletonDl } from "../../ui/skeletons";
import { buttonVariants, cn, ui } from "../../ui/styles";
import { copyToClipboard, formatBytes } from "./_shared";

export const Route = RouteCases.AndroidDownload;
export type Route = typeof Route.Type;

const NullableReleaseInfo = Schema.NullOr(ReleaseInfo);
const ReleaseRemote = Remote.remoteSchema(NullableReleaseInfo);

export const Model = Schema.Struct({
  route: Route,
  release: ReleaseRemote,
});
export type Model = typeof Model.Type;

export const Message = UiSchema.TaggedEnum({
  GotRelease: { seq: Remote.Seq, release: ReleaseInfo },
  NoRelease: { seq: Remote.Seq },
  FailedRelease: { seq: Remote.Seq, failure: Failure },
  ClickedRetry: {},
  ClickedCopy: { value: Schema.String },
  CopiedValue: { ok: Schema.Boolean },
});
export type Message = typeof Message.Type;

const PRODUCTION_ORIGIN = "https://kvitbit.com";
const ANDROID_PACKAGE = "com.kvitbit.app";
const OBTAINIUM_SOURCE_SETTINGS = {
  customLinkFilterRegex: "/api/mobile/releases/[0-9]+\\.[0-9]+\\.[0-9]+/apk$",
  versionExtractionRegEx: "/api/mobile/releases/([0-9]+\\.[0-9]+\\.[0-9]+)/apk",
  matchGroupToUse: "1",
} as const;

const encodeJson = Fn.flow(
  Schema.encodeResult(Schema.fromJsonString(Schema.Unknown)),
  Result.getOrThrow,
);

const obtainiumImportUrl = (origin: string): string => {
  const appLink = `obtainium://app/${encodeURIComponent(
    encodeJson({
      id: ANDROID_PACKAGE,
      url: new URL("/android", origin).href,
      author: "Kvitbit",
      name: "Kvitbit",
      additionalSettings: encodeJson(OBTAINIUM_SOURCE_SETTINGS),
    }),
  )}`;
  const url = new URL("https://apps.obtainium.imranr.dev/redirect");
  url.searchParams.set("r", appLink);
  return url.href;
};

const fallbackObtainiumOrigin = (): string => {
  const origin = browserOrigin();
  return origin === "http://localhost" ? PRODUCTION_ORIGIN : origin;
};

const local = copy({
  cs: {
    directTitle: "Přímé stažení APK",
    directBody: "Podepsaný balíček APK pro Android. Po stažení povolte instalaci z tohoto zdroje.",
    releasedOn: "Vydáno",
    minSdk: "Minimální Android API",
    verifyTitle: "Ověření balíčku",
    copyCert: "Kopírovat otisk",
    obtainiumStepsTitle: "Jak přidat Kvitbit do Obtainium",
    obtainiumStep1: "1. Nainstalujte Obtainium (z GitHubu nebo F-Droidu).",
    obtainiumStep2:
      "2. Klepněte na tlačítko Přidat do Obtainium níže, nebo zadejte adresu této instance.",
    obtainiumStep3: "3. Obtainium bude automaticky sledovat nové verze a ověřovat podpis APK.",
    pwaTitle: "Mobilní webová aplikace (/app/)",
    pwaBody:
      "Používáte iPhone nebo nechcete instalovat APK? Otevřete mobilní rozhraní Kvitbit přímo v prohlížeči a přidejte si ho na plochu.",
    pwaCta: "Otevřít /app/",
  },
  en: {
    directTitle: "Direct APK download",
    directBody: "Signed Android APK package. Allow installation from your browser when prompted.",
    releasedOn: "Released",
    minSdk: "Minimum Android API",
    verifyTitle: "Package verification",
    copyCert: "Copy fingerprint",
    obtainiumStepsTitle: "How to add Kvitbit in Obtainium",
    obtainiumStep1: "1. Install Obtainium (from GitHub or F-Droid).",
    obtainiumStep2: "2. Tap Add to Obtainium below, or paste this server's release URL.",
    obtainiumStep3: "3. Obtainium tracks new releases and checks the APK signature automatically.",
    pwaTitle: "Mobile web app (/app/)",
    pwaBody:
      "On iPhone or prefer not to install an APK? Open the mobile Kvitbit web app directly in your browser and add it to your home screen.",
    pwaCta: "Open /app/",
  },
  pl: {
    directTitle: "Bezpośrednie pobieranie APK",
    directBody:
      "Podpisany pakiet APK dla Androida. Gdy pojawi się monit, zezwól przeglądarce na instalację.",
    releasedOn: "Wydano",
    minSdk: "Minimalne API Androida",
    verifyTitle: "Weryfikacja pakietu",
    copyCert: "Kopiuj odcisk",
    obtainiumStepsTitle: "Jak dodać Kvitbit do Obtainium",
    obtainiumStep1: "1. Zainstaluj Obtainium (z GitHuba lub F-Droida).",
    obtainiumStep2:
      "2. Stuknij poniżej przycisk „Dodaj do Obtainium” albo wklej adres wydań tego serwera.",
    obtainiumStep3: "3. Obtainium samo śledzi nowe wydania i sprawdza podpis APK.",
    pwaTitle: "Mobilna aplikacja webowa (/app/)",
    pwaBody:
      "Masz iPhone’a albo nie chcesz instalować APK? Otwórz mobilną aplikację webową Kvitbit bezpośrednio w przeglądarce i dodaj ją do ekranu głównego.",
    pwaCta: "Otwórz /app/",
  },
  sk: {
    directTitle: "Priame stiahnutie APK",
    directBody:
      "Podpísaný balík APK pre Android. Keď sa zobrazí výzva, povoľte prehliadaču inštaláciu.",
    releasedOn: "Vydané",
    minSdk: "Minimálne Android API",
    verifyTitle: "Overenie balíka",
    copyCert: "Kopírovať odtlačok",
    obtainiumStepsTitle: "Ako pridať Kvitbit do Obtainia",
    obtainiumStep1: "1. Nainštalujte Obtainium (z GitHubu alebo F-Droidu).",
    obtainiumStep2:
      "2. Ťuknite nižšie na tlačidlo Pridať do Obtainia alebo vložte adresu vydaní tohto servera.",
    obtainiumStep3: "3. Obtainium bude automaticky sledovať nové verzie a overovať podpis APK.",
    pwaTitle: "Mobilná webová aplikácia (/app/)",
    pwaBody:
      "Používate iPhone alebo nechcete inštalovať APK? Otvorte mobilnú webovú aplikáciu Kvitbit priamo v prehliadači a pridajte si ju na plochu.",
    pwaCta: "Otvoriť /app/",
  },
  uk: {
    directTitle: "Пряме завантаження APK",
    directBody:
      "Підписаний пакет APK для Android. Коли з’явиться запит, дозвольте встановлення з браузера.",
    releasedOn: "Випущено",
    minSdk: "Мінімальний рівень Android API",
    verifyTitle: "Перевірка пакета",
    copyCert: "Копіювати відбиток",
    obtainiumStepsTitle: "Як додати Kvitbit в Obtainium",
    obtainiumStep1: "1. Встановіть Obtainium (з GitHub або F-Droid).",
    obtainiumStep2:
      "2. Торкніться кнопки «Додати в Obtainium» нижче або вставте адресу випусків цього сервера.",
    obtainiumStep3: "3. Obtainium автоматично відстежує нові випуски й перевіряє підпис APK.",
    pwaTitle: "Мобільний вебзастосунок (/app/)",
    pwaBody:
      "Маєте iPhone або не хочете встановлювати APK? Відкрийте мобільний вебзастосунок Kvitbit просто в браузері й додайте його на головний екран.",
    pwaCta: "Відкрити /app/",
  },
  vi: {
    directTitle: "Tải APK trực tiếp",
    directBody: "Gói APK Android đã được ký. Khi được hỏi, cho phép trình duyệt cài đặt ứng dụng.",
    releasedOn: "Ngày phát hành",
    minSdk: "Android API tối thiểu",
    verifyTitle: "Xác minh gói",
    copyCert: "Sao chép dấu vân tay",
    obtainiumStepsTitle: "Cách thêm Kvitbit vào Obtainium",
    obtainiumStep1: "1. Cài đặt Obtainium (từ GitHub hoặc F-Droid).",
    obtainiumStep2:
      "2. Nhấn Thêm vào Obtainium bên dưới, hoặc dán URL bản phát hành của máy chủ này.",
    obtainiumStep3: "3. Obtainium tự động theo dõi bản phát hành mới và kiểm tra chữ ký APK.",
    pwaTitle: "Ứng dụng web di động (/app/)",
    pwaBody:
      "Bạn dùng iPhone hoặc không muốn cài APK? Mở ứng dụng web Kvitbit dành cho di động ngay trong trình duyệt và thêm vào màn hình chính.",
    pwaCta: "Mở /app/",
  },
});

const OBTAINIUM_MARK_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" focusable="false" aria-hidden="true"><path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M12 12l8-4.5M12 12v9M12 12L4 7.5"/><path d="M9 14l3 3 3-3"/></svg>';

const decodeRelease = Schema.decodeEffect(Schema.fromJsonString(ReleaseInfo));
/** A 204 response, or a legacy 404, means no release has been published yet. */
const releaseOf = Effect.fn("releaseOf")(function* (response: SiteResponse) {
  if (response.status === 204 || response.status === 404) return null;
  if (response.status < 200 || response.status >= 300) {
    const requestId = Option.getOrNull(Rec.get(response.headers, "x-request-id"));
    return yield* Effect.fail(Api.UiError.unexpected(response.status, requestId));
  }
  return yield* decodeRelease(responseText(response));
});

const fetchLatestRelease = (seq: Remote.Seq) =>
  site({ method: "GET", path: "/api/mobile/releases/latest?allowMissing=1" }).pipe(
    Effect.flatMap(releaseOf),
    Effect.match({
      onSuccess: (release) =>
        release === null ? Message.NoRelease({ seq }) : Message.GotRelease({ seq, release }),
      onFailure: (error) => Message.FailedRelease({ seq, failure: failureFromUnknown(error) }),
    }),
  );

const FetchRelease = defineApiCommand({
  message: Message,
  name: "AndroidFetchRelease",
  args: { seq: Remote.Seq },
  execute: ({ seq }) => fetchLatestRelease(seq),
});

const CopyCmd = defineApiCommand({
  message: Message,
  name: "AndroidCopy",
  args: { value: Schema.String },
  execute: ({ value }) => copyToClipboard(value, (ok) => Message.CopiedValue({ ok })),
});

const initImpl = (route: Route, ctx: PageContext): PageReturn<Model, Message> => {
  if (ctx.initialData?._tag === "AndroidRelease") {
    return {
      model: { route, release: Remote.loaded(ctx.initialData.release) },
    };
  }
  const release = Remote.load(Remote.idle);
  const seq = Remote.seqOf(release);
  return {
    model: { route, release },
    commands: [FetchRelease({ seq })],
  };
};

export const init: {
  (_ctx: PageContext): (route: Route) => PageReturn<Model, Message>;
  (route: Route, _ctx: PageContext): PageReturn<Model, Message>;
} = Fn.dual(2, initImpl);

const updateImpl = (model: Model, message: Message, ctx: PageContext): PageReturn<Model, Message> =>
  Message.match(message, {
    GotRelease: ({ seq, release }) => ({
      model: { ...model, release: Remote.succeed(model.release, seq, release) },
    }),
    NoRelease: ({ seq }) => ({
      model: { ...model, release: Remote.succeed(model.release, seq, null) },
    }),
    FailedRelease: ({ seq, failure }) => ({
      model: { ...model, release: Remote.fail(model.release, seq, failure) },
    }),
    ClickedRetry: () => {
      const release = Remote.load(model.release);
      const seq = Remote.seqOf(release);
      return {
        model: { ...model, release },
        commands: [FetchRelease({ seq })],
      };
    },
    ClickedCopy: ({ value }) => ({
      model,
      commands: [CopyCmd({ value })],
    }),
    CopiedValue: ({ ok }) => ({
      model,
      outMessage: ok ? Intent_.toast(translator(ctx.locale).t("common.toast.copied")) : undefined,
    }),
  } satisfies MessageHandlers<Message, PageReturn<Model, Message>>);

export const update: {
  (message: Message, ctx: PageContext): (model: Model) => PageReturn<Model, Message>;
  (model: Model, message: Message, ctx: PageContext): PageReturn<Model, Message>;
} = Fn.dual(3, updateImpl);

const titleImpl = (_model: Model, ctx: PageContext): string =>
  translator(ctx.locale).t("public.androidDownload.title");

export const title: {
  (ctx: PageContext): (_model: Model) => string;
  (_model: Model, ctx: PageContext): string;
} = Fn.dual(2, titleImpl);

const directDownloadContent = (
  remote: Model["release"],
  ctx: PageContext,
): ReadonlyArray<Markup> => {
  const t = translator(ctx.locale);
  if (remote._tag === "Loading") {
    return [
      <SkeletonDl
        labels={[
          Str.trim(t.t("public.androidDownload.version", { version: "" })),
          Str.trim(t.t("public.androidDownload.size", { size: "" })),
          local(ctx.locale, "releasedOn"),
          local(ctx.locale, "minSdk"),
        ]}
      />,
      <div class={ui.row}>
        <SkeletonButton width="10rem" />
      </div>,
    ];
  }
  const data = Remote.dataOf(remote);
  if (data === null) {
    return [<p class={ui.muted}>{t.t("public.androidDownload.notPublished")}</p>];
  }
  if (data === undefined) return [];
  return [
    <Dl
      rows={[
        [
          Str.trim(t.t("public.androidDownload.version", { version: "" })),
          <Mono value={`${data.version} (${data.versionCode})`} />,
        ],
        [Str.trim(t.t("public.androidDownload.size", { size: "" })), formatBytes(data.sizeBytes)],
        [
          local(ctx.locale, "releasedOn"),
          Format.formatDate({
            locale: ctx.locale,
            date: Str.slice(0, 10)(data.releasedAt),
          }),
        ],
        [local(ctx.locale, "minSdk"), `API ${data.minAndroidSdk}+`],
      ]}
    />,
    <div class={ui.row}>
      <a
        class={buttonVariants({ variant: "primary" })}
        href={data.apkUrl}
        {...{ download: `kvitbit-${data.version}.apk` }}
      >
        <Icon name="download" size={16} />
        {t.t("public.androidDownload.download")}
      </a>
    </div>,
  ];
};

const viewImpl = (model: Model, ctx: PageContext, send: Send<Message>): Markup => {
  const t = translator(ctx.locale);
  const data = Remote.dataOf(model.release);
  const release = data ?? undefined;
  const obtainiumHref = release?.obtainiumUrl ?? obtainiumImportUrl(fallbackObtainiumOrigin());

  return (
    <div class="mx-auto flex w-full max-w-4xl flex-col gap-5 px-6 pt-7 pb-16">
      <PageHeader
        title={t.t("public.androidDownload.title")}
        subtitle={t.t("public.androidDownload.subtitle")}
        headingClass="text-2xl leading-8"
      />
      {model.release._tag === "Failed" && (
        <Banner
          text={t.t("public.androidDownload.releaseFailed")}
          tone="error"
          action={
            <Button
              label={t.t("common.action.retry")}
              onClick={send(Message.ClickedRetry())}
              small={true}
            />
          }
        />
      )}
      <div class="grid grid-cols-[repeat(auto-fit,minmax(280px,1fr))] gap-4">
        <Card>
          <CardTitle
            title={local(ctx.locale, "directTitle")}
            actions={
              release !== undefined
                ? [
                    <Badge
                      label={t.t("public.androidDownload.version", { version: release.version })}
                      tone="paid"
                    />,
                  ]
                : []
            }
          />
          <div class={ui.stack}>
            <p class={ui.muted}>{local(ctx.locale, "directBody")}</p>
            {directDownloadContent(model.release, ctx)}
          </div>
        </Card>
        <Card>
          <div class={ui.row}>
            {/* biome-ignore lint/performance/noImgElement: This local icon uses an SVG data URL. */}
            <img
              class="inline-flex size-9 flex-none items-center justify-center rounded-control bg-primary-container text-on-primary-container"
              src={svgImage(OBTAINIUM_MARK_SVG)}
              alt=""
            />
            <h2>{t.t("public.androidDownload.obtainium.title")}</h2>
          </div>
          <div class={ui.stack}>
            <p class={ui.muted}>{t.t("public.androidDownload.obtainium.body")}</p>
            <div class="flex flex-col gap-1">
              <strong class={ui.small}>{local(ctx.locale, "obtainiumStepsTitle")}</strong>
              <span class={cn(ui.small, ui.muted)}>{local(ctx.locale, "obtainiumStep1")}</span>
              <span class={cn(ui.small, ui.muted)}>{local(ctx.locale, "obtainiumStep2")}</span>
              <span class={cn(ui.small, ui.muted)}>{local(ctx.locale, "obtainiumStep3")}</span>
            </div>
            <div class={ui.row}>
              <a class={buttonVariants({ variant: "primary" })} href={obtainiumHref}>
                {t.t("public.androidDownload.obtainium.cta")}
              </a>
            </div>
          </div>
        </Card>
      </div>
      {model.release._tag === "Loading" ? (
        <Card>
          <CardTitle title={local(ctx.locale, "verifyTitle")} />
          <div class={ui.stack} aria-busy={String(true)}>
            <div class={ui.field}>
              <span class={ui.fieldLabel}>{t.t("public.androidDownload.checksum")}</span>
              <Skeleton width="100%" height="2.75rem" radius="control" />
            </div>
          </div>
        </Card>
      ) : (
        release !== undefined && (
          <Card>
            <CardTitle title={local(ctx.locale, "verifyTitle")} />
            <div class={ui.stack}>
              <div class={ui.field}>
                <span class={ui.fieldLabel}>{t.t("public.androidDownload.checksum")}</span>
                <div class="flex items-center justify-between gap-2.5 break-all rounded-control border border-outline-variant bg-surface-container-low px-2.5 py-2">
                  <Mono value={release.apkSha256} />
                  <Button
                    label={t.t("public.androidDownload.copyChecksum")}
                    onClick={send(Message.ClickedCopy({ value: release.apkSha256 }))}
                    small={true}
                  />
                </div>
              </div>
              <div class={ui.field}>
                <span class={ui.fieldLabel}>{t.t("public.androidDownload.signingCert")}</span>
                <div class="flex items-center justify-between gap-2.5 break-all rounded-control border border-outline-variant bg-surface-container-low px-2.5 py-2">
                  <Mono value={release.signingCertSha256} />
                  <Button
                    label={local(ctx.locale, "copyCert")}
                    onClick={send(Message.ClickedCopy({ value: release.signingCertSha256 }))}
                    small={true}
                  />
                </div>
              </div>
            </div>
          </Card>
        )
      )}
      <Card flat={true}>
        <div class={ui.spread}>
          <div class="flex flex-col gap-1">
            <h2>{local(ctx.locale, "pwaTitle")}</h2>
            <p class={ui.muted}>{local(ctx.locale, "pwaBody")}</p>
          </div>
          <a class={buttonVariants({ variant: "secondary" })} href="/app/" {...{ rel: "external" }}>
            {local(ctx.locale, "pwaCta")}
          </a>
        </div>
      </Card>
    </div>
  );
};

export const view: {
  (ctx: PageContext, send: Send<Message>): (model: Model) => Markup;
  (model: Model, ctx: PageContext, send: Send<Message>): Markup;
} = Fn.dual(3, viewImpl);
