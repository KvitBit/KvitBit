/**
 * Workspace branding operations: theme/branding validation, image uploads/downloads/removals,
 * and branding preview rendering.
 */

import type {
  BrandingImage,
  BrandingPatch,
  Caller,
  FileDownload,
  Issue,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import { Hex, NotFound, ThemeSource } from "@kvitbit/domain/contract";
import { BlobKey, BlobTooLarge } from "@kvitbit/domain/ports";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as EffectString from "effect/String";
import { authorizeInWorkspace } from "../../policy/Policy";
import { sha256Hex } from "../../shared/hash";
import {
  type Branding,
  type SettingsPatchFields as SettingsPatch,
  type StoredImageRef,
  toPublicImageRef,
} from "./model";
import {
  BRANDING_IMAGE_MAX_BYTES,
  BRANDING_IMAGE_TYPES,
  FOOTER_MAX_LENGTH,
  failIssues,
  IMAGE_SIGNATURE_BYTES,
  invalid,
  issue,
  matchesImageSignature,
  nowIso,
  storeOnly,
} from "./rules";
import {
  audit,
  preflight,
  recheck,
  requireOpen,
  type WorkspaceServices,
  type WorkspacesImpl,
} from "./support";

const encodeJson = Schema.encodeOption(Schema.fromJsonString(Schema.Unknown));

const isBrandingImageType = Schema.is(Schema.Literals(BRANDING_IMAGE_TYPES));

export const brandingKey: {
  (image: BrandingImage, sha256: string): (workspaceId: WorkspaceId) => BlobKey;
  (workspaceId: WorkspaceId, image: BrandingImage, sha256: string): BlobKey;
} = Fn.dual(
  3,
  (workspaceId: WorkspaceId, image: BrandingImage, sha256: string): BlobKey =>
    BlobKey.make(`branding/${workspaceId}/${image}/${sha256}`),
);

/** Material Theme Builder JSON is at most 64 KB encoded (domain theme.ts). */
const THEME_JSON_MAX_BYTES = 64 * 1024;

interface RawBrandingPatch {
  readonly accentColor?: string | undefined;
  readonly footerText?: string | null | undefined;
  readonly theme?: unknown;
}

/** The issue a theme source raises, or null when it is acceptable (contrast is apps/server's). */
const themeIssueOf = (theme: RawBrandingPatch["theme"]): Issue["code"] | null => {
  if (theme === undefined || theme === null) return null;
  if (Predicate.hasProperty(theme, "_tag") && theme._tag === "Seed") {
    return Predicate.hasProperty(theme, "seed") && Schema.is(Hex)(theme.seed)
      ? null
      : "theme.seed_invalid";
  }
  if (Predicate.hasProperty(theme, "_tag") && theme._tag === "MaterialThemeBuilder") {
    if (!(Predicate.hasProperty(theme, "json") && Predicate.isObject(theme.json)))
      return "theme.json_invalid";
    const encoded = encodeJson(theme.json);
    if (Option.isNone(encoded)) return "theme.json_invalid";
    const size = new TextEncoder().encode(encoded.value).byteLength;
    return size > THEME_JSON_MAX_BYTES ? "theme.too_large" : null;
  }
  return Schema.is(ThemeSource)(theme) ? null : "request.malformed";
};

// Branding validation shared by updateSettings and previewBranding.
export const brandingIssues = (patch: {
  readonly accentColor?: string | undefined;
  readonly footerText?: string | null | undefined;
  readonly theme?: unknown;
}): Array<Issue> => {
  const issues: Array<Issue> = [];
  const themeIssue = themeIssueOf(patch.theme);
  if (themeIssue !== null) issues.push(issue(["branding", "theme"], themeIssue));
  if (patch.accentColor !== undefined && !Schema.is(Hex)(patch.accentColor)) {
    issues.push(issue(["branding", "accentColor"], "branding.accent_invalid"));
  }
  if (
    patch.footerText !== undefined &&
    patch.footerText !== null &&
    patch.footerText.length > FOOTER_MAX_LENGTH
  ) {
    issues.push(issue(["branding", "footerText"], "request.malformed"));
  }
  return issues;
};

export const mergeBranding: {
  (patch: SettingsPatch["branding"] | BrandingPatch | undefined): (current: Branding) => Branding;
  (current: Branding, patch: SettingsPatch["branding"] | BrandingPatch | undefined): Branding;
} = Fn.dual(
  2,
  (current: Branding, patch: SettingsPatch["branding"] | BrandingPatch | undefined): Branding => {
    if (patch === undefined) return current;
    const merged = { ...current };
    if (patch.pdfTemplate !== undefined) merged.pdfTemplate = patch.pdfTemplate;
    if (patch.accentColor !== undefined) merged.accentColor = Hex.make(patch.accentColor);
    if (patch.footerText !== undefined) merged.footerText = patch.footerText;
    if (patch.theme === null || Schema.is(ThemeSource)(patch.theme)) merged.theme = patch.theme;
    return merged;
  },
);

const copyBrandingBytes = (parts: ReadonlyArray<Uint8Array>, length: number) => {
  const out = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    if (offset >= length) break;
    const take = part.subarray(0, length - offset);
    out.set(take, offset);
    offset += take.byteLength;
  }
  return out;
};

const readBrandingBytes = Effect.fnUntraced(function* <E = never>(
  contentType: (typeof BRANDING_IMAGE_TYPES)[number],
  stream: Stream.Stream<Uint8Array, E>,
) {
  // Checked while streaming (W7): the size cap aborts early and the signature is checked
  // as soon as its signature's bytes have arrived (PNG 8, JPEG 3), before any further
  // chunk is pulled.
  const headerBytes = IMAGE_SIGNATURE_BYTES[contentType];
  const parts: Array<Uint8Array> = [];
  let size = 0;
  let headerChecked = false;
  yield* Stream.runForEach(
    stream,
    Effect.fnUntraced(function* (chunk) {
      size += chunk.byteLength;
      if (size > BRANDING_IMAGE_MAX_BYTES) {
        return yield* invalid(["file"], "branding.image_too_large");
      }
      // An owned copy on arrival (`Buffer.slice` would alias): the producer may reuse
      // its buffer, and these bytes are validated, hashed and stored.
      parts.push(new Uint8Array(chunk));
      if (!headerChecked && size >= headerBytes) {
        headerChecked = true;
        if (!matchesImageSignature(contentType, copyBrandingBytes(parts, headerBytes))) {
          return yield* invalid(["file"], "branding.image_type_rejected");
        }
      }
    }),
  );
  const bytes = copyBrandingBytes(parts, size);
  if (!(headerChecked || matchesImageSignature(contentType, bytes))) {
    return yield* invalid(["file"], "branding.image_type_rejected");
  }
  return bytes;
});

export const setBrandingImage = Effect.fnUntraced(function* <E = never>(
  services: Pick<WorkspaceServices, "repo" | "blobs" | "store">,
  caller: Caller,
  image: BrandingImage,
  file: { readonly contentType: string; readonly bytes: Stream.Stream<Uint8Array, E> },
) {
  const { caller: workspaceCaller, workspaceId } = yield* authorizeInWorkspace(
    caller,
    "workspace.settings",
  );
  yield* preflight(services, workspaceCaller, workspaceId, "workspace.settings");
  const contentType = EffectString.toLowerCase(file.contentType);
  if (!isBrandingImageType(contentType)) {
    return yield* invalid(["contentType"], "branding.image_type_rejected");
  }
  const bytes = yield* readBrandingBytes(contentType, file.bytes);
  const sha256 = yield* sha256Hex(bytes);
  const key = brandingKey(workspaceId, image, sha256);
  yield* Effect.catchIf(
    services.blobs.put(key, Stream.succeed(bytes), {
      contentType,
      maxBytes: BRANDING_IMAGE_MAX_BYTES,
    }),
    Schema.is(BlobTooLarge),
    (error) =>
      Effect.logDebug("Branding image exceeded the blob limit", error).pipe(
        Effect.andThen(Effect.fail(invalid(["file"], "branding.image_too_large"))),
      ),
  );
  const fresh: StoredImageRef = {
    contentType,
    bytes: bytes.byteLength,
    sha256,
    updatedAt: yield* nowIso,
    blobKey: key,
  };
  return yield* services.store.transaction(
    Effect.gen(function* () {
      const row = yield* storeOnly(services.repo.lockWorkspace(workspaceId));
      yield* requireOpen(row, "workspace.settings");
      yield* recheck(services, workspaceCaller, workspaceId, "workspace.settings");
      const previous = row.branding[image];
      // Idempotent by content hash (C6): the same image keeps its ref and the revision.
      if (previous !== null && previous.sha256 === sha256 && previous.contentType === contentType) {
        return toPublicImageRef(previous);
      }
      const next = yield* storeOnly(
        services.repo.updateWorkspace(
          { ...row, branding: { ...row.branding, [image]: fresh } },
          row.revision,
        ),
      );
      yield* audit(caller, workspaceId, "workspace.branding.image.set", next.revision, [
        {
          path: `branding.${image}`,
          before: previous === null ? null : toPublicImageRef(previous),
          after: toPublicImageRef(fresh),
        },
      ]);
      // Superseded blobs stay: keys are content-addressed, so deleting one here could
      // remove an image a concurrent request just stored again. Housekeeping collects them.
      return toPublicImageRef(fresh);
    }),
  );
});

export const brandingImage = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo" | "blobs">,
  ...[caller, image]: Parameters<WorkspacesImpl["brandingImage"]>
) {
  const { workspaceId } = yield* authorizeInWorkspace(caller, "workspace.read");
  const row = yield* storeOnly(services.repo.getWorkspace(workspaceId));
  const ref = row.branding[image];
  if (ref === null) return yield* NotFound.make({ entity: "BrandingImage", id: image });
  const bytes = yield* Effect.catchTag(
    services.blobs.get(ref.blobKey ?? brandingKey(workspaceId, image, ref.sha256)),
    "BlobMissing",
    () => Effect.fail(NotFound.make({ entity: "BrandingImage", id: image })),
  );
  const download: FileDownload = {
    filename: `${image}.${ref.contentType === "image/png" ? "png" : "jpg"}`,
    contentType: ref.contentType,
    sha256: ref.sha256,
    sizeBytes: ref.bytes,
    bytes,
  };
  return download;
});

export const removeBrandingImage = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo" | "store">,
  ...[caller, image]: Parameters<WorkspacesImpl["removeBrandingImage"]>
) {
  const { caller: workspaceCaller, workspaceId } = yield* authorizeInWorkspace(
    caller,
    "workspace.settings",
  );
  yield* services.store.transaction(
    Effect.gen(function* () {
      const row = yield* storeOnly(services.repo.lockWorkspace(workspaceId));
      yield* requireOpen(row, "workspace.settings");
      yield* recheck(services, workspaceCaller, workspaceId, "workspace.settings");
      const previous = row.branding[image];
      if (previous === null) return;
      const next = yield* storeOnly(
        services.repo.updateWorkspace(
          { ...row, branding: { ...row.branding, [image]: null } },
          row.revision,
        ),
      );
      yield* audit(caller, workspaceId, "workspace.branding.image.remove", next.revision, [
        { path: `branding.${image}`, before: toPublicImageRef(previous), after: null },
      ]);
    }),
  );
});

export const previewBranding = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo" | "preview">,
  ...[caller, input]: Parameters<WorkspacesImpl["previewBranding"]>
) {
  const { workspaceId } = yield* authorizeInWorkspace(caller, "workspace.settings");
  const row = yield* storeOnly(services.repo.getWorkspace(workspaceId));
  yield* requireOpen(row, "workspace.settings");
  yield* failIssues(brandingIssues(input.branding));
  return yield* services.preview.render({
    workspaceId,
    branding: mergeBranding(row.branding, input.branding),
    issuingEntity: row.issuingEntity,
    kind: input.kind,
    language: input.language,
  });
});
