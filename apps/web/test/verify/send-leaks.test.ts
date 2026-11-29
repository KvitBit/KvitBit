import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { transformEtsx } from "@kvitbit/effect-ui-jsx";
import ts from "typescript";

const web = fileURLToPath(new URL("../../", import.meta.url));
const action = fileURLToPath(
  new URL("../../../../packages/effect-ui-jsx/src/action.ts", import.meta.url),
);
const etsx = ".etsx.ts";

function programFor(files: string[], readFile = ts.sys.readFile) {
  const config = ts.readConfigFile(`${web}tsconfig.json`, ts.sys.readFile);
  const { options } = ts.parseJsonConfigFileContent(config.config, ts.sys, web);
  options.allowImportingTsExtensions = true;
  const host = ts.createCompilerHost(options);
  host.fileExists = (file) =>
    readFile(file.endsWith(etsx) ? file.slice(0, -3) : file) !== undefined;
  host.readFile = (file) => {
    if (!file.endsWith(etsx)) return readFile(file);
    const original = file.slice(0, -3);
    const source = readFile(original);
    if (source === undefined) return;
    const result = transformEtsx(source, { fileName: original });
    const diagnostic = result.diagnostics?.[0];
    if (diagnostic) throw new Error(`${original}: ${diagnostic.messageText}`);
    return result.text;
  };
  const cache = ts.createModuleResolutionCache(web, host.getCanonicalFileName, options);
  host.resolveModuleNameLiterals = (imports, containingFile) =>
    imports.map(({ text }) =>
      ts.resolveModuleName(
        text.endsWith(".etsx") ? `${text}.ts` : text,
        containingFile,
        options,
        host,
        cache,
      ),
    );
  return ts.createProgram(
    files.map((file) => (file.endsWith(".etsx") ? `${file}.ts` : file)),
    options,
    host,
  );
}

function isReference(type: ts.Type): type is ts.TypeReference {
  return "target" in type;
}

function sendDetector(checker: ts.TypeChecker, send: ts.Symbol) {
  const declared = checker.getDeclaredTypeOfSymbol(send);
  const brand = new Set(
    checker.getPropertiesOfType(declared).flatMap((prop) => prop.declarations ?? []),
  );
  function visit(type: ts.Type, seen: Set<ts.Type>): boolean {
    if (seen.has(type)) return false;
    seen.add(type);
    if (type === declared || type.aliasSymbol === send || type.getSymbol() === send) return true;
    if (type.isUnionOrIntersection()) return type.types.some((member) => visit(member, seen));
    if (type.aliasTypeArguments?.some((arg) => visit(arg, seen))) return true;
    if (type.flags & ts.TypeFlags.TypeParameter) {
      const bound = checker.getBaseConstraintOfType(type);
      return bound !== undefined && visit(bound, seen);
    }
    return (type.flags & ts.TypeFlags.Object) !== 0 && visitObject(type, seen);
  }

  function visitObject(type: ts.Type, seen: Set<ts.Type>): boolean {
    if (isReference(type) && checker.getTypeArguments(type).some((arg) => visit(arg, seen)))
      return true;
    // Library containers are covered through their type arguments. Expanding their
    // methods can instantiate an unbounded series of new types.
    const declarations = (type.getSymbol() ?? type.aliasSymbol)?.declarations;
    if (
      declarations?.every((node) => {
        const file = node.getSourceFile().fileName;
        return file !== action && !file.startsWith(web);
      })
    )
      return false;
    const properties = checker.getPropertiesOfType(type);
    if (properties.some((prop) => prop.declarations?.some((node) => brand.has(node)))) return true;
    return (
      properties.some((prop) => visit(checker.getTypeOfSymbol(prop), seen)) ||
      checker.getIndexInfosOfType(type).some(({ type: value }) => visit(value, seen)) ||
      signatures(type).some((signature) => visitSignature(signature, seen))
    );
  }

  function signatures(type: ts.Type) {
    return [...type.getCallSignatures(), ...type.getConstructSignatures()];
  }

  function visitSignature(signature: ts.Signature, seen: Set<ts.Type>) {
    return (
      visit(signature.getReturnType(), seen) ||
      signature.getParameters().some((param) => visit(checker.getTypeOfSymbol(param), seen))
    );
  }

  return (type: ts.Type) => visit(type, new Set());
}

function moduleExport(program: ts.Program, file: string, name: string) {
  const checker = program.getTypeChecker();
  const source = program.getSourceFile(file);
  const module = source && checker.getSymbolAtLocation(source);
  const symbol = module && checker.getExportsOfModule(module).find((entry) => entry.name === name);
  if (symbol === undefined) throw new Error(`${file} must export ${name}`);
  return symbol;
}

function findLeaks(program: ts.Program, files: ts.SourceFile[], send: ts.Symbol) {
  const checker = program.getTypeChecker();
  const containsSend = sendDetector(checker, send);
  const leaks: string[] = [];
  for (const file of files) {
    const module = checker.getSymbolAtLocation(file);
    for (const symbol of module ? checker.getExportsOfModule(module) : []) {
      const target =
        symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
      if (
        containsSend(checker.getTypeOfSymbol(target)) ||
        containsSend(checker.getDeclaredTypeOfSymbol(target))
      ) {
        leaks.push(`${file.fileName} exports ${symbol.name}`);
      }
    }
    const scan = (node: ts.Node): void => {
      const signature = ts.isFunctionLike(node) && checker.getSignatureFromDeclaration(node);
      if (signature && containsSend(signature.getReturnType())) {
        const { line } = file.getLineAndCharacterOfPosition(node.getStart(file));
        leaks.push(`${file.fileName}:${line + 1} returns Send`);
      }
      ts.forEachChild(node, scan);
    };
    scan(file);
  }
  return leaks;
}

test("web exports and function returns keep Send private", () => {
  const paths = ts.sys.readDirectory(`${web}src`, [".ts", ".tsx", ".etsx"]);
  const program = programFor([...paths, action]);
  const files = program.getSourceFiles().filter((file) => file.fileName.startsWith(`${web}src/`));
  const checker = program.getTypeChecker();
  const createSend = moduleExport(program, action, "createSend");
  const allowed = new Set([`${web}src/app/page.ts`, `${web}src/main.etsx.ts`]);
  const imports: string[] = [];
  for (const file of files) {
    if (allowed.has(file.fileName)) continue;
    const scan = (node: ts.Node): void => {
      const namedImport =
        ts.isImportSpecifier(node) && (node.propertyName ?? node.name).text === createSend.name;
      const propertyAccess =
        ts.isPropertyAccessExpression(node) && node.name.getText(file) === createSend.name;
      if (namedImport || propertyAccess) {
        const symbol = checker.getSymbolAtLocation(node.name);
        const target =
          symbol &&
          (symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol);
        if (target === createSend) imports.push(file.fileName);
      }
      ts.forEachChild(node, scan);
    };
    scan(file);
  }
  expect(imports).toEqual([]);
  expect(findLeaks(program, files, moduleExport(program, action, "Send"))).toEqual([]);
}, 60_000);

test("detects a nested aliased Send in exports and inferred local returns", () => {
  const definition = `${web}send-fixture.ts`;
  const view = `${web}view-fixture.etsx`;
  const sources = new Map([
    [
      definition,
      "declare const brand: unique symbol; export type Send<M> = { (message: M): void; [brand]: true };",
    ],
    [
      view,
      [
        'import type { Send as Dispatch } from "./send-fixture";',
        "type Alias = Dispatch<string>;",
        "declare const dispatch: Alias;",
        "export const exposed = [{ dispatch }];",
        "const local = () => ({ nested: [{ dispatch }] });",
        "export const clean = (message: string) => message.length;",
      ].join("\n"),
    ],
  ]);
  const program = programFor(
    [definition, view],
    (file) => sources.get(file) ?? ts.sys.readFile(file),
  );
  const files = program.getSourceFiles().filter((file) => file.fileName === `${view}.ts`);
  expect(findLeaks(program, files, moduleExport(program, definition, "Send"))).toEqual([
    `${view}.ts exports exposed`,
    `${view}.ts:5 returns Send`,
  ]);
});
