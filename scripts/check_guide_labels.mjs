#!/usr/bin/env node
// Guide label check: every **bold** UI label in the user guides must exist as
// rendered text in frontend/src, so a renamed button cannot leave a guide
// pointing at a control that is gone.
//
//   node scripts/check_guide_labels.mjs              (from the repo root, CI)
//   node scripts/check_guide_labels.mjs --docs-root DIR
//        reads TUTORIAL*.md and docs/guides/*.md under DIR instead of the
//        repo (the frontend corpus and the allowlist stay the repo's); used to
//        try the check on a scratch copy of the guides.
//   node scripts/check_guide_labels.mjs docs/guides/x.md [...]
//        checks only these guides (paths under the docs root).
// Stale allowlist entries are judged only for the guides a run reads; the
// full run on the repo also flags entries whose guide no longer exists.
//
// Guides: TUTORIAL.md, TUTORIAL.ko.md, docs/guides/*.md (EN and KO).
// Candidates: **...** spans outside fenced code and outside inline code spans
// that hold "**" (`**x**` written literally); backticks removed, HTML
// entities decoded, whitespace collapsed. A span is split on " / ", " → ",
// " ▸ ", " | " and ", " and every part is checked on its own.
// Skipped by rule (never a UI label): contains Hangul; "English" / "한국어";
// ends with "." or ":" (paragraph lead-ins, "Level: Basic.") unless it ends
// in a word + "..." (read as the UI's "…"); starts with
// "(Optional)" / "(선택)"; a URL; a number with or without unit; contains "=";
// a file name or path.
// Placeholders in a guide label match any text: "(N)", "(<digits>)", the word
// "N", "…" and "\"…\"".
// Corpus: the TypeScript AST of frontend/src/**/*.{ts,tsx} without __tests__
// and *.d.ts: string literals (except module specifiers, className / key /
// id / type / data-* and similar attribute values, and identifier-like keys
// such as "viewport-gear" or "delay_ns"), template literals (each ${} matches any text),
// JSX text (whitespace as React renders it), and for every JSX element its
// children flattened into one string per variant (text and string literals
// kept, both branches of `c ? a : b` / `c && a` expanded, any other
// expression matches any text). A wildcard at either end of a corpus string
// is dropped, and an inner one never matches " → ", " / ", " ▸ " or " | ":
// "Actions ▾{menu}" vouches for "Actions ▾", not for "Actions ▾ → anything".
// Comments and identifiers are never read.
// Match: case-insensitive (CSS upper-cases some headers), whole string.
// Allowlist: scripts/guide_label_allowlist.json, entries
//   { "file": "docs/guides/x.md", "label": "<part as printed>", "reason": "<class>", "note"?: "..." }
// scoped to one guide file. Classes: data, concept, glyph (not UI labels) and
// temporary-real-mismatch (a real label the guide gets wrong; needs a note;
// must end empty once the guides are fixed).
//
// Level warning (non-fatal): a guide whose lead begins "**Level: Basic.**"
// (KO "**수준: Basic.**") must not send a reader to a control that Basic
// hides without saying so. The names Basic hides are read from the `names:`
// arrays of frontend/src/advancedGroups.ts (regex over the file text, no TS
// execution). A bold label equal to such a name prints
//   file:line: warning: **label** is Advanced-only but the paragraph is not marked Advanced
// unless its paragraph (a block between blank lines) contains the word
// "Advanced". A section can set its own level: a "**Level: Advanced.**" lead
// after a heading applies until the next heading of the same or a higher
// rank. Warnings never change the exit code.
//
// Exit codes: 0 all labels found; 1 a label is missing or an allowlist entry
// is stale (matches nothing); 2 the check could not run (typescript not
// installed, unreadable or invalid allowlist).

import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FRONTEND_SRC = path.join(REPO, "frontend", "src");
const ALLOWLIST_PATH = path.join(REPO, "scripts", "guide_label_allowlist.json");
const ADVANCED_GROUPS_PATH = path.join(FRONTEND_SRC, "advancedGroups.ts");

// Reason classes an allowlist entry may use. "temporary-real-mismatch" holds
// labels that ARE meant as UI labels but do not match the UI today; it is a
// to-do list for the docs, and must be empty once the guides are fixed.
const REASONS = new Set(["data", "concept", "glyph", "temporary-real-mismatch"]);

const WILD = "\u0001"; // "any text" inside a corpus or label pattern
const SPLIT_RE = / \/ | → | ▸ | \| |, /;
// A corpus pattern with wildcards must keep a real word, so that e.g. "{a} ▾"
// cannot vouch for any label that ends in "▾".
const MIN_LITERAL_WORD_RE = /\p{L}{3}/u;
const EDGE_WILD_RE = /^[\s\u0001]+|[\s\u0001]+$/g;
// An inner corpus wildcard matches any text except a split separator, so a
// pattern never swallows a "Menu → Item" path whole.
const INNER_WILD_RE = "(?:(?! → | / | ▸ | \\| ).)*";
const CARET_RE = /^[▸▾]\s*|\s*[▸▾]$/g;

const ENTITIES = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", hellip: "…",
  rarr: "→", larr: "←", times: "×", middot: "·", deg: "°", ndash: "–", mdash: "—",
};

function fail(message) {
  console.error(`check_guide_labels: ${message}`);
  process.exit(2);
}

function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, name) => {
    if (name[0] === "#") {
      const code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[name.toLowerCase()] ?? m;
  });
}

const collapse = (s) => s.replace(/[\s ]+/g, " ").trim();
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// ---------------------------------------------------------------- corpus

function loadTypeScript() {
  const require = createRequire(new URL("../frontend/package.json", import.meta.url));
  try {
    return require("typescript");
  } catch {
    return fail("typescript is not installed; run `npm ci` in frontend/ first.");
  }
}

function listSourceFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "__tests__") listSourceFiles(p, out);
    } else if (/\.tsx?$/.test(entry.name) && !entry.name.endsWith(".d.ts")) {
      out.push(p);
    }
  }
  return out;
}

// JSX text as React renders it (Babel's rule): lines are trimmed where they
// meet a line break, blank lines vanish, the rest join with one space. So a
// newline next to an {expression} or an element adds no space.
function jsxTextAsRendered(raw) {
  const lines = raw.split(/\r\n|\n|\r/);
  let lastNonEmpty = 0;
  lines.forEach((line, i) => {
    if (/[^ \t]/.test(line)) lastNonEmpty = i;
  });
  let out = "";
  lines.forEach((line, i) => {
    let t = line.replace(/\t/g, " ");
    if (i !== 0) t = t.replace(/^ +/, "");
    if (i !== lines.length - 1) t = t.replace(/ +$/, "");
    if (t) out += i === lastNonEmpty ? t : `${t} `;
  });
  return out;
}

const MAX_JSX_VARIANTS = 64;

// The texts a JSX {expression} can render: a string literal itself, a
// template with each ${} a wildcard, both branches of `c ? a : b`, `c && a`
// as a or nothing; anything else is one wildcard.
function expressionTexts(ts, e) {
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return [e.text];
  if (ts.isTemplateExpression(e)) return [e.head.text + e.templateSpans.map((s) => WILD + s.literal.text).join("")];
  if (ts.isConditionalExpression(e)) return [...expressionTexts(ts, e.whenTrue), ...expressionTexts(ts, e.whenFalse)];
  if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
    return [...expressionTexts(ts, e.right), ""];
  }
  return [WILD];
}

// The texts one JSX element's children can render: text and string literals
// verbatim, nested elements flattened, conditionals expanded into each
// branch, any other expression a wildcard. Wildcards at either end are
// dropped later (see add()), so text next to an <input>, a <select> or a
// {menu} is never "this text + anything".
function flattenJsxChildren(ts, children) {
  let outs = [""];
  const append = (texts) => {
    const next = outs.flatMap((o) => texts.map((t) => o + t));
    outs = next.length <= MAX_JSX_VARIANTS ? next : outs.map((o) => o + WILD);
  };
  for (const child of children) {
    if (child.kind === ts.SyntaxKind.JsxText) {
      append([jsxTextAsRendered(child.getText())]);
    } else if (ts.isJsxExpression(child)) {
      if (child.expression) append(expressionTexts(ts, child.expression)); // else {/* comment */}
    } else if (ts.isJsxElement(child) || ts.isJsxFragment(child)) {
      append(flattenJsxChildren(ts, child.children));
    } else {
      append([WILD]); // self-closing element: renders something we cannot read
    }
  }
  return outs;
}

// JSX attributes whose value is never shown to the user as text.
const MACHINE_ATTR_RE = /^(?:className|key|id|htmlFor|type|role|name|form|list|data-.*|aria-(?:controls|labelledby|describedby))$/;
// "viewport-gear", "delay_ns": a CSS class, store key or id, not a label.
const IDENTIFIER_LIKE_RE = /^[a-z0-9]+(?:[_-][a-z0-9]+)+$/;

// A string literal that is a module specifier, a machine attribute value or
// an identifier-like key: it can never vouch for a bold label.
function isMachineString(ts, node) {
  if (IDENTIFIER_LIKE_RE.test(node.text)) return true;
  let parent = node.parent;
  if (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent) || ts.isExternalModuleReference(parent)) return true;
  if (ts.isLiteralTypeNode(parent) && ts.isImportTypeNode(parent.parent)) return true;
  if (ts.isCallExpression(parent) && parent.expression.kind === ts.SyntaxKind.ImportKeyword) return true;
  if (ts.isJsxExpression(parent)) parent = parent.parent;
  return ts.isJsxAttribute(parent) && MACHINE_ATTR_RE.test(parent.name.getText());
}

function buildCorpus() {
  const ts = loadTypeScript();
  const exact = new Map(); // lower-cased string -> as the UI writes it
  const patterns = new Map(); // normalised pattern text -> RegExp
  const add = (raw) => {
    // A wildcard at either end (a `${x}` that opens or closes a template, an
    // expression or element before or after JSX text) is dropped: it would
    // otherwise let "Actions ▾{menu}" vouch for "Actions ▾ → anything".
    const shown = collapse(decodeEntities(raw)).replace(EDGE_WILD_RE, "");
    const s = shown.toLowerCase();
    if (!s) return;
    // A disclosure caret is state, not label: "▸ RF disambiguate" is also
    // "RF disambiguate" (most section titles get their caret from an expression).
    const uncareted = shown.replace(CARET_RE, "");
    if (uncareted !== shown) add(uncareted);
    if (!s.includes(WILD)) {
      if (!exact.has(s)) exact.set(s, shown);
      return;
    }
    const literal = s.split(WILD).join(" ");
    if (!MIN_LITERAL_WORD_RE.test(literal) || patterns.has(s)) return;
    const body = s.split(/\u0001+/).map(escapeRe).join(INNER_WILD_RE);
    patterns.set(s, new RegExp(`^${body}$`, "su"));
  };

  for (const file of listSourceFiles(FRONTEND_SRC)) {
    const text = fs.readFileSync(file, "utf8");
    const kind = file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
    const visit = (node) => {
      if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
        if (!isMachineString(ts, node)) add(node.text);
      } else if (ts.isTemplateExpression(node)) {
        add(node.head.text + node.templateSpans.map((span) => WILD + span.literal.text).join(""));
      } else if (node.kind === ts.SyntaxKind.JsxText) {
        add(jsxTextAsRendered(node.getText()));
      } else if (ts.isJsxElement(node) || ts.isJsxFragment(node)) {
        for (const text of flattenJsxChildren(ts, node.children)) add(text);
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return { exact, patterns };
}

// ---------------------------------------------------------------- guides

function listGuides(docsRoot) {
  const files = ["TUTORIAL.md", "TUTORIAL.ko.md"].filter((f) => fs.existsSync(path.join(docsRoot, f)));
  const guidesDir = path.join(docsRoot, "docs", "guides");
  if (fs.existsSync(guidesDir)) {
    for (const name of fs.readdirSync(guidesDir).sort()) {
      if (name.endsWith(".md")) files.push(`docs/guides/${name}`);
    }
  }
  return files;
}

// The guide's lines with fenced code blanked (line numbers kept).
function linesOutsideFences(markdown) {
  let fence = null;
  return markdown.split(/\r?\n/).map((line) => {
    const opener = line.match(/^\s*(```+|~~~+)/);
    if (fence) {
      if (opener && opener[1][0] === fence[0] && opener[1].length >= fence.length) fence = null;
      return "";
    }
    if (opener) {
      fence = opener[1];
      return "";
    }
    return line;
  });
}

// Yields { line, text } for every bold span outside fenced code. A span may
// wrap onto the next line of its paragraph (never across a blank line); its
// line is the line it starts on.
function* boldSpans(markdown) {
  const lines = linesOutsideFences(markdown);
  // An inline code span that holds "**" (`**bold**` written literally, `2**3`)
  // is blanked, keeping newlines; "**`⤓ Import JSON`**" (code inside bold) stays.
  const text = lines
    .join("\n")
    .replace(/(`+)(?:(?!\n[ \t]*\n)[\s\S])*?[^`]\1(?!`)/g, (m) => (m.includes("**") ? m.replace(/[^\n]/g, " ") : m));
  const lineStarts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === "\n") lineStarts.push(i + 1);
  const lineOf = (index) => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid] <= index) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
  for (const m of text.matchAll(/\*\*(?=\S)((?:(?!\n[ \t]*\n)[\s\S])+?)(?<=\S)\*\*/g)) {
    yield { line: lineOf(m.index), text: m[1] };
  }
}

function normaliseLabel(raw) {
  return collapse(decodeEntities(raw.replace(/`/g, "").replace(/\\([\\`*_{}[\]()#+\-.!|<>])/g, "$1")));
}

const HANGUL_RE = /[ᄀ-ᇿ㄰-㆏가-힯]/;
const NUMBER_RE = /^[−\-+±~≈]?\d[\d.,]*(?:\s*[−\-–]\s*\d[\d.,]*)?\s*[\p{L}°%/²³·µ]*$/u;
const FILE_RE = /^\/|\.\w{2,4}$/;
const ASCII_ELLIPSIS_RE = /[\p{L}\p{N})]\.\.\.$/u;
// The guide's "..." is the UI's "…".
const asUiEllipsis = (s) => (ASCII_ELLIPSIS_RE.test(s) ? `${s.slice(0, -3)}…` : s);

function skipReason(label) {
  if (HANGUL_RE.test(label)) return "hangul";
  if (label === "English" || label === "한국어") return "language line";
  // "Import JSON..." (a word, then an ASCII ellipsis) is a label, not a lead-in.
  if (/[.:]$/.test(label) && !ASCII_ELLIPSIS_RE.test(label)) return "lead-in";
  if (/^\((Optional|선택)\)/.test(label)) return "optional lead-in";
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(label)) return "url";
  if (NUMBER_RE.test(label)) return "number";
  if (label.includes("=")) return "formula";
  if (FILE_RE.test(label)) return "file";
  return null;
}

// A guide-side part with its placeholders turned into wildcards, or null.
function labelPattern(part) {
  const marked = part
    .replace(/"…"/g, WILD)
    .replace(/…/g, WILD)
    .replace(/\((?:N|\d+)\)/g, `(${WILD})`)
    .replace(/(?<![\p{L}\p{N}])N(?![\p{L}\p{N}])/gu, WILD);
  if (!marked.includes(WILD)) return null;
  const body = marked
    .toLowerCase()
    .split(/\u0001+/)
    .map(escapeRe)
    .join(".*");
  return new RegExp(`^${body}$`, "su");
}

function makeMatcher(corpus) {
  const cache = new Map();
  const allStrings = [...corpus.exact.keys(), ...corpus.patterns.keys()];
  return (rawPart) => {
    const part = asUiEllipsis(rawPart);
    const key = part.toLowerCase();
    if (cache.has(key)) return cache.get(key);
    let found = corpus.exact.has(key);
    if (!found) {
      for (const re of corpus.patterns.values()) {
        if (re.test(key)) {
          found = true;
          break;
        }
      }
    }
    if (!found) {
      const re = labelPattern(part);
      if (re) {
        const stripped = key.replace(/\u0001/g, "");
        found = stripped === "" || allStrings.some((s) => re.test(s));
      }
    }
    cache.set(key, found);
    return found;
  };
}

function editDistance(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      rowMin = Math.min(rowMin, cur[j]);
    }
    if (rowMin > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}

// The UI string nearest to a missing label (edit distance at most a third of
// its length, at least 2), as the UI writes it; null when nothing is close.
function closestUiString(corpus, part) {
  const key = part.toLowerCase();
  const max = Math.max(2, Math.floor(key.length / 3));
  let best = null;
  let bestD = max + 1;
  for (const [s, shown] of corpus.exact) {
    const d = editDistance(key, s, Math.min(max, bestD - 1));
    if (d < bestD) {
      bestD = d;
      best = shown;
    }
  }
  return best;
}

// ---------------------------------------------------------------- level warning

// The names Basic hides: every string of every `names: [ ... ]` array in
// advancedGroups.ts, with `...CONST` spreads resolved to `const CONST = [ ... ]`
// of the same file. Lower-cased. Null when the file is missing (the warning is
// then skipped with a note).
function loadAdvancedNames() {
  let text;
  try {
    text = fs.readFileSync(ADVANCED_GROUPS_PATH, "utf8");
  } catch {
    return null;
  }
  text = text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, "");
  const strings = (body) => [...body.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => JSON.parse(`"${m[1]}"`));
  const consts = new Map();
  for (const m of text.matchAll(/const\s+([A-Z_][A-Z0-9_]*)\s*=\s*\[([\s\S]*?)\]/g)) consts.set(m[1], m[2]);
  const names = new Set();
  for (const m of text.matchAll(/names:\s*\[([\s\S]*?)\]/g)) {
    for (const s of strings(m[1])) names.add(s.toLowerCase());
    for (const spread of m[1].matchAll(/\.\.\.([A-Z_][A-Z0-9_]*)/g)) {
      for (const s of strings(consts.get(spread[1]) ?? "")) names.add(s.toLowerCase());
    }
  }
  return names;
}

const LEVEL_LEAD_RE = /^\s*(?:[-*]\s+|>\s*)?\*\*(?:Level|수준): (Basic|Advanced)\.\*\*/;

// Per line (1-based index): { level: "basic" | "advanced" | null, marked }
// where `marked` says the line's paragraph contains the word "Advanced".
function levelMap(markdown) {
  const lines = linesOutsideFences(markdown);
  const out = new Array(lines.length + 1);
  let guideLevel = null;
  let headingDepth = 0; // depth of the last heading (0 = before any "##")
  const sections = []; // { depth, level } set by a "**Level: …**" lead after a heading
  let i = 0;
  while (i < lines.length) {
    const heading = lines[i].match(/^(#{1,6})\s/);
    if (heading) {
      const depth = heading[1].length;
      if (depth >= 2) {
        while (sections.length && sections[sections.length - 1].depth >= depth) sections.pop();
        headingDepth = depth;
      }
      out[i + 1] = { level: sections.at(-1)?.level ?? guideLevel, marked: false };
      i++;
      continue;
    }
    if (lines[i].trim() === "") {
      out[i + 1] = { level: sections.at(-1)?.level ?? guideLevel, marked: false };
      i++;
      continue;
    }
    let end = i;
    while (end < lines.length && lines[end].trim() !== "" && !/^#{1,6}\s/.test(lines[end])) end++;
    const block = lines.slice(i, end);
    const lead = block[0].match(LEVEL_LEAD_RE);
    if (lead) {
      const level = lead[1].toLowerCase();
      if (headingDepth < 2 && guideLevel === null) guideLevel = level;
      else if (headingDepth >= 2) sections.push({ depth: headingDepth, level });
    }
    const marked = /\bAdvanced\b/.test(block.join(" "));
    const level = sections.at(-1)?.level ?? guideLevel;
    for (let k = i; k < end; k++) out[k + 1] = { level, marked };
    i = end;
  }
  return out;
}

// ---------------------------------------------------------------- allowlist

function loadAllowlist() {
  let entries;
  try {
    entries = JSON.parse(fs.readFileSync(ALLOWLIST_PATH, "utf8")).entries;
  } catch (err) {
    return fail(`cannot read ${path.relative(REPO, ALLOWLIST_PATH)}: ${err.message}`);
  }
  if (!Array.isArray(entries)) fail('the allowlist must be an object with an "entries" array.');
  const byKey = new Map();
  for (const [i, e] of entries.entries()) {
    const where = `allowlist entry ${i + 1}`;
    if (!e || typeof e.file !== "string" || typeof e.label !== "string" || typeof e.reason !== "string") {
      fail(`${where}: needs string fields "file", "label" and "reason".`);
    }
    if (!REASONS.has(e.reason)) fail(`${where} (${e.label}): reason must be one of ${[...REASONS].join(", ")}.`);
    const extra = Object.keys(e).filter((k) => !["file", "label", "reason", "note"].includes(k));
    if (extra.length) fail(`${where} (${e.label}): unknown field ${extra.join(", ")}.`);
    if (e.reason === "temporary-real-mismatch" && typeof e.note !== "string") {
      fail(`${where} (${e.label}): a temporary-real-mismatch entry needs a "note" with the label the UI shows.`);
    }
    const key = `${e.file}\u0000${e.label}`;
    if (byKey.has(key)) fail(`${where}: duplicate of "${e.label}" in ${e.file}.`);
    byKey.set(key, { ...e, used: 0 });
  }
  return byKey;
}

// ---------------------------------------------------------------- main

const USAGE = "usage: check_guide_labels.mjs [--docs-root DIR] [GUIDE.md ...]";

function parseArgs(argv) {
  let docsRoot = REPO;
  const paths = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--docs-root" && argv[i + 1]) docsRoot = path.resolve(argv[++i]);
    else if (argv[i].endsWith(".md") && !argv[i].startsWith("-")) paths.push(argv[i]);
    else fail(`unknown argument ${argv[i]} (${USAGE})`);
  }
  // Guide paths are resolved against the current directory and keyed by their
  // path under the docs root, as the allowlist names them.
  const guides = paths.map((p) => {
    const abs = path.resolve(p);
    const rel = path.relative(docsRoot, abs);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) fail(`${p} is not under the docs root ${docsRoot}.`);
    if (!fs.existsSync(abs)) fail(`${p} does not exist.`);
    return rel.split(path.sep).join("/");
  });
  return { docsRoot, guides };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const { docsRoot } = args;
  const corpus = buildCorpus();
  const isFound = makeMatcher(corpus);
  const allowlist = loadAllowlist();
  const guides = args.guides.length ? args.guides : listGuides(docsRoot);
  if (guides.length === 0) fail(`no guides found under ${docsRoot}.`);

  const advancedNames = loadAdvancedNames();
  const stats = { spans: 0, skipped: 0, parts: 0, found: 0, allowlisted: 0 };
  const misses = [];
  const warnings = [];
  for (const file of guides) {
    const markdown = fs.readFileSync(path.join(docsRoot, file), "utf8");
    const levels = advancedNames ? levelMap(markdown) : null;
    for (const span of boldSpans(markdown)) {
      stats.spans++;
      const label = normaliseLabel(span.text);
      if (!label || skipReason(label)) {
        stats.skipped++;
        continue;
      }
      const where = levels?.[span.line];
      if (where && where.level === "basic" && !where.marked) {
        const candidates = new Set([label, ...label.split(SPLIT_RE).map((p) => p.trim())]);
        for (const c of candidates) {
          if (c && advancedNames.has(c.toLowerCase())) warnings.push({ file, line: span.line, part: c });
        }
      }
      // A label that the UI renders whole (e.g. "Width (m, E–W)") is not split.
      // Safe because corpus patterns have no wildcard at either end and no
      // inner wildcard crosses a separator: only real text vouches for a path.
      const parts = isFound(label) ? [label] : label.split(SPLIT_RE).map((p) => p.trim()).filter(Boolean);
      for (const part of parts) {
        stats.parts++;
        if (isFound(part)) {
          stats.found++;
          continue;
        }
        const entry = allowlist.get(`${file}\u0000${part}`);
        if (entry) {
          entry.used++;
          stats.allowlisted++;
          continue;
        }
        misses.push({ file, line: span.line, part, label });
      }
    }
  }

  // Only entries of guides this run read are judged stale; a run on a subset
  // (guide paths, or a --docs-root copy) says nothing about other guides. The
  // full run on the repo also flags entries whose guide no longer exists.
  const scanned = new Set(guides);
  const fullRepoRun = docsRoot === REPO && args.guides.length === 0;
  const stale = [...allowlist.values()].filter((e) => e.used === 0 && (fullRepoRun || scanned.has(e.file)));
  for (const m of misses) {
    const whole = m.part === m.label ? "" : ` (in **${m.label}**)`;
    const near = closestUiString(corpus, asUiEllipsis(m.part));
    const hint = near ? `; closest: ${JSON.stringify(near)}` : "";
    console.log(`${m.file}:${m.line}: **${m.part}**${whole} not found in frontend/src${hint}`);
  }
  for (const e of stale) {
    const why = scanned.has(e.file) ? "no unmatched bold label uses it" : "that guide does not exist";
    console.log(`scripts/guide_label_allowlist.json: stale entry "${e.label}" for ${e.file} (${e.reason}): ${why}; remove it.`);
  }
  for (const w of warnings) {
    console.log(`${w.file}:${w.line}: warning: **${w.part}** is Advanced-only but the paragraph is not marked Advanced`);
  }
  console.log(
    `check_guide_labels: ${guides.length} guides, ${stats.spans} bold spans (${stats.skipped} skipped by rule), ` +
      `${stats.parts} labels: ${stats.found} found in frontend/src, ${stats.allowlisted} allowlisted, ` +
      `${misses.length} missing; ${stale.length} stale allowlist entries.`,
  );
  if (advancedNames === null) {
    console.log(`check_guide_labels: note: ${path.relative(REPO, ADVANCED_GROUPS_PATH)} not found; level warnings skipped.`);
  } else {
    console.log(
      `check_guide_labels: ${warnings.length} level warning(s) (non-fatal): a Level: Basic. guide bolds a control ` +
        "Basic hides; say \"switch to Advanced\" in that paragraph or mark the section **Level: Advanced.**",
    );
  }
  // Non-fatal reminder: this class is a to-do list for the guides.
  const pending = [...allowlist.values()].filter((e) => e.reason === "temporary-real-mismatch" && (fullRepoRun || scanned.has(e.file)));
  if (pending.length) {
    console.log(
      `check_guide_labels: note: ${pending.length} temporary-real-mismatch allowlist entries are guide labels that ` +
        "do not match the UI yet; fix those guides and delete the entries (the class must end empty).",
    );
  }
  if (misses.length === 0 && stale.length === 0) return;
  console.log(
    [
      "",
      "A bold term in a guide is read as a UI label and must match text the UI renders",
      "(case-insensitive, whole string; parts split on ' / ', ' → ', ' ▸ ', ' | ', ', ').",
      "  - If the UI label changed or the guide has a typo: write the label exactly as the UI shows it.",
      "  - If the bold term is not a UI label: un-bold it, or add it to scripts/guide_label_allowlist.json",
      '    as { "file": "<guide>", "label": "<label as printed above>", "reason": "data" | "concept" | "glyph" }.',
      "  - A real UI label that a guide gets wrong and cannot be fixed in this change: reason",
      '    "temporary-real-mismatch" with a "note" naming what the UI shows; fix the guide later.',
      "  - Remove stale allowlist entries.",
    ].join("\n"),
  );
  process.exitCode = 1;
}

main();
