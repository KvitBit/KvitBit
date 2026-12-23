import { BankMovementId } from "@kvitbit/domain/contract";
import * as Schema from "effect/Schema";
import { useLocalSearchParams } from "expo-router";
import { BankMovementDetailScreen } from "../../../../src/features/bank-movements/bank-movement-detail-screen";
import { ErrorScreen } from "../../../../src/features/shared/error-screen";
import { param } from "../../../../src/navigation/routes";

export default function Route() {
  const params = useLocalSearchParams<{ id?: string }>();
  const rawId = param(params.id) ?? "";
  const id = Schema.decodeOption(BankMovementId)(rawId);
  return id._tag === "Some" ? (
    <BankMovementDetailScreen key={id.value} movementId={id.value} />
  ) : (
    <ErrorScreen kind="not_found" />
  );
}
