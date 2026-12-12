import { API_PREFIX, DOC_PAGES } from "@kvitbit/api-contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { type PublicPage, siteImage, siteKeywords, siteLogo, supportEmail } from "./pages";

const marker = /<!-- kvitbit:head-meta:start -->[\s\S]*?<!-- kvitbit:head-meta:end -->/;
const headPattern = /<head\b[^>]*>[\s\S]*?<\/head\s*>/i;
const headEnd = /<\/head\s*>/i;
const bodyEnd = /<\/body\s*>/i;
const titleTag = /<title\b[^>]*>[\s\S]*?<\/title\s*>/gi;
const metaTag =
  /<meta\b[^>]*\b(?:name|property)\s*=\s*["'](?:description|keywords|og:[^"']*|twitter:[^"']*)["'][^>]*>/gi;
const managedLink = /<link\b(?=[^>]*\brel\s*=\s*["'](?:canonical|describedby)["'])[^>]*>/gi;
const markdownLink =
  /<link\b(?=[^>]*\brel\s*=\s*["']alternate["'])(?=[^>]*\btype\s*=\s*["']text\/markdown["'])[^>]*>/gi;
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

export const escapeHtml = (text: string) =>
  Str.replaceAll(
    '"',
    "&quot;",
  )(Str.replaceAll(">", "&gt;")(Str.replaceAll("<", "&lt;")(Str.replaceAll("&", "&amp;")(text))));

/** Kvitbit is a personal project: the Organization names no legal entity or street address. */
export const organization = (origin: string) => ({
  "@type": "Organization",
  "@id": `${origin}/#organization`,
  name: "Kvitbit",
  url: origin,
  logo: origin + siteLogo,
  contactPoint: {
    "@type": "ContactPoint",
    email: supportEmail,
    contactType: "customer support",
  },
  address: { "@type": "PostalAddress", addressCountry: "CZ" },
});

const metadata = Effect.fn("encodePageMetadata")(function* (page: PublicPage, origin: string) {
  const url = origin + page.path;
  const imageUrl = origin + siteImage.path;
  const image = escapeHtml(imageUrl);
  const documentTitle = escapeHtml(page.documentTitle ?? page.title);
  const keywords = Arr.join(siteKeywords, ", ");
  const publisher = organization(origin);
  const encoded = yield* Effect.orDie(
    encodeJson({
      "@context": "https://schema.org",
      "@graph": [
        {
          "@type": page.schemaType,
          name: page.title,
          description: page.description,
          url,
          image: imageUrl,
          keywords,
          publisher: { "@id": publisher["@id"] },
          ...page.structuredData,
          ...(page.schemaType === "TechArticle" && { headline: page.title, inLanguage: "en" }),
          ...((page.path === DOC_PAGES.developers.path || page.path === DOC_PAGES.api.path) && {
            about: {
              "@type": "WebAPI",
              name: "Kvitbit REST API",
              url: origin + API_PREFIX,
              documentation: origin + DOC_PAGES.api.path,
            },
          }),
        },
        publisher,
      ],
    }),
  );
  const json = Str.replaceAll("<", "\\u003c")(encoded);
  return Arr.join(
    [
      `<title>${documentTitle}</title>`,
      `<meta name="description" content="${escapeHtml(page.description)}">`,
      `<meta name="keywords" content="${escapeHtml(keywords)}">`,
      `<link rel="canonical" href="${escapeHtml(url)}">`,
      `<link rel="describedby" type="text/markdown" href="${escapeHtml(origin)}/llms.txt">`,
      `<link rel="alternate" type="text/markdown" href="${escapeHtml(origin + page.mirror)}">`,
      '<meta property="og:type" content="website">',
      `<meta property="og:title" content="${documentTitle}">`,
      `<meta property="og:description" content="${escapeHtml(page.description)}">`,
      `<meta property="og:url" content="${escapeHtml(url)}">`,
      `<meta property="og:image" content="${image}">`,
      `<meta property="og:image:width" content="${siteImage.width}">`,
      `<meta property="og:image:height" content="${siteImage.height}">`,
      `<meta property="og:image:alt" content="${escapeHtml(siteImage.alt)}">`,
      '<meta name="twitter:card" content="summary_large_image">',
      `<meta name="twitter:title" content="${documentTitle}">`,
      `<meta name="twitter:description" content="${escapeHtml(page.description)}">`,
      `<meta name="twitter:image" content="${image}">`,
      `<meta name="twitter:image:alt" content="${escapeHtml(siteImage.alt)}">`,
      `<script type="application/ld+json">${json}</script>`,
    ],
    "\n",
  );
});

const escapeReplacement = Str.replaceAll("$", "$$$$");

export const injectHead = Effect.fn("injectPageMetadata")(function* (
  html: string,
  page: PublicPage,
  origin: string,
) {
  const tags = yield* metadata(page, origin);
  if (marker.test(html)) return Str.replace(marker, escapeReplacement(tags))(html);
  const head = headPattern.exec(html)?.[0];
  if (head === undefined) return html;
  const cleaned = Str.replace(
    markdownLink,
    "",
  )(Str.replace(managedLink, "")(Str.replace(metaTag, "")(Str.replace(titleTag, "")(head))));
  const updated = Str.replace(headEnd, escapeReplacement(`${tags}\n</head>`))(cleaned);
  return Str.replace(head, escapeReplacement(updated))(html);
});

/** Injects a static `<noscript>` link before `</body>` so non-JS clients (e.g. Obtainium) see it. */
export const injectAndroidApkLink: {
  (release: { readonly version: string; readonly apkUrl: string }): (html: string) => string;
  (html: string, release: { readonly version: string; readonly apkUrl: string }): string;
} = Fn.dual(
  2,
  (html: string, release: { readonly version: string; readonly apkUrl: string }): string => {
    if (!bodyEnd.test(html)) return html;
    const tag = `<noscript><a href="${escapeHtml(release.apkUrl)}">Download Kvitbit ${escapeHtml(release.version)} APK</a></noscript>`;
    return Str.replace(bodyEnd, escapeReplacement(`${tag}\n</body>`))(html);
  },
);
