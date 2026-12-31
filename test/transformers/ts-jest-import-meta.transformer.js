/**
 * Jest transformer: ts-jest, plus a CommonJS rewrite of `import.meta` in
 * dependencies.
 *
 * NestJS 12 ships ESM only. Jest runs in CommonJS mode here, so ts-jest
 * transpiles those packages to CommonJS (see `transformIgnorePatterns`). That
 * covers `import`/`export`, but TypeScript leaves `import.meta` untouched and
 * CommonJS cannot parse it: `@nestjs/common/utils/load-package.util.js` calls
 * `createRequire(import.meta.url)`, so every suite that loads `@nestjs/common`
 * fails with "Must use import to load ES Module". ts-jest's `astTransformers`
 * do not help: it transpiles `node_modules` JavaScript without them.
 *
 * Before handing a file under `node_modules` to ts-jest, each `import.meta`
 * node (found through the TypeScript AST, so comments and strings are left
 * alone) becomes an object built from the CommonJS module scope:
 * `{ url, filename, dirname }`. `createRequire(import.meta.url)` then still
 * resolves from the file that calls it. A top-level
 * `const require = createRequire(...)` (used by `@nestjs/swagger`) is dropped
 * instead: CommonJS already provides a `require` bound to that file, and
 * redeclaring it is a SyntaxError. Every other file goes to ts-jest
 * unchanged, with the same options.
 */
'use strict';

const ts = require('typescript');
const tsJest = require('ts-jest').default;

const IMPORT_META_CJS =
  "({ url: require('node:url').pathToFileURL(__filename).href," +
  ' filename: __filename, dirname: __dirname })';

// `const require = createRequire(...)` at the top level of an ES module.
function isRequireRedeclaration(node) {
  if (!ts.isVariableStatement(node)) {
    return false;
  }
  const [declaration, ...rest] = node.declarationList.declarations;
  return (
    rest.length === 0 &&
    ts.isIdentifier(declaration.name) &&
    declaration.name.text === 'require' &&
    declaration.initializer !== undefined &&
    ts.isCallExpression(declaration.initializer) &&
    /\bcreateRequire$/.test(declaration.initializer.expression.getText())
  );
}

function rewriteImportMeta(sourceText, sourcePath) {
  if (
    !sourcePath.includes('/node_modules/') ||
    !sourceText.includes('import.meta')
  ) {
    return sourceText;
  }
  const sourceFile = ts.createSourceFile(
    sourcePath,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  const spans = [];
  const visit = (node) => {
    if (node.parent === sourceFile && isRequireRedeclaration(node)) {
      spans.push([node.getStart(sourceFile), node.getEnd(), '']);
      return;
    }
    if (
      ts.isMetaProperty(node) &&
      node.keywordToken === ts.SyntaxKind.ImportKeyword &&
      node.name.text === 'meta'
    ) {
      spans.push([node.getStart(sourceFile), node.getEnd(), IMPORT_META_CJS]);
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  // Splice from the end so earlier offsets stay valid.
  let output = sourceText;
  for (const [start, end, replacement] of spans.reverse()) {
    output = output.slice(0, start) + replacement + output.slice(end);
  }
  return output;
}

module.exports = {
  createTransformer(options) {
    const inner = tsJest.createTransformer(options);
    return {
      canInstrument: inner.canInstrument,
      process(sourceText, sourcePath, transformOptions) {
        return inner.process(
          rewriteImportMeta(sourceText, sourcePath),
          sourcePath,
          transformOptions,
        );
      },
      processAsync(sourceText, sourcePath, transformOptions) {
        return inner.processAsync(
          rewriteImportMeta(sourceText, sourcePath),
          sourcePath,
          transformOptions,
        );
      },
      getCacheKey(sourceText, sourcePath, transformOptions) {
        return inner.getCacheKey(
          rewriteImportMeta(sourceText, sourcePath),
          sourcePath,
          transformOptions,
        );
      },
      getCacheKeyAsync(sourceText, sourcePath, transformOptions) {
        return inner.getCacheKeyAsync(
          rewriteImportMeta(sourceText, sourcePath),
          sourcePath,
          transformOptions,
        );
      },
    };
  },
};
