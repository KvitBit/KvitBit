import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Order from "effect/Order";
import * as Str from "effect/String";
import { installExpoFileSystemStandIn } from "../../testing/expo-modules-stand-in";
import { fileUriRef } from "../transfer/http";
import { onCaptureSessionActivate } from "./capture-session";

// An in-memory stand-in for expo-file-system's object API. Paths are percent-encoded
// URIs like Expo's; `mutated` snapshots the disk after every mutation.
const DOCUMENT = "file:///data/user/0/com.kvitbit.app/files";
let files = new Map<string, Uint8Array>();
let dirs = new Set<string>([DOCUMENT]);
let snapshots: Array<Snapshot> = [];
let shortWrite = false;
let failMove = false;

interface Snapshot {
  readonly files: Map<string, Uint8Array>;
  readonly dirs: Set<string>;
}

const snapshot = (): Snapshot => ({ files: new Map(files), dirs: new Set(dirs) });
const restore = (state: Snapshot) => {
  files = new Map(state.files);
  dirs = new Set(state.dirs);
};
const mutated = () => snapshots.push(snapshot());

class FakeNode {
  readonly uri: string;
  constructor(uri: string) {
    this.uri = uri;
  }
}
type Part = string | FakeNode;
const TRAILING_SLASHES = /\/+$/;
// The first part is a URI or node; later string parts are encoded path segments.
const join = ([first = "", ...rest]: ReadonlyArray<Part>): string =>
  Str.replace(
    TRAILING_SLASHES,
    "",
  )(
    Arr.join(
      [
        first instanceof FakeNode ? first.uri : first,
        ...Arr.map(rest, (part) =>
          part instanceof FakeNode ? part.uri : encodeURIComponent(part),
        ),
      ],
      "/",
    ),
  );
const segments = (uri: string) => Str.split("/")(uri);
const parentOf = (uri: string) => Arr.join(Arr.dropRight(segments(uri), 1), "/");
const below = (uri: string) => Str.startsWith(`${uri}/`);
const childOf = (uri: string) => (candidate: string) => parentOf(candidate) === uri;

class FakeDirectory extends FakeNode {
  constructor(...parts: Array<Part>) {
    super(join(parts));
  }
  get name() {
    return decodeURIComponent(Arr.lastNonEmpty(segments(this.uri)));
  }
  get exists() {
    return dirs.has(this.uri);
  }
  create() {
    for (let uri = this.uri; uri.length >= DOCUMENT.length; uri = parentOf(uri)) dirs.add(uri);
    mutated();
  }
  delete() {
    if (!this.exists) throw new Error(`missing ${this.uri}`);
    for (const uri of Arr.filter([...files.keys()], below(this.uri))) files.delete(uri);
    for (const uri of Arr.filter([...dirs], below(this.uri))) dirs.delete(uri);
    dirs.delete(this.uri);
    mutated();
  }
  list() {
    if (!this.exists) throw new Error(`missing ${this.uri}`);
    const child = childOf(this.uri);
    return [
      ...Arr.map(Arr.filter([...dirs], child), (uri) => new FakeDirectory(uri)),
      ...Arr.map(Arr.filter([...files.keys()], child), (uri) => new FakeFile(uri)),
    ];
  }
}

class FakeFile extends FakeNode {
  constructor(...parts: Array<Part>) {
    super(join(parts));
  }
  get exists() {
    return files.has(this.uri);
  }
  get size() {
    return files.get(this.uri)?.byteLength ?? 0;
  }
  bytes() {
    return Promise.resolve(new Uint8Array(files.get(this.uri) ?? []));
  }
  write(content: Uint8Array) {
    if (!dirs.has(parentOf(this.uri))) return Promise.reject(new Error("no directory"));
    files.set(this.uri, shortWrite ? content.slice(0, 1) : content.slice());
    mutated();
    return Promise.resolve();
  }
  delete() {
    if (!files.delete(this.uri)) throw new Error(`missing ${this.uri}`);
    mutated();
  }
  moveSync(target: FakeFile) {
    const bytes = files.get(this.uri);
    if (failMove || bytes === undefined || !dirs.has(parentOf(target.uri))) {
      throw new Error("move failed");
    }
    files.delete(this.uri);
    files.set(target.uri, bytes);
    mutated();
  }
}

installExpoFileSystemStandIn({
  Directory: FakeDirectory,
  File: FakeFile,
  Paths: { document: new FakeDirectory(DOCUMENT) },
});

const { collectReceiptFiles, removeReceiptBytes, saveReceiptBytes, validReceiptRef } = await import(
  "./receipt-files"
);

const ROOT = `${DOCUMENT}/expense-capture`;
const bytes = (...values: Array<number>) => new Uint8Array(values);
const put = (uri: string, content = bytes(1)) => {
  new FakeDirectory(parentOf(uri)).create();
  files.set(uri, content);
};
const sorted = (uris: Iterable<string>) => Arr.sort([...uris], Order.String);
const listing = () => sorted(files.keys());

beforeAll(() => onCaptureSessionActivate({ userId: "user-1" }));

beforeEach(() => {
  files = new Map();
  dirs = new Set([DOCUMENT]);
  snapshots = [];
  shortWrite = false;
  failMove = false;
});

describe("saving receipt bytes", () => {
  test("publishes the file only under the user's key directory", async () => {
    const ref = await saveReceiptBytes("key-1", "scan one.jpg", bytes(1, 2, 3));
    expect(ref).toEqual(fileUriRef(`${ROOT}/user-1/key-1/scan%20one.jpg`));
    expect(listing()).toEqual([ref.uri]);
    expect(dirs.has(`${ROOT}/user-1/.staging`)).toBe(true);
    expect(await validReceiptRef("user-1", "key-1", ref)).toBe(true);
  });

  test("a key collision never overwrites a committed receipt", async () => {
    const ref = await saveReceiptBytes("same", "one.pdf", bytes(1));
    await expect(saveReceiptBytes("same", "one.pdf", bytes(2))).rejects.toBeDefined();
    expect(files.get(ref.uri)).toEqual(bytes(1));
  });

  test("never leaves a short write behind", async () => {
    shortWrite = true;
    await expect(saveReceiptBytes("key-1", "a.pdf", bytes(1, 2, 3))).rejects.toBeDefined();
    expect(listing()).toEqual([]);
  });

  test("discards staged bytes when the rename fails", async () => {
    failMove = true;
    await expect(saveReceiptBytes("key-1", "a.pdf", bytes(1, 2))).rejects.toBeDefined();
    expect(listing()).toEqual([]);
  });

  test("replaces a staging leftover from an earlier attempt", async () => {
    put(`${ROOT}/user-1/.staging/key-1`, bytes(9, 9, 9, 9));
    const ref = await saveReceiptBytes("key-1", "a.pdf", bytes(1, 2));
    expect(listing()).toEqual([ref.uri]);
    expect(files.get(ref.uri)).toEqual(bytes(1, 2));
  });

  test.each(["", ".", "..", ".staging", "a/b", "a\\b"])("refuses the key %p", async (key) => {
    await expect(saveReceiptBytes(key, "a.pdf", bytes(1))).rejects.toBeDefined();
    expect(listing()).toEqual([]);
  });

  test("refuses to persist in shared-device mode", async () => {
    await onCaptureSessionActivate({ userId: "user-1", ephemeral: true });
    try {
      await expect(saveReceiptBytes("key-1", "a.pdf", bytes(1))).rejects.toBeDefined();
    } finally {
      await onCaptureSessionActivate({ userId: "user-1" });
    }
    expect(listing()).toEqual([]);
  });
});

describe("process death during a save", () => {
  test("every intermediate disk state recovers to the committed refs", async () => {
    const kept = `${ROOT}/user-1/key-0/old.pdf`;
    put(kept);
    snapshots = [snapshot()];
    const ref = await saveReceiptBytes("key-1", "new.pdf", bytes(1, 2, 3));
    const states = [...snapshots];
    expect(states.length).toBeGreaterThan(2);
    // Death before the job row commits: only the earlier ref survives.
    const recovered = await Effect.runPromise(
      Effect.forEach(
        states,
        (state) =>
          Effect.promise(() => {
            restore(state);
            return collectReceiptFiles("user-1", new Set([kept]));
          }).pipe(Effect.map(listing)),
        { concurrency: 1 },
      ),
    );
    expect(recovered).toEqual(Arr.map(states, () => [kept]));
    // Death after the commit: the published file is complete and kept.
    restore(states.at(-1) ?? snapshot());
    await collectReceiptFiles("user-1", new Set([kept, ref.uri]));
    expect(listing()).toEqual(sorted([kept, ref.uri]));
    expect(files.get(ref.uri)).toEqual(bytes(1, 2, 3));
  });
});

describe("collecting receipt files", () => {
  test("keeps referenced files, including another encoding, and drops the rest", async () => {
    const pdf = `${ROOT}/user-1/key-1/invoice.pdf`;
    const photo = `${ROOT}/user-1/key-2/page%201.jpg`;
    put(pdf);
    put(photo);
    put(`${ROOT}/user-1/key-2/page%202.jpg`);
    put(`${ROOT}/user-1/key-3/orphan.jpg`);
    put(`${ROOT}/user-1/key-1/nested/inner.jpg`);
    put(`${ROOT}/user-1/stray.bin`);
    put(`${ROOT}/user-1/.staging/key-4`);
    await collectReceiptFiles("user-1", new Set([pdf, `${ROOT}/user-1/key-2/page 1.jpg`]));
    expect(listing()).toEqual(sorted([pdf, photo]));
    expect(dirs.has(`${ROOT}/user-1/key-3`)).toBe(false);
    expect(dirs.has(`${ROOT}/user-1/.staging`)).toBe(false);
  });

  test("never touches another user's files, even when refs name them", async () => {
    const other = `${ROOT}/user-2/key-1/a.pdf`;
    const legacy = `${ROOT}/anon/key-1/a.pdf`;
    put(other);
    put(legacy);
    put(`${ROOT}/user-1/key-1/a.pdf`);
    await collectReceiptFiles("user-1", new Set([other]));
    expect(listing()).toEqual(sorted([legacy, other]));
  });

  test("is a no-op for an unsafe user or a missing directory", async () => {
    put(`${ROOT}/user-1/key-1/a.pdf`);
    await collectReceiptFiles("..", new Set());
    await collectReceiptFiles("user-1/key-1", new Set());
    await collectReceiptFiles("user-9", new Set());
    expect(listing()).toEqual([`${ROOT}/user-1/key-1/a.pdf`]);
  });
});

describe("validating and removing refs", () => {
  test("validates path ownership even when the file is missing", async () => {
    const ref = fileUriRef(`${ROOT}/user-1/key-1/a.pdf`);
    expect(await validReceiptRef("user-1", "key-1", ref)).toBe(true);
    expect(await validReceiptRef("user-2", "key-1", ref)).toBe(false);
    expect(await validReceiptRef("user-1", "key-2", ref)).toBe(false);
    expect(
      await validReceiptRef("user-1", "key-1", fileUriRef(`${ROOT}/user-1/key-1/../../a.pdf`)),
    ).toBe(false);
  });

  test("removes the key directory of a valid ref only", async () => {
    const ref = `${ROOT}/user-1/key-1/a.pdf`;
    const sibling = `${ROOT}/user-1/key-2/b.pdf`;
    put(ref);
    put(sibling);
    await removeReceiptBytes(fileUriRef(`${ROOT}/user-1/key-2`));
    await removeReceiptBytes(fileUriRef(`${DOCUMENT}/other/x/y/z.pdf`));
    expect(listing()).toEqual([ref, sibling]);
    await removeReceiptBytes(fileUriRef(ref));
    expect(listing()).toEqual([sibling]);
    expect(dirs.has(`${ROOT}/user-1/key-1`)).toBe(false);
  });
});
