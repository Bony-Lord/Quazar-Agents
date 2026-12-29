import ts from "typescript-legacy";
import type { Plugin } from "vite-plus";

const attributes = new Set([
  "title",
  "description",
  "label",
  "placeholder",
  "aria-label",
  "alt",
  "tooltip",
  "heading",
  "emptyMessage",
  "helperText",
  "confirmLabel",
  "cancelLabel",
]);
const human = (text: string) =>
  /[A-Za-z]{2}/.test(text) && text.length < 3000 && !/^(?:https?:|data:|[\w-]+:\/\/)/.test(text);
function jsxText(raw: string): string {
  return raw
    .split(/\r?\n/)
    .map((line, index, lines) => {
      let text = line.replaceAll("\t", " ");
      if (index > 0) text = text.trimStart();
      if (index < lines.length - 1) text = text.trimEnd();
      return text;
    })
    .filter(Boolean)
    .join(" ")
    .replace(/&(?:amp|lt|gt|quot|apos|nbsp);|&#(?:x[\da-f]+|\d+);/gi, (entity) => {
      const named: Record<string, string> = {
        "&amp;": "&",
        "&lt;": "<",
        "&gt;": ">",
        "&quot;": '"',
        "&apos;": "'",
        "&nbsp;": "\u00a0",
      };
      return (
        named[entity] ??
        String.fromCodePoint(
          entity[2]?.toLowerCase() === "x"
            ? Number.parseInt(entity.slice(3, -1), 16)
            : Number(entity.slice(2, -1)),
        )
      );
    });
}

/** Marks static interface text, preserving identifiers, code blocks and existing GT translations. */
export function transformUi(code: string, file: string): { code: string; strings: string[] } {
  const tree = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const changes: { start: number; end: number; text: string }[] = [];
  const strings = new Set<string>();
  const hooked = new Set<ts.FunctionLikeDeclaration>();
  function component(node: ts.Node): ts.FunctionLikeDeclaration | null {
    for (let parent: ts.Node | undefined = node.parent; parent; parent = parent.parent) {
      if (
        !ts.isFunctionDeclaration(parent) &&
        !ts.isFunctionExpression(parent) &&
        !ts.isArrowFunction(parent)
      )
        continue;
      let name = parent.name && ts.isIdentifier(parent.name) ? parent.name.text : "";
      let owner: ts.Node = parent;
      if (
        ts.isCallExpression(owner.parent) &&
        /(?:^|\.)(?:memo|forwardRef)$/.test(owner.parent.expression.getText(tree))
      )
        owner = owner.parent;
      if (!name && ts.isVariableDeclaration(owner.parent) && ts.isIdentifier(owner.parent.name))
        name = owner.parent.name.text;
      if (/^[A-Z]|^use[A-Z]/.test(name) && parent.body && parent.body.pos <= node.pos)
        return parent;
    }
    return null;
  }
  function mark(node: ts.Node, text: string, expression: string) {
    if (!human(text)) return;
    strings.add(text);
    const owner = component(node);
    if (owner) {
      hooked.add(owner);
      // The compiler must see a dependency on the active language, even for static JSX.
      expression = expression.replace(/\)(\}?)$/, ", _uiLang)$1");
    }
    changes.push({
      start: ts.isJsxText(node) ? node.pos : node.getStart(tree),
      end: node.end,
      text: expression,
    });
  }
  // Translate only expressions authored by the application. Runtime values can be a
  // project title, a filename, a service name, or even a user's "Save" message.
  function visible(value: ts.Expression): void {
    if (ts.isStringLiteralLike(value)) {
      mark(value, value.text, `_uiText(${JSON.stringify(value.text)})`);
    } else if (ts.isTemplateExpression(value)) {
      const text =
        value.head.text +
        value.templateSpans.map((part, index) => `{${index}}${part.literal.text}`).join("");
      const args = value.templateSpans.map((part) => part.expression.getText(tree));
      mark(value, text, `_uiFormat(${JSON.stringify(text)}, [${args.join(",")}])`);
    } else if (ts.isConditionalExpression(value)) {
      visible(value.whenTrue);
      visible(value.whenFalse);
    } else if (ts.isParenthesizedExpression(value)) {
      visible(value.expression);
    } else if (
      ts.isBinaryExpression(value) &&
      (value.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken ||
        value.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
        value.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken)
    ) {
      visible(value.right);
    } else {
      visit(value);
    }
  }

  function visit(node: ts.Node) {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      ((node.expression.text === "uiText" && node.arguments.length === 1) ||
        (node.expression.text === "uiFormat" && node.arguments.length === 2))
    ) {
      const owner = component(node);
      if (owner) {
        hooked.add(owner);
        const end = node.arguments.at(-1)!.end;
        changes.push({ start: end, end, text: ", _uiLang" });
      }
    }
    if (
      ts.isJsxElement(node) &&
      ["T", "code", "pre", "script", "style", "svg"].includes(
        node.openingElement.tagName.getText(tree),
      )
    )
      return;
    if (ts.isJsxText(node)) {
      const text = jsxText(node.text);
      mark(node, text, `{_uiText(${JSON.stringify(text)})}`);
      return;
    }
    if (ts.isJsxAttribute(node) && node.initializer && attributes.has(node.name.getText(tree))) {
      if (ts.isStringLiteral(node.initializer)) {
        const text = jsxText(node.initializer.text);
        mark(node.initializer, text, `{_uiText(${JSON.stringify(text)})}`);
      } else if (ts.isJsxExpression(node.initializer) && node.initializer.expression) {
        visible(node.initializer.expression);
      } else {
        visit(node.initializer);
      }
      return;
    }
    if (
      ts.isJsxExpression(node) &&
      node.expression &&
      (ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent))
    ) {
      visible(node.expression);
      return;
    }
    if (
      ts.isPropertyAssignment(node) &&
      attributes.has(node.name.getText(tree)) &&
      ts.isObjectLiteralExpression(node.parent) &&
      ts.isCallExpression(node.parent.parent) &&
      /(?:^|\.)(?:toastManager|threadToastManager|stackedThreadToast)(?:\.add|\.update)?$/.test(
        node.parent.parent.expression.getText(tree),
      )
    ) {
      visible(node.initializer);
      return;
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
  if (!changes.length) return { code, strings: [] };
  for (const owner of hooked) {
    const body = owner.body!;
    if (ts.isBlock(body))
      changes.push({
        start: body.getStart(tree) + 1,
        end: body.getStart(tree) + 1,
        text: "\nconst _uiLang = _uiLocale();\n",
      });
    else {
      changes.push({
        start: body.getStart(tree),
        end: body.getStart(tree),
        text: "{ const _uiLang = _uiLocale(); return (",
      });
      changes.push({ start: body.end, end: body.end, text: "); }" });
    }
  }
  changes.sort((a, b) => b.start - a.start || b.end - a.end);
  for (const change of changes)
    code = code.slice(0, change.start) + change.text + code.slice(change.end);
  return {
    code: `import { uiText as _uiText, uiFormat as _uiFormat, useUiLocale as _uiLocale } from "~/i18n/uiText";\n${code}`,
    strings: [...strings],
  };
}

export function uiLocalizationPlugin(): Plugin {
  return {
    name: "qagents:ui-localization",
    enforce: "pre",
    transform(code, id) {
      const file = id.split("?")[0]!.replaceAll("\\", "/");
      if (
        !file.includes("/apps/web/src/") ||
        !file.endsWith(".tsx") ||
        /\/i18n\/|\.test\.|\.browser\.|\/Icons\./.test(file)
      )
        return null;
      const result = transformUi(code, file);
      return result.code !== code ? { code: result.code, map: null } : null;
    },
  };
}
