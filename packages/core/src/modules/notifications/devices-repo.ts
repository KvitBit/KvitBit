/**
 * `PushDevicesRepo`: the user-level `push_devices` table (ADR-0010) and its in-memory twin.
 * Tokens are stored only as ciphertext; callers encrypt/decrypt with the PushTokenCipher.
 */
import type { PushDeviceId, PushPlatform, UserId } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import type { StoreUnavailable } from "../../store/CoreStore";

export interface PushDeviceRecord {
  readonly id: PushDeviceId;
  readonly userId: UserId;
  readonly platform: PushPlatform;
  readonly tokenCiphertext: string;
  readonly tokenHash: string;
  readonly deviceLabel: string;
  readonly lastSeenAt: string;
  readonly revokedAt: string | null;
  readonly createdAt: string;
}

type Fail = StoreUnavailable;

export class PushDevicesRepo extends Context.Service<
  PushDevicesRepo,
  {
    /**
     * Inserts `row`, or on (user_id, token_hash) conflict refreshes ciphertext, label,
     * last_seen_at and clears revoked_at; returns the stored row.
     */
    readonly upsert: (row: PushDeviceRecord) => Effect.Effect<PushDeviceRecord, Fail>;
    /** Non-revoked devices of `userId`, newest `lastSeenAt` first. */
    readonly activeOfUser: (userId: UserId) => Effect.Effect<ReadonlyArray<PushDeviceRecord>, Fail>;
    /** The row by id when it belongs to `userId` (revoked rows included). */
    readonly findOwn: (
      userId: UserId,
      id: PushDeviceId,
    ) => Effect.Effect<Option.Option<PushDeviceRecord>, Fail>;
    /** Sets `revoked_at` when still null; `false` when missing or already revoked. */
    readonly revoke: (id: PushDeviceId, at: string) => Effect.Effect<boolean, Fail>;
  }
>()("@kvitbit/core/modules/notifications/devices-repo/PushDevicesRepo") {}

const newestFirst = (a: PushDeviceRecord, b: PushDeviceRecord) => {
  if (a.lastSeenAt < b.lastSeenAt) return 1;
  return a.lastSeenAt > b.lastSeenAt ? -1 : 0;
};

/** In-memory `PushDevicesRepo` (tests). */
export const PushDevicesRepoMemory: Layer.Layer<PushDevicesRepo> = Layer.effect(
  PushDevicesRepo,
  Effect.gen(function* () {
    const rows = yield* Ref.make<ReadonlyMap<PushDeviceId, PushDeviceRecord>>(new Map());
    const all = rows.pipe(
      Ref.get,
      Effect.map((m) => [...m.values()]),
    );
    return PushDevicesRepo.of({
      upsert: Effect.fn("PushDevicesRepo.upsert")(function* (row: PushDeviceRecord) {
        return yield* Ref.modify(rows, (m) => {
          const stored = Option.match(
            EffectArray.findFirst(
              [...m.values()],
              (r) => r.userId === row.userId && r.tokenHash === row.tokenHash,
            ),
            {
              onNone: () => row,
              onSome: (existing): PushDeviceRecord => ({
                ...existing,
                tokenCiphertext: row.tokenCiphertext,
                deviceLabel: row.deviceLabel,
                lastSeenAt: row.lastSeenAt,
                revokedAt: null,
              }),
            },
          );
          return [stored, new Map(m).set(stored.id, stored)];
        });
      }),
      activeOfUser: Effect.fn("PushDevicesRepo.activeOfUser")(function* (userId: UserId) {
        const list = yield* all;
        return EffectArray.filter(list, (r) => r.userId === userId && r.revokedAt === null).sort(
          newestFirst,
        );
      }),
      findOwn: Effect.fn("PushDevicesRepo.findOwn")(function* (userId: UserId, id: PushDeviceId) {
        const m = yield* Ref.get(rows);
        return Option.filter(Option.fromNullishOr(m.get(id)), (r) => r.userId === userId);
      }),
      revoke: Effect.fn("PushDevicesRepo.revoke")(function* (id: PushDeviceId, at: string) {
        return yield* Ref.modify(rows, (m) => {
          const row = m.get(id);
          if (row === undefined || row.revokedAt !== null) return [false, m];
          return [true, new Map(m).set(id, { ...row, revokedAt: at })];
        });
      }),
    });
  }),
);
