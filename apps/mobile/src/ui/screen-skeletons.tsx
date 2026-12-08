import * as Arr from "effect/Array";
import { View } from "react-native";
import { ListSkeleton, Skeleton } from "./skeleton";
import { cn } from "./styles";
import { Card } from "./surface";

function FieldSkeleton({ labelWidth = "w-24" }: { readonly labelWidth?: string }) {
  return (
    <View className="gap-1.5">
      <Skeleton className={cn("h-3.5", labelWidth)} />
      <Skeleton className="h-11 w-full rounded-sm" />
    </View>
  );
}

/** Mirrors `DocumentEditorScreen` form sections: Customer, Items, Dates, Payment. */
export function DocumentEditorSkeleton(props: { readonly label?: string }) {
  return (
    <View className="gap-4" accessibilityRole="progressbar" accessibilityLabel={props.label}>
      <View className="gap-2">
        <Skeleton className="h-4 w-24" />
        <Card>
          <View className="min-h-16 flex-row items-center gap-3">
            <Skeleton className="size-5 rounded-badge" />
            <View className="flex-1 gap-2">
              <Skeleton className="h-3.5 w-32" />
              <Skeleton className="h-3 w-48" />
            </View>
          </View>
        </Card>
      </View>
      <View className="gap-2">
        <View className="flex-row items-center justify-between gap-2">
          <Skeleton className="h-4 w-20" />
          <Skeleton className="h-10 w-28 rounded-sm" />
        </View>
        <Card>
          <Skeleton className="h-3.5 w-10" />
          <FieldSkeleton labelWidth="w-24" />
          <View className="flex-row gap-3">
            <View className="flex-1">
              <FieldSkeleton labelWidth="w-12" />
            </View>
            <View className="flex-1">
              <FieldSkeleton labelWidth="w-12" />
            </View>
            <View className="flex-1">
              <FieldSkeleton labelWidth="w-20" />
            </View>
          </View>
          <View className="flex-row flex-wrap gap-2">
            <Skeleton className="h-9 w-28 rounded-sm" />
            <Skeleton className="h-9 w-28 rounded-sm" />
            <Skeleton className="h-9 w-36 rounded-sm" />
          </View>
          <Skeleton className="h-3.5 w-36" />
        </Card>
      </View>
      <View className="gap-2">
        <Skeleton className="h-4 w-16" />
        <Card>
          <FieldSkeleton labelWidth="w-24" />
          <FieldSkeleton labelWidth="w-28" />
        </Card>
      </View>
    </View>
  );
}

/** Reserves `EditorFooter` height while the editor initializes on a cold cache. */
export function DocumentEditorFooterSkeleton() {
  return (
    <>
      <Skeleton className="h-11 w-28 rounded-sm" />
      <Skeleton className="h-11 w-24 rounded-sm" />
    </>
  );
}

/** Mirrors `DocumentDetailScreen` (summary card + action bar + tabs + preview card). */
export function DocumentDetailSkeleton(props: { readonly label?: string }) {
  return (
    <View className="gap-4" accessibilityRole="progressbar" accessibilityLabel={props.label}>
      <Card>
        <View className="flex-row items-center justify-between gap-2">
          <Skeleton className="h-6 w-36" />
          <Skeleton className="h-6 w-20 rounded-badge" />
        </View>
        <Skeleton className="h-8 w-40" />
        <View className="gap-2 pt-1">
          <Skeleton className="h-3.5 w-3/4" />
          <Skeleton className="h-3.5 w-1/2" />
        </View>
      </Card>
      <View className="flex-row flex-wrap gap-2">
        <Skeleton className="h-10 w-24 rounded-sm" />
        <Skeleton className="h-10 w-28 rounded-sm" />
        <Skeleton className="h-10 w-24 rounded-sm" />
      </View>
      <Skeleton className="h-10 w-full rounded-sm" />
      <ListSkeleton rows={4} showLeading={false} />
    </View>
  );
}

/** Mirrors detail screens (`ContactDetailScreen`, `ExpenseDetailScreen`, `TemplateDetailScreen`). */
export function DetailCardSkeleton(props: { readonly rows?: number; readonly label?: string }) {
  const rows = props.rows ?? 4;
  return (
    <View className="gap-4" accessibilityRole="progressbar" accessibilityLabel={props.label}>
      <Card>
        <View className="flex-row items-center justify-between gap-2">
          <Skeleton className="h-6 w-44" />
          <Skeleton className="h-6 w-16 rounded-badge" />
        </View>
        <View className="gap-2.5 pt-1">
          {Arr.makeBy(rows, (i) => (
            <View key={`kv-${i}`} className="flex-row items-center justify-between gap-4">
              <Skeleton className="h-3.5 w-24" />
              <Skeleton className="h-3.5 w-36" />
            </View>
          ))}
        </View>
      </Card>
      <ListSkeleton rows={3} showLeading={false} />
    </View>
  );
}

/** Mirrors form-based settings sections (`IssuingEntity`, `TaxRegime`, `DocumentDefaults`, `Branding`). */
export function FormSectionSkeleton(props: {
  readonly fields?: number;
  readonly hasAction?: boolean;
  readonly label?: string;
}) {
  const fields = props.fields ?? 4;
  const hasAction = props.hasAction ?? true;
  return (
    <View className="gap-4" accessibilityRole="progressbar" accessibilityLabel={props.label}>
      <Card>
        {Arr.makeBy(fields, (i) => (
          <FieldSkeleton key={`f-${i}`} labelWidth={i % 2 === 0 ? "w-28" : "w-36"} />
        ))}
        {hasAction && (
          <View className="items-end pt-1">
            <Skeleton className="h-11 w-32 rounded-sm" />
          </View>
        )}
      </Card>
    </View>
  );
}

/** Mirrors switch/toggle lists (`NotificationPreferences`, `WorkspaceNotifications`, `Reminders`). */
export function ToggleListSkeleton(props: { readonly rows?: number; readonly label?: string }) {
  const rows = props.rows ?? 4;
  return (
    <View className="gap-4" accessibilityRole="progressbar" accessibilityLabel={props.label}>
      <Card>
        {Arr.makeBy(rows, (i) => (
          <View
            key={`t-${i}`}
            className={cn(
              "min-h-14 flex-row items-center justify-between gap-3 py-2",
              i < rows - 1 ? "border-b border-outline-variant" : undefined,
            )}
          >
            <View className="flex-1 gap-1.5">
              <Skeleton className={cn("h-3.5", i % 2 === 0 ? "w-1/2" : "w-3/5")} />
              <Skeleton className="h-3 w-3/4" />
            </View>
            <Skeleton className="h-7 w-12 rounded-full" />
          </View>
        ))}
      </Card>
    </View>
  );
}

/** Mirrors multi-card lists (`NumberingSection`, `TeamSection`). */
export function CardListSkeleton(props: { readonly cards?: number; readonly label?: string }) {
  const cards = props.cards ?? 3;
  return (
    <View className="gap-4" accessibilityRole="progressbar" accessibilityLabel={props.label}>
      {Arr.makeBy(cards, (i) => (
        <Card key={`c-${i}`}>
          <View className="flex-row items-center justify-between gap-2">
            <Skeleton className="h-4 w-32" />
            <Skeleton className="h-5 w-16 rounded-badge" />
          </View>
          <Skeleton className="h-3.5 w-3/4" />
          <Skeleton className="h-3 w-1/2" />
        </Card>
      ))}
    </View>
  );
}

/** Mirrors `TaxRegimeSection`: summary card, titled history card, and optional change form. */
export function TaxRegimeSkeleton(props: { readonly editable?: boolean; readonly label?: string }) {
  const editable = props.editable ?? true;
  return (
    <View className="gap-4" accessibilityRole="progressbar" accessibilityLabel={props.label}>
      <Card>
        <View className="flex-row items-center justify-between gap-2">
          <Skeleton className="h-4 w-32" />
          <Skeleton className="h-6 w-20 rounded-badge" />
        </View>
        <Skeleton className="h-3.5 w-3/4" />
      </Card>
      <View className="gap-2">
        <Skeleton className="h-4 w-32" />
        <ListSkeleton rows={2} showLeading={false} />
      </View>
      {editable && (
        <View className="gap-2">
          <Skeleton className="h-4 w-36" />
          <Card>
            <View className="flex-row flex-wrap gap-2">
              <Skeleton className="h-9 w-28 rounded-sm" />
              <Skeleton className="h-9 w-28 rounded-sm" />
              <Skeleton className="h-9 w-32 rounded-sm" />
            </View>
            <FieldSkeleton labelWidth="w-28" />
            <View className="items-end pt-1">
              <Skeleton className="h-11 w-32 rounded-sm" />
            </View>
          </Card>
        </View>
      )}
    </View>
  );
}

function BrandingImageRowSkeleton() {
  return (
    <View className="flex-row items-center gap-3">
      <Skeleton className="size-12 rounded-sm" />
      <View className="flex-1 gap-1.5">
        <Skeleton className="h-3.5 w-24" />
        <Skeleton className="h-3 w-40" />
      </View>
      <Skeleton className="h-9 w-24 rounded-sm" />
    </View>
  );
}

/**
 * Mirrors `BrandingSection` (below personal appearance):
 * 1. Workspace theme card
 * 2. Branding card (logo + stamp image rows, PDF template choice, accent color, footer text)
 * 3. Save button below the branding card
 * 4. PDF preview card (language select, preview button, meta line)
 */
export function BrandingSkeleton(props: { readonly label?: string }) {
  return (
    <View className="gap-4" accessibilityRole="progressbar" accessibilityLabel={props.label}>
      <View className="gap-2">
        <Skeleton className="h-4 w-36" />
        <Card>
          <View className="flex-row flex-wrap gap-2">
            <Skeleton className="h-9 w-24 rounded-sm" />
            <Skeleton className="h-9 w-24 rounded-sm" />
            <Skeleton className="h-9 w-24 rounded-sm" />
          </View>
          <FieldSkeleton labelWidth="w-28" />
        </Card>
      </View>
      <View className="gap-2">
        <Skeleton className="h-4 w-28" />
        <Card>
          <BrandingImageRowSkeleton />
          <BrandingImageRowSkeleton />
          <View className="flex-row flex-wrap gap-2">
            <Skeleton className="h-9 w-28 rounded-sm" />
            <Skeleton className="h-9 w-32 rounded-sm" />
          </View>
          <FieldSkeleton labelWidth="w-28" />
          <FieldSkeleton labelWidth="w-32" />
        </Card>
      </View>
      <View className="items-start">
        <Skeleton className="h-11 w-32 rounded-sm" />
      </View>
      <View className="gap-2">
        <Skeleton className="h-4 w-28" />
        <Card>
          <FieldSkeleton labelWidth="w-24" />
          <Skeleton className="h-11 w-36 rounded-sm" />
          <Skeleton className="h-3.5 w-48" />
        </Card>
      </View>
    </View>
  );
}

/** Mirrors narrow invitation / invited-signup cards. */
export function InvitationSkeleton(props: { readonly label?: string }) {
  return (
    <View className="gap-4" accessibilityRole="progressbar" accessibilityLabel={props.label}>
      <Card>
        <Skeleton className="h-6 w-48" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-3/4" />
        <Skeleton className="mt-2 h-11 w-full rounded-sm" />
      </Card>
    </View>
  );
}
