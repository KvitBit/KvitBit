import { describe, expect, test } from "bun:test";
import * as Option from "effect/Option";
import { receiptPaths, resolveReceiptFilename } from "./receipt-paths";

const documentUri = "file:///data/user/0/com.kvitbit.app/files/";
const paths = receiptPaths(documentUri);
const root = `${documentUri}expense-capture`;
const ref = `${root}/user-1/key-1/receipt.pdf`;

describe("receipt paths", () => {
  test("locates a receipt by user, key and name", () => {
    expect(paths.locate(ref)).toEqual(
      Option.some({ user: "user-1", key: "key-1", name: "receipt.pdf" }),
    );
    expect(paths.locate(`${root}/user-1/key-1/scan%20one.jpg`)).toEqual(
      Option.some({ user: "user-1", key: "key-1", name: "scan one.jpg" }),
    );
  });

  test("accepts a document URI without a trailing slash", () => {
    expect(
      receiptPaths("file:///data/user/0/com.kvitbit.app/files").owns("user-1", "key-1", ref),
    ).toBe(true);
  });

  test("owns only the exact user and key", () => {
    expect(paths.owns("user-1", "key-1", ref)).toBe(true);
    expect(paths.owns("user-2", "key-1", ref)).toBe(false);
    expect(paths.owns("user-1", "key-2", ref)).toBe(false);
  });

  test.each([
    [
      "another root",
      "file:///data/user/0/com.kvitbit.app/cache/expense-capture/user-1/key-1/a.pdf",
    ],
    ["a sibling root", `${documentUri}expense-capture-old/user-1/key-1/a.pdf`],
    ["a non-file scheme", "content://com.kvitbit.app/expense-capture/user-1/key-1/a.pdf"],
    ["a relative ref", "expense-capture/user-1/key-1/a.pdf"],
    ["the key directory", `${root}/user-1/key-1`],
    ["a nested file", `${root}/user-1/key-1/nested/a.pdf`],
    ["a parent segment", `${root}/user-1/../user-1/a.pdf`],
    ["an encoded parent segment", `${root}/user-1/%2E%2E/a.pdf`],
    ["an encoded slash", `${root}/user-1/key-1%2Fother/a.pdf`],
    ["an encoded backslash", `${root}/user-1/key-1/a%5Cb.pdf`],
    ["an empty segment", `${root}/user-1//a.pdf`],
    ["the staging area", `${root}/user-1/.staging/key-1`],
    ["a query", `${root}/user-1/key-1/a.pdf?x=1`],
    ["a fragment", `${root}/user-1/key-1/a.pdf#x`],
    ["malformed encoding", `${root}/user-1/key-1/a%E0.pdf`],
  ])("rejects %s", (_label, candidate) => {
    expect(Option.isNone(paths.locate(candidate))).toBe(true);
    expect(paths.owns("user-1", "key-1", candidate)).toBe(false);
  });

  test("rejects user and key arguments that would not form one segment", () => {
    const escaped = `${root}/user-1/key-1/a.pdf`;
    expect(paths.owns("user-1/key-1", "a.pdf", escaped)).toBe(false);
    expect(paths.owns("", "key-1", escaped)).toBe(false);
  });

  test("keeps referenced files of one user only", () => {
    const keep = paths.referencedBy(
      "user-1",
      new Set([ref, `${root}/user-2/key-9/other.pdf`, "not a uri"]),
    );
    expect(keep(ref)).toBe(true);
    // An equivalent encoding of the same file still counts as referenced.
    expect(keep(`${root}/user-1/key-1/receipt%2Epdf`)).toBe(true);
    expect(keep(`${root}/user-1/key-1/other.pdf`)).toBe(false);
    expect(keep(`${root}/user-1/key-9/other.pdf`)).toBe(false);
    expect(keep(`${root}/user-1/.staging/key-1`)).toBe(false);
    expect(keep("not a uri")).toBe(true);
  });

  test("sanitizes stored file names", () => {
    expect(resolveReceiptFilename(" scan.jpg ")).toBe("scan.jpg");
    expect(resolveReceiptFilename("a/b\\c.pdf")).toBe("a-b-c.pdf");
    expect(resolveReceiptFilename("..")).toBe("receipt");
    expect(resolveReceiptFilename("")).toBe("receipt");
  });
});
