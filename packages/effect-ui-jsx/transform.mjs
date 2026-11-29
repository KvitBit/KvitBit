import { parse } from "@babel/parser";
import * as t from "@babel/types";
import { encodedLength, MappedCodeBuilder, stringIndexToPosition } from "ts-content-mapper";

/**
 * Lower JSX to runtime calls and preserve prop and child source spans.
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
  const identifiers = new Set();
  t.traverseFast(ast, (node) => {
    if (t.isJSXElement(node) || t.isJSXFragment(node)) jsxNodes.push(node);
    if (t.isIdentifier(node)) identifiers.add(node.name);
  });

  if (jsxNodes.length === 0) {
    return builder.appendVerbatim(0, content.length).build(".ts");
  }

  const startOf = (node) => node.start;
  const endOf = (node) => node.end;
  const freshName = (prefix) => {
    let name = prefix;
    while (identifiers.has(name)) name += "_";
    identifiers.add(name);
    return name;
  };
  const tagName = freshName("__effectUiTag");
  const compName = freshName("__effectUiComp");
  const fragName = freshName("__effectUiFrag");
  builder.append(
    `import { tag as ${tagName}, comp as ${compName}, frag as ${fragName} } from "@kvitbit/effect-ui-jsx/runtime";\n`,
  );

  const emitRange = (start, end) => {
    let cursor = start;
    for (const node of jsxNodes) {
      if (startOf(node) < cursor || endOf(node) > end) continue;
      builder.appendVerbatim(cursor, startOf(node));
      emitJsx(node);
      cursor = endOf(node);
    }
    builder.appendVerbatim(cursor, end);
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

  const emitProps = (node, isIntrinsic, children) => {
    if (node.openingElement.attributes.length === 0 && children.length === 0) {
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
    if (children.length > 0) {
      builder.append("children: ");
      if (children.length > 1) builder.append("[");
      children.forEach((child, index) => {
        if (index > 0) builder.append(", ");
        emitChild(child);
      });
      if (children.length > 1) builder.append("]");
    }
    builder.append("}");
  };

  const emitJsx = (node) => {
    const children = getChildren(node);
    if (t.isJSXFragment(node)) {
      builder.append(`${fragName}(`);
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
      builder.append(`${tagName}(`);
      const tag = t.isJSXNamespacedName(name)
        ? `${name.namespace.name}:${name.name.name}`
        : name.name;
      builder.appendAlias(JSON.stringify(tag), startOf(name), endOf(name));
    } else {
      builder.append(`${compName}(`);
      builder.appendVerbatim(startOf(name), endOf(name));
      if (opening.typeParameters) {
        builder.appendVerbatim(startOf(opening.typeParameters), endOf(opening.typeParameters));
      }
      builder.append(", ");
    }
    if (isIntrinsic) builder.append(", ");
    emitProps(node, isIntrinsic, isIntrinsic ? [] : children);
    for (const child of isIntrinsic ? children : []) {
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
