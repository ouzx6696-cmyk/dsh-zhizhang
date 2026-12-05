import path from "node:path";
import ts from "typescript";

const CJK_RE = /[\u4e00-\u9fff]/;
const RULE_CONST_RE = /^(?:PASS_SCORE|passScore|TITLE_MAX|titleMax)$/;
const STATUS_CONST_RE = /^(?:ARTICLE_STATUSES|FIXED_DELIVERY_ENDING)$/;

function unwrapParens(expr) {
  let current = expr;
  while (ts.isParenthesizedExpression(current)) current = current.expression;
  return current;
}

function isErrorConstructor(expr) {
  const target = unwrapParens(expr);
  if (ts.isIdentifier(target)) return target.text === "Error";
  if (ts.isPropertyAccessExpression(target) && target.name.text === "Error") {
    const base = unwrapParens(target.expression);
    return ts.isIdentifier(base) && (base.text === "globalThis" || base.text === "window");
  }
  return false;
}

function isStringishLiteral(node) {
  return (
    ts.isStringLiteral(node) ||
    ts.isNoSubstitutionTemplateLiteral(node) ||
    ts.isTemplateHead(node) ||
    ts.isTemplateMiddle(node) ||
    ts.isTemplateTail(node)
  );
}

/**
 * 对单个 .ts / .tsx 文件执行单遍 TypeScript AST 静态分析。
 * 严格按文件后缀选择 ScriptKind.TSX / ScriptKind.TS，避免正则盲区与注释误报。
 */
export function analyzeSourceAst(filePath, src) {
  const isTsx = filePath.endsWith(".tsx");
  const kind = isTsx ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(filePath, src, ts.ScriptTarget.Latest, true, kind);

  const specifiers = [];
  const runtimeSpecifiers = [];
  const reexports = [];
  const duplicateRuleConstants = [];
  const duplicateStatusConstants = [];
  let anyCount = 0;
  let nonNullCount = 0;
  let defAssignCount = 0;
  let asCount = 0;
  let rawErrorCount = 0;
  let jsxChineseCount = 0;
  let hasWriterBridge = false;

  function isTypeOnlyImportClause(clause) {
    if (!clause) return false;
    if (clause.isTypeOnly) return true;
    if (clause.name) return false;
    const nb = clause.namedBindings;
    if (nb && ts.isNamedImports(nb) && nb.elements.length > 0) {
      return nb.elements.every((el) => el.isTypeOnly);
    }
    return false;
  }

  function isTypeOnlyExportDecl(node) {
    if (node.isTypeOnly) return true;
    const ec = node.exportClause;
    if (ec && ts.isNamedExports(ec) && ec.elements.length > 0) {
      return ec.elements.every((el) => el.isTypeOnly);
    }
    return false;
  }

  function visit(node) {
    // 1. 模块说明符（import / export / 动态 import() / import("...") 类型）
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      const spec = node.moduleSpecifier.text;
      specifiers.push(spec);
      const isTypeOnly = ts.isImportDeclaration(node)
        ? isTypeOnlyImportClause(node.importClause)
        : isTypeOnlyExportDecl(node);
      if (!isTypeOnly) runtimeSpecifiers.push(spec);
      if (ts.isExportDeclaration(node) && !node.exportClause && !isTypeOnly) {
        reexports.push(spec);
      }
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length >= 1 &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      specifiers.push(node.arguments[0].text);
      runtimeSpecifiers.push(node.arguments[0].text);
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      ts.isStringLiteralLike(node.moduleReference.expression)
    ) {
      specifiers.push(node.moduleReference.expression.text);
      if (!node.isTypeOnly) runtimeSpecifiers.push(node.moduleReference.expression.text);
    } else if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteralLike(node.argument.literal)
    ) {
      specifiers.push(node.argument.literal.text);
    }

    // 2. [G-type] AST 类型安全检查
    if (node.kind === ts.SyntaxKind.AnyKeyword) {
      anyCount += 1;
    } else if (ts.isNonNullExpression(node)) {
      nonNullCount += 1;
    } else if (
      (ts.isPropertyDeclaration(node) || ts.isVariableDeclaration(node)) &&
      node.exclamationToken
    ) {
      defAssignCount += 1;
    } else if (ts.isAsExpression(node)) {
      const isConst =
        ts.isTypeReferenceNode(node.type) &&
        ts.isIdentifier(node.type.typeName) &&
        node.type.typeName.text === "const";
      if (!isConst) asCount += 1;
    } else if (ts.isTypeAssertionExpression(node)) {
      asCount += 1;
    }

    // 3. [G-error] throw new Error(...) / throw Error(...)
    if (ts.isThrowStatement(node) && node.expression) {
      const expr = unwrapParens(node.expression);
      if (
        (ts.isNewExpression(expr) || ts.isCallExpression(expr)) &&
        isErrorConstructor(expr.expression)
      ) {
        rawErrorCount += 1;
      }
    }

    // 4. [G-runtime] writer_bridge.py 残留字面量检查
    if (isStringishLiteral(node) && node.text.includes("writer_bridge.py")) {
      hasWriterBridge = true;
    }

    // 5. [G-copy] 业务常量重复声明检查
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      const varName = node.name.text;
      if (
        RULE_CONST_RE.test(varName) &&
        node.initializer &&
        ts.isNumericLiteral(node.initializer) &&
        (node.initializer.text === "84" || node.initializer.text === "34")
      ) {
        duplicateRuleConstants.push(varName);
      }
      if (STATUS_CONST_RE.test(varName)) {
        duplicateStatusConstants.push(varName);
      }
    }

    // 6. [G-copy] TSX 内全面禁止硬编码中文（含 JsxText、JsxAttribute、JsxExpression 与组件内字符串字面量）
    if (isTsx) {
      if (ts.isJsxText(node)) {
        if (CJK_RE.test(node.text)) jsxChineseCount += 1;
        return;
      }
      if (isStringishLiteral(node) && CJK_RE.test(node.text)) {
        jsxChineseCount += 1;
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(sf);

  return {
    specifiers,
    runtimeSpecifiers,
    reexports,
    duplicateRuleConstants,
    duplicateStatusConstants,
    anyCount,
    nonNullCount,
    defAssignCount,
    asCount,
    rawErrorCount,
    jsxChineseCount,
    hasWriterBridge,
  };
}

function matchesExportSubpath(subpath, exportsSet) {
  if (exportsSet.has(subpath)) return true;
  for (const pattern of exportsSet) {
    if (!pattern.includes("*")) continue;
    const [prefix, suffix] = pattern.split("*");
    if (subpath.startsWith(prefix) && subpath.endsWith(suffix)) return true;
  }
  return false;
}

/**
 * 校验单条模块导入说明符是否违反架构分层、Facade 导出或运行时边界。
 * 返回错误消息数组（空数组表示合规）。
 */
export function checkModuleSpecifier(rel, spec, pkgExportsMap) {
  const errs = [];
  const normRel = rel.split(path.sep).join("/");

  // [G-core] packages/core/src 只允许 node: 与内部相对导入
  if (normRel.startsWith("packages/core/src/")) {
    if (!spec.startsWith("node:") && !spec.startsWith(".")) {
      errs.push(`[G-core] Forbidden non-node import '${spec}' in ${normRel}`);
    } else if (spec.startsWith(".")) {
      const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(normRel), spec));
      if (!resolved.startsWith("packages/core/src/")) {
        errs.push(`[G-core] Relative import escapes packages/core/src ('${spec}') in ${normRel}`);
      }
    }
  }

  // [G-facade] 禁止深层 src 导入、未声明子路径导入与跨包相对路径逃逸
  if (/(?:^|\/)packages\/[^/]+\/src(?:\/|$)/.test(spec)) {
    errs.push(`[G-facade] Deep src import '${spec}' in ${normRel}`);
  }
  if (spec.startsWith("@zhizhang/")) {
    const parts = spec.split("/");
    const pkgName = parts.slice(0, 2).join("/");
    const subpath = parts.length > 2 ? `./${parts.slice(2).join("/")}` : ".";
    if (subpath === "./src" || subpath.startsWith("./src/")) {
      errs.push(`[G-facade] Deep src import '${spec}' in ${normRel}`);
    } else if (pkgExportsMap?.has(pkgName)) {
      const exportsSet = pkgExportsMap.get(pkgName);
      if (!matchesExportSubpath(subpath, exportsSet)) {
        errs.push(`[G-facade] Unexported subpath '${spec}' in ${normRel}`);
      }
    }
  } else if (spec.startsWith(".")) {
    const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(normRel), spec));
    if (normRel.startsWith("packages/")) {
      const ownPkg = normRel.split("/")[1];
      if (resolved.startsWith("packages/") && resolved.split("/")[1] !== ownPkg) {
        errs.push(`[G-facade] Cross-package relative import '${spec}' in ${normRel}`);
      }
    } else if (normRel.startsWith("apps/desktop/src/") && resolved.startsWith("packages/")) {
      errs.push(`[G-facade] Relative import into packages/ ('${spec}') in ${normRel}`);
    }
  }

  // [G-layer] 包分层隔离
  if (
    normRel.startsWith("packages/fanqie/") &&
    (spec === "@zhizhang/toutiao" || spec.startsWith("@zhizhang/toutiao/"))
  ) {
    errs.push(`[G-layer] fanqie imports toutiao ('${spec}') in ${normRel}`);
  }
  if (
    normRel.startsWith("packages/toutiao/") &&
    (spec === "@zhizhang/fanqie" || spec.startsWith("@zhizhang/fanqie/"))
  ) {
    errs.push(`[G-layer] toutiao imports fanqie ('${spec}') in ${normRel}`);
  }
  if (
    normRel.startsWith("packages/ui/") &&
    /^@zhizhang\/(?:fanqie|toutiao|workbench|desktop)(?:\/|$)/.test(spec)
  ) {
    errs.push(`[G-layer] ui must not depend on mode or app packages ('${spec}') in ${normRel}`);
  }

  // [G-app] session/renderer 禁止导入 main/
  if (
    normRel.startsWith("apps/desktop/src/session/") ||
    normRel.startsWith("apps/desktop/src/renderer/")
  ) {
    if (spec.startsWith(".")) {
      const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(normRel), spec));
      if (resolved === "apps/desktop/src/main" || resolved.startsWith("apps/desktop/src/main/")) {
        errs.push(`[G-app] session/renderer imports main/ ('${spec}') in ${normRel}`);
      }
    } else if (/(?:^|\/)main(?:\/|$)/.test(spec) && spec.startsWith("@zhizhang/desktop")) {
      errs.push(`[G-app] session/renderer imports main/ ('${spec}') in ${normRel}`);
    }
  }

  // [G-pi] @earendil-works/pi-* 隔离在 session/pi-{adapter,messages}.ts
  if (
    spec.startsWith("@earendil-works/pi-") &&
    normRel !== "apps/desktop/src/session/pi-adapter.ts" &&
    normRel !== "apps/desktop/src/session/pi-messages.ts"
  ) {
    errs.push(
      `[G-pi] @earendil-works/pi-* only allowed in session/pi-{adapter,messages}.ts (found in ${normRel})`,
    );
  }

  // [G-runtime] 运行时零 Python 依赖
  if (spec === "@zhizhang/core/python" || spec.startsWith("@zhizhang/core/python/")) {
    errs.push(`[G-runtime] Runtime Python dependency ('${spec}') found in ${normRel}`);
  }

  return errs;
}
