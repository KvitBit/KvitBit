import { BankAccountId, BankMovementDirection, BankMovementStatus } from "@kvitbit/domain/contract";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { useLocalSearchParams } from "expo-router";
import { BankMovementsListScreen } from "../../../../src/features/bank-movements/bank-movements-list-screen";
import { param } from "../../../../src/navigation/routes";

export default function Route() {
  const params = useLocalSearchParams<{
    status?: string;
    direction?: string;
    bankAccountId?: string;
    search?: string;
  }>();
  const initialStatus = Option.getOrUndefined(
    Schema.decodeUnknownOption(BankMovementStatus)(param(params.status)),
  );
  const initialDirection = Option.getOrUndefined(
    Schema.decodeUnknownOption(BankMovementDirection)(param(params.direction)),
  );
  const initialBankAccountId = Option.getOrUndefined(
    Schema.decodeUnknownOption(BankAccountId)(param(params.bankAccountId)),
  );
  const initialSearch = param(params.search);
  return (
    <BankMovementsListScreen
      {...(initialStatus !== undefined ? { initialStatus } : {})}
      {...(initialDirection !== undefined ? { initialDirection } : {})}
      {...(initialBankAccountId !== undefined ? { initialBankAccountId } : {})}
      {...(initialSearch !== undefined ? { initialSearch } : {})}
    />
  );
}
