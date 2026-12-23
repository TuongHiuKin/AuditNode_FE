import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import ts from "typescript";

/**
 * The interface is English only (decision recorded on issue #168). This check reads every
 * source file under `src` and reports visible text that still carries Vietnamese letters,
 * with the file and line, so a missed string shows up in the suite instead of on screen.
 *
 * Visible text means what the compiler sees as a value: string literals, template literal
 * parts and JSX text. Comments live outside the syntax tree, so they are not read.
 */
const srcRoot = path.resolve(process.cwd(), "src");

/**
 * Files whose text belongs to another task. `BoundaryFrameNode.tsx` is translated by FE-165,
 * so this check has to pass whichever of the two branches reaches `main` first.
 */
const translatedElsewhere = new Set(["BoundaryFrameNode.tsx"]);

const testFilePattern = /\.(test|spec)\.tsx?$/;

/** Vietnamese letters: the Latin-1 diacritics, the Latin Extended-A letters and U+1EA0..U+1EF9. */
const vietnamese = new RegExp(
  [
    "[\\u00C0-\\u00C3\\u00C8-\\u00CA\\u00CC-\\u00CD\\u00D2-\\u00D5\\u00D9-\\u00DA\\u00DD]",
    "[\\u00E0-\\u00E3\\u00E8-\\u00EA\\u00EC-\\u00ED\\u00F2-\\u00F5\\u00F9-\\u00FA\\u00FD]",
    "[\\u0102\\u0103\\u0110\\u0111\\u01A0\\u01A1\\u01AF\\u01B0]",
    "[\\u1EA0-\\u1EF9]",
  ].join("|"),
  "u",
);

type Finding = { file: string; line: number; text: string };

type VisibleText = { text: string; position: number };

/** Every string value the compiler sees in a file, in document order. */
function visibleText(source: ts.SourceFile): VisibleText[] {
  const found: VisibleText[] = [];

  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isJsxText(node)) {
      found.push({ text: node.text, position: node.getStart(source) });
    } else if (
      node.kind === ts.SyntaxKind.TemplateHead
      || node.kind === ts.SyntaxKind.TemplateMiddle
      || node.kind === ts.SyntaxKind.TemplateTail
    ) {
      found.push({ text: (node as ts.TemplateLiteralLikeNode).text, position: node.getStart(source) });
    }

    ts.forEachChild(node, visit);
  };

  visit(source);
  return found;
}

/** Vietnamese text in one file's visible strings, with file and line. */
function scanText(file: string, text: string): Finding[] {
  if (testFilePattern.test(path.basename(file))) return [];
  if (translatedElsewhere.has(path.basename(file))) return [];

  const kind = file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);

  return visibleText(source)
    .filter((entry) => vietnamese.test(entry.text))
    .map((entry) => ({
      file: file.split(path.sep).join("/"),
      line: source.getLineAndCharacterOfPosition(entry.position).line + 1,
      text: entry.text.trim().replace(/\s+/g, " ").slice(0, 80),
    }));
}

/** The project's own source files: no test files, no dependencies. */
function sourceFiles(directory: string): string[] {
  const files: string[] = [];

  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules") continue;
      files.push(...sourceFiles(full));
    } else if (/\.tsx?$/.test(entry.name) && !testFilePattern.test(entry.name)) {
      files.push(full);
    }
  }

  return files;
}

describe("interface language", () => {
  it("keeps Vietnamese letters out of the visible text under src", () => {
    const findings = sourceFiles(srcRoot).flatMap((file) =>
      scanText(path.relative(process.cwd(), file), readFileSync(file, "utf8")),
    );

    const report = findings.map((finding) => `${finding.file}:${finding.line} ${finding.text}`);

    expect(report, "visible text that is not English").toEqual([]);
  });

  it("reads string literals, template literals and JSX text, but not comments", () => {
    const fixture = [
      'const tooltip = "Bạn không có quyền thao tác";',
      "const toast = `Đã xoá ${name}`;",
      'const node = <span title="Tệp">Xoá tệp</span>;',
      "// Chú thích tiếng Việt",
      "/* Một chú thích khác */",
      'const allowed = "You do not have permission to do this.";',
    ].join("\n");

    const findings = scanText("fixture.tsx", fixture);

    expect(findings.map((finding) => `${finding.line} ${finding.text}`)).toEqual([
      "1 Bạn không có quyền thao tác",
      "2 Đã xoá",
      "3 Tệp",
      "3 Xoá tệp",
    ]);
  });

  it("skips tests, which may quote the old strings to keep the contract", () => {
    expect(scanText("src/app/example.test.tsx", 'expect(label).toBe("Xoá");')).toEqual([]);
    expect(scanText("src/app/example.spec.ts", 'const label = "Xoá";')).toEqual([]);
  });

  it("allows BoundaryFrameNode.tsx by name while FE-165 owns its translation", () => {
    expect(
      scanText("src/features/dependency-graph/components/BoundaryFrameNode.tsx", 'const label = "Xoá";'),
    ).toEqual([]);
  });
});
