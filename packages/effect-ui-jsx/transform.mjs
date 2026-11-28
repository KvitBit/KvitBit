import { parse } from "@babel/parser";
import * as t from "@babel/types";
import { encodedLength, MappedCodeBuilder, stringIndexToPosition } from "ts-content-mapper";

/**
 * Bind a JSX factory to the surrounding view's typed HTML handle. The
 * generated calls retain their individual prop and child source spans.
 * @param {string} content
 * @param {{fileName?: string, positionEncoding?: import("ts-content-mapper").PositionEncoding}} options
 * @returns {import("ts-content-mapper").TransformResult}
 */
export function transformEtsx(content, options = {}) {
  const positionEncoding = options.positionEncoding ?? "utf-16";
  const builder = new MappedCodeBuilder(content, { positionEncoding });
  const diagnostics = [];

  const reportParseError = (error) => {
    if (!(error instanceof SyntaxError)) throw error;
    const index = typeof error.pos === "number" ? error.pos : 0;
    const char = String.fromCodePoint(content.codePointAt(index) ?? 0);
    diagnostics.push({
      messageText: error.message,
      start: stringIndexToPosition(content, index, positionEncoding),
      length: index < content.length ? encodedLength(char, positionEncoding) : 0,
      code: 1,
    });
  };

  let ast;
  try {
    ast = parse(content, {
      sourceType: "module",
      sourceFilename: options.fileName ?? "module.etsx",
      plugins: ["typescript", "jsx", "decorators"],
      errorRecovery: true,
    });
  } catch (error) {
    reportParseError(error);
    return { ...builder.build(".ts"), diagnostics };
  }

  for (const error of ast.errors ?? []) reportParseError(error);
  if (diagnostics.length > 0) return { ...builder.build(".ts"), diagnostics };

  const jsxNodes = [];
  const scopes = [];
  const identifiers = new Set();
  t.traverseFast(ast, (node) => {
    if (t.isJSXElement(node) || t.isJSXFragment(node)) jsxNodes.push(node);
    if (t.isIdentifier(node)) identifiers.add(node.name);
    if (t.isFunction(node)) {
      const handle = node.params.find(
        (param) => t.isIdentifier(param) && (param.name === "h" || param.name === "_h"),
      );
      if (handle !== undefined)
        scopes.push({ body: node.body, end: node.end, handle: handle.name });
    }
  });

  if (jsxNodes.length === 0) {
    return builder.appendVerbatim(0, content.length).build(".ts");
  }

  const startOf = (node) => node.start;
  const endOf = (node) => node.end;
  scopes.sort(
    (left, right) => left.body.end - left.body.start - (right.body.end - right.body.start),
  );
  const owners = new Set();
  for (const node of jsxNodes) {
    const owner = scopes.find(({ body }) => body.start <= node.start && node.end <= body.end);
    if (owner !== undefined) owners.add(owner);
    else {
      diagnostics.push({
        messageText: "JSX needs an enclosing view or helper with an h or _h parameter.",
        start: stringIndexToPosition(content, node.start, positionEncoding),
        length: encodedLength("<", positionEncoding),
        code: 3,
      });
    }
  }
  if (diagnostics.length > 0) return { ...builder.build(".ts"), diagnostics };

  const freshName = (prefix) => {
    let name = prefix;
    while (identifiers.has(name)) name += "_";
    identifiers.add(name);
    return name;
  };
  const factory = freshName("__effectUiJsx");
  const create = freshName("__createEffectUiJsx");
  const insertions = new Map();
  const insert = (at, text) => insertions.set(at, (insertions.get(at) ?? "") + text);
  for (const { body, end, handle } of owners) {
    const binding = `const ${factory} = ${create}(${handle}); `;
    if (t.isBlockStatement(body)) {
      insert(body.directives.at(-1)?.end ?? body.start + 1, `\n${binding}`);
    } else {
      insert(body.extra?.parenStart ?? body.start, `{ ${binding}return `);
      insert(end, "; }");
    }
  }
  builder.append(`import { createJsx as ${create} } from "@kvitbit/effect-ui-jsx/runtime";\n`);

  const appendVerbatim = (start, end) => {
    let cursor = start;
    for (const [position, value] of insertions) {
      if (position < cursor || position > end) continue;
      builder.appendVerbatim(cursor, position);
      builder.append(value);
      insertions.delete(position);
      cursor = position;
    }
    builder.appendVerbatim(cursor, end);
  };
  const inOrder = [...insertions].sort(([left], [right]) => left - right);
  insertions.clear();
  for (const [position, value] of inOrder) insertions.set(position, value);

  const emitRange = (start, end) => {
    let cursor = start;
    for (const node of jsxNodes) {
      if (startOf(node) < cursor || endOf(node) > end) continue;
      appendVerbatim(cursor, startOf(node));
      emitJsx(node);
      cursor = endOf(node);
    }
    appendVerbatim(cursor, end);
  };

  const emitExpression = (node) => {
    builder.append("(");
    emitRange(startOf(node), endOf(node));
    builder.append(")");
  };

  const emitPropName = (node) => {
    const name = t.isJSXNamespacedName(node)
      ? `${node.namespace.name}:${node.name.name}`
      : node.name;
    const key = name === "__proto__" ? `[${JSON.stringify(name)}]` : JSON.stringify(name);
    builder.appendAlias(key, startOf(node), endOf(node));
  };

  const getChildren = (node) =>
    node.children.flatMap((child) => {
      if (t.isJSXExpressionContainer(child)) {
        return t.isJSXEmptyExpression(child.expression) ? [] : [child.expression];
      }
      if (t.isJSXSpreadChild(child)) {
        diagnostics.push({
          messageText: "JSX spread children are unsupported; pass an array expression instead.",
          start: stringIndexToPosition(content, startOf(child), positionEncoding),
          length: encodedLength(content.slice(startOf(child), endOf(child)), positionEncoding),
          code: 2,
        });
        return [];
      }
      if (t.isJSXText(child)) {
        return t.react
          .buildChildren(t.jsxFragment(t.jsxOpeningFragment(), t.jsxClosingFragment(), [child]))
          .map((literal) => ({ text: literal.value, source: child }));
      }
      return [child];
    });

  const emitChild = (child) => {
    if ("text" in child) {
      builder.appendAtom(JSON.stringify(child.text), startOf(child.source), endOf(child.source));
    } else if (t.isJSXElement(child) || t.isJSXFragment(child)) {
      emitJsx(child);
    } else {
      emitExpression(child);
    }
  };

  const emitProps = (node, isIntrinsic) => {
    if (t.isJSXFragment(node)) {
      builder.append("null");
      return;
    }
    if (node.openingElement.attributes.length === 0) {
      builder.appendAtom(
        isIntrinsic ? "null" : "{}",
        startOf(node.openingElement.name),
        endOf(node.openingElement.name),
      );
      return;
    }
    builder.append("{ ");
    for (const attr of node.openingElement.attributes) {
      if (t.isJSXSpreadAttribute(attr)) {
        builder.append("...");
        emitExpression(attr.argument);
      } else {
        emitPropName(attr.name);
        builder.append(": ");
        const value = attr.value;
        if (!value) {
          builder.appendAtom("true", startOf(attr.name), endOf(attr.name));
        } else if (t.isStringLiteral(value)) {
          builder.appendAtom(
            JSON.stringify(value.value.replace(/\n\s+/g, " ")),
            startOf(value),
            endOf(value),
          );
        } else if (t.isJSXExpressionContainer(value)) {
          if (t.isJSXEmptyExpression(value.expression)) {
            builder.append("undefined");
          } else {
            emitExpression(value.expression);
          }
        } else {
          emitJsx(value);
        }
      }
      builder.append(", ");
    }
    builder.append("}");
  };

  const emitJsx = (node) => {
    const children = getChildren(node);
    if (t.isJSXFragment(node)) {
      builder.append(`${factory}.frag(`);
      children.forEach((child, index) => {
        if (index > 0) builder.append(", ");
        emitChild(child);
      });
      builder.append(")");
      return;
    }
    const opening = node.openingElement;
    const name = opening.name;
    const isIntrinsic =
      t.isJSXNamespacedName(name) || (t.isJSXIdentifier(name) && t.react.isCompatTag(name.name));
    if (isIntrinsic) {
      builder.append(`${factory}.tag(`);
      const tag = t.isJSXNamespacedName(name)
        ? `${name.namespace.name}:${name.name.name}`
        : name.name;
      builder.appendAlias(JSON.stringify(tag), startOf(name), endOf(name));
    } else {
      builder.append(`${factory}.comp(`);
      builder.appendVerbatim(startOf(name), endOf(name));
      if (opening.typeParameters) {
        builder.appendVerbatim(startOf(opening.typeParameters), endOf(opening.typeParameters));
      }
      builder.append(`)(${factory}.h, `);
    }
    if (isIntrinsic) builder.append(", ");
    emitProps(node, isIntrinsic);
    for (const child of children) {
      builder.append(", ");
      emitChild(child);
    }
    builder.append(")");
  };

  emitRange(0, content.length);
  return {
    ...builder.build(".ts"),
    ...(diagnostics.length > 0 ? { diagnostics } : {}),
  };
}
