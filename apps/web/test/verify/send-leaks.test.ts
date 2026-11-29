import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { transformEtsx } from "@kvitbit/effect-ui-jsx";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Str from "effect/String";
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
    readFile(Str.endsWith(etsx)(file) ? Str.slice(0, -3)(file) : file) !== undefined;
  host.readFile = (file) => {
    if (!Str.endsWith(etsx)(file)) return readFile(file);
    const original = Str.slice(0, -3)(file);
    const source = readFile(original);
    if (source === undefined) return;
    const result = transformEtsx(source, { fileName: original });
    const diagnostic = result.diagnostics?.[0];
    if (diagnostic !== undefined) throw new Error(`${original}: ${diagnostic.messageText}`);
    return result.text;
  };
  const cache = ts.createModuleResolutionCache(web, host.getCanonicalFileName, options);
  host.resolveModuleNameLiterals = (imports, containingFile) =>
    Arr.map(imports, ({ text }) =>
      ts.resolveModuleName(
        Str.endsWith(".etsx")(text) ? `${text}.ts` : text,
        containingFile,
        options,
        host,
        cache,
      ),
    );
  return ts.createProgram(
    Arr.map(files, (file) => (Str.endsWith(".etsx")(file) ? `${file}.ts` : file)),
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
    Arr.flatMap(checker.getPropertiesOfType(declared), (prop) => prop.declarations ?? []),
  );
  const clean = new Set<ts.Type>();
  const leaks = new Set<ts.Type>();
  function visit(type: ts.Type, seen: Set<ts.Type>): boolean {
    if (leaks.has(type)) return true;
    if (clean.has(type) || seen.has(type)) return false;
    seen.add(type);
    if (type === declared || type.aliasSymbol === send || type.getSymbol() === send) return true;
    if (type.isUnionOrIntersection()) return Arr.some(type.types, (member) => visit(member, seen));
    if (
      type.aliasTypeArguments !== undefined &&
      Arr.some(type.aliasTypeArguments, (arg) => visit(arg, seen))
    )
      return true;
    if ((type.flags & ts.TypeFlags.TypeParameter) !== 0) {
      const bound = checker.getBaseConstraintOfType(type);
      return bound !== undefined && visit(bound, seen);
    }
    return (type.flags & ts.TypeFlags.Object) !== 0 && visitObject(type, seen);
  }

  function visitObject(type: ts.Type, seen: Set<ts.Type>): boolean {
    if (isReference(type) && Arr.some(checker.getTypeArguments(type), (arg) => visit(arg, seen)))
      return true;
    // Library containers are covered through their type arguments. Expanding their
    // methods can instantiate an unbounded series of new types.
    const declarations = (type.getSymbol() ?? type.aliasSymbol)?.declarations;
    if (
      declarations !== undefined &&
      Arr.every(declarations, (node) => {
        const file = node.getSourceFile().fileName;
        return file !== action && !Str.startsWith(web)(file);
      })
    )
      return false;
    const properties = checker.getPropertiesOfType(type);
    if (
      Arr.some(properties, (prop) => Arr.some(prop.declarations ?? [], (node) => brand.has(node)))
    )
      return true;
    return (
      Arr.some(properties, (prop) => visit(checker.getTypeOfSymbol(prop), seen)) ||
      Arr.some(checker.getIndexInfosOfType(type), ({ type: value }) => visit(value, seen)) ||
      Arr.some(signatures(type), (signature) => visitSignature(signature, seen))
    );
  }

  function signatures(type: ts.Type) {
    return [...type.getCallSignatures(), ...type.getConstructSignatures()];
  }

  function visitSignature(signature: ts.Signature, seen: Set<ts.Type>) {
    return (
      visit(signature.getReturnType(), seen) ||
      Arr.some(signature.getParameters(), (param) => visit(checker.getTypeOfSymbol(param), seen))
    );
  }

  return (type: ts.Type) => {
    const seen = new Set<ts.Type>();
    const found = visit(type, seen);
    if (found) leaks.add(type);
    // Only a complete negative walk establishes that every visited type is clean.
    else for (const visited of seen) clean.add(visited);
    return found;
  };
}

function moduleExport(program: ts.Program, file: string, name: string) {
  const checker = program.getTypeChecker();
  const source = program.getSourceFile(file);
  const module = source === undefined ? undefined : checker.getSymbolAtLocation(source);
  const symbol =
    module === undefined
      ? undefined
      : Option.getOrUndefined(
          Arr.findFirst(checker.getExportsOfModule(module), (entry) => entry.name === name),
        );
  if (symbol === undefined) throw new Error(`${file} must export ${name}`);
  return symbol;
}

function findLeaks(program: ts.Program, files: ts.SourceFile[], send: ts.Symbol) {
  const checker = program.getTypeChecker();
  const containsSend = sendDetector(checker, send);
  const leaks: string[] = [];
  for (const file of files) {
    const module = checker.getSymbolAtLocation(file);
    for (const symbol of module === undefined ? [] : checker.getExportsOfModule(module)) {
      const target =
        (symbol.flags & ts.SymbolFlags.Alias) !== 0 ? checker.getAliasedSymbol(symbol) : symbol;
      const value = checker.getTypeOfSymbol(target);
      const signatures = value.getCallSignatures();
      // A view may take a Send supplied by its owner. Inspect what the function exposes.
      const receivesSend = signatures.length > 0 && checker.getPropertiesOfType(value).length === 0;
      const exposesSend =
        value.aliasSymbol === send ||
        (receivesSend
          ? Arr.some(signatures, (signature) => containsSend(signature.getReturnType()))
          : containsSend(value));
      if (exposesSend || containsSend(checker.getDeclaredTypeOfSymbol(target))) {
        leaks.push(`${file.fileName} exports ${symbol.name}`);
      }
    }
    const scan = (node: ts.Node): void => {
      const signature = ts.isFunctionLike(node)
        ? checker.getSignatureFromDeclaration(node)
        : undefined;
      if (signature !== undefined && containsSend(signature.getReturnType())) {
        const { line } = file.getLineAndCharacterOfPosition(node.getStart(file));
        leaks.push(`${file.fileName}:${line + 1} returns Send`);
      }
      ts.forEachChild(node, scan);
    };
    scan(file);
  }
  return leaks;
}

function factoryReferences(program: ts.Program, files: readonly ts.SourceFile[]) {
  const checker = program.getTypeChecker();
  const createSend = moduleExport(program, action, "createSend");
  const imports: string[] = [];
  for (const file of files) {
    const scan = (node: ts.Node): void => {
      const namedImport =
        ts.isImportSpecifier(node) && (node.propertyName ?? node.name).text === createSend.name;
      const propertyAccess =
        ts.isPropertyAccessExpression(node) && node.name.getText(file) === createSend.name;
      let symbol: ts.Symbol | undefined;
      if (namedImport || propertyAccess) symbol = checker.getSymbolAtLocation(node.name);
      if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
        const key = node.propertyName ?? node.name;
        const declaration = node.parent.parent;
        if (
          (ts.isIdentifier(key) || ts.isStringLiteral(key)) &&
          key.text === createSend.name &&
          ts.isVariableDeclaration(declaration) &&
          declaration.initializer !== undefined
        ) {
          symbol = checker.getPropertyOfType(
            checker.getTypeAtLocation(declaration.initializer),
            key.text,
          );
        }
      }
      const target =
        symbol === undefined || (symbol.flags & ts.SymbolFlags.Alias) === 0
          ? symbol
          : checker.getAliasedSymbol(symbol);
      if (target === createSend) imports.push(file.fileName);
      ts.forEachChild(node, scan);
    };
    scan(file);
  }
  return imports;
}

test("web exports and function returns keep Send private", () => {
  const paths = ts.sys.readDirectory(`${web}src`, [".ts", ".tsx", ".etsx"]);
  const program = programFor([...paths, action]);
  const files = Arr.filter(program.getSourceFiles(), (file) =>
    Str.startsWith(`${web}src/`)(file.fileName),
  );
  const allowed = new Set([`${web}src/app/page.ts`, `${web}src/main.etsx.ts`]);
  expect(
    factoryReferences(
      program,
      Arr.filter(files, (file) => !allowed.has(file.fileName)),
    ),
  ).toEqual([]);
  expect(findLeaks(program, files, moduleExport(program, action, "Send"))).toEqual([]);
}, 120_000);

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
      Arr.join(
        [
          'import type { Send as Dispatch } from "./send-fixture";',
          "type Alias = Dispatch<string>;",
          "declare const dispatch: Alias;",
          "export const exposed = [{ dispatch }];",
          "const local = () => ({ nested: [{ dispatch }] });",
          "export const clean = (message: string) => message.length;",
        ],
        "\n",
      ),
    ],
  ]);
  const program = programFor(
    [definition, view],
    (file) => sources.get(file) ?? ts.sys.readFile(file),
  );
  const files = Arr.filter(program.getSourceFiles(), (file) => file.fileName === `${view}.ts`);
  expect(findLeaks(program, files, moduleExport(program, definition, "Send"))).toEqual([
    `${view}.ts exports exposed`,
    `${view}.ts:5 returns Send`,
  ]);
});

test("resolves a destructured factory from the runtime namespace", () => {
  const path = `${web}src/factory-fixture.etsx`;
  const source = Arr.join(
    [
      'import * as runtime from "@kvitbit/effect-ui-jsx/runtime";',
      "const { createSend: make } = runtime;",
      'make(Symbol("owner"));',
      "const { createSend: unrelated } = { createSend: () => 0 };",
      "unrelated();",
    ],
    "\n",
  );
  const program = programFor([path, action], (file) =>
    file === path ? source : ts.sys.readFile(file),
  );
  const files = Arr.filter(program.getSourceFiles(), (file) => file.fileName === `${path}.ts`);
  expect(factoryReferences(program, files)).toEqual([`${path}.ts`]);
});
