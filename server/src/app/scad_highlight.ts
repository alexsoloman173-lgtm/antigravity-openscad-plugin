export type ScadTokenKind =
  | "comment"
  | "section"
  | "directive"
  | "string"
  | "special"
  | "keyword"
  | "builtin"
  | "lib"
  | "number"
  | "fn"
  | "op"
  | "ident"
  | "ws";

export interface ScadToken {
  kind: ScadTokenKind;
  text: string;
}

const KEYWORDS = new Set([
  "module",
  "function",
  "if",
  "else",
  "for",
  "intersection_for",
  "let",
  "each",
  "include",
  "use",
  "assert",
  "echo",
  "true",
  "false",
  "undef",
  "PI",
]);

const BUILTINS = new Set([
  "cube",
  "sphere",
  "cylinder",
  "polyhedron",
  "square",
  "circle",
  "polygon",
  "text",
  "import",
  "surface",
  "linear_extrude",
  "rotate_extrude",
  "projection",
  "union",
  "difference",
  "intersection",
  "hull",
  "minkowski",
  "translate",
  "rotate",
  "scale",
  "mirror",
  "multmatrix",
  "color",
  "offset",
  "resize",
  "render",
  "children",
  "child",
  "sin",
  "cos",
  "tan",
  "asin",
  "acos",
  "atan",
  "atan2",
  "abs",
  "ceil",
  "floor",
  "round",
  "min",
  "max",
  "pow",
  "sqrt",
  "exp",
  "ln",
  "log",
  "len",
  "concat",
  "str",
  "chr",
  "ord",
  "lookup",
  "search",
  "norm",
  "cross",
  "rands",
  "sign",
  "is_undef",
  "is_bool",
  "is_num",
  "is_string",
  "is_list",
  "is_function",
  "version",
  "version_num",
  "parent_module",
]);

const LIB_SYMBOLS = new Set([
  // BOSL2 primitives, transforms, anchors
  "cuboid",
  "cyl",
  "xcyl",
  "ycyl",
  "zcyl",
  "prismoid",
  "rect_tube",
  "tube",
  "wedge",
  "teardrop",
  "text3d",
  "rect",
  "up",
  "down",
  "left",
  "right",
  "fwd",
  "back",
  "move",
  "rot",
  "xrot",
  "yrot",
  "zrot",
  "xflip",
  "yflip",
  "zflip",
  "xcopies",
  "ycopies",
  "zcopies",
  "grid_copies",
  "zrot_copies",
  "arc_copies",
  "attach",
  "attachable",
  "position",
  "diff",
  "tag",
  "vnf_polyhedron",
  "vnf_vertex_array",
  "offset_sweep",
  "TOP",
  "BOT",
  "BOTTOM",
  "UP",
  "DOWN",
  "LEFT",
  "RIGHT",
  "FRONT",
  "FWD",
  "BACK",
  "CENTER",
  "CTR",
  "EDGES_ALL",
  // fast_prims helpers
  "fast_rbox",
  "fast_tiered_rbox",
  "fast_rfrustum",
  "chamfered_rounded_box",
  "rounded_ring",
]);

function isIdentStart(ch: string): boolean {
  return (ch >= "A" && ch <= "Z") || (ch >= "a" && ch <= "z") || ch === "_";
}

function isIdentChar(ch: string): boolean {
  return isIdentStart(ch) || (ch >= "0" && ch <= "9");
}

function isDigit(ch: string): boolean {
  return ch >= "0" && ch <= "9";
}

export function tokenizeScad(code: string): ScadToken[] {
  const tokens: ScadToken[] = [];
  const len = code.length;
  let i = 0;

  while (i < len) {
    const ch = code[i];
    const next = i + 1 < len ? code[i + 1] : "";

    // Whitespace
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
      const start = i;
      while (i < len && (code[i] === " " || code[i] === "\t" || code[i] === "\r" || code[i] === "\n")) {
        i++;
      }
      tokens.push({ kind: "ws", text: code.slice(start, i) });
      continue;
    }

    // Single-line comment
    if (ch === "/" && next === "/") {
      const start = i;
      i += 2;
      while (i < len && code[i] !== "\n") i++;
      tokens.push({ kind: "comment", text: code.slice(start, i) });
      continue;
    }

    // Multi-line block comment (also detect Customizer /* [Group] */ headers)
    if (ch === "/" && next === "*") {
      const start = i;
      i += 2;
      while (i < len && !(code[i] === "*" && code[i + 1] === "/")) i++;
      if (i < len) i += 2;
      const text = code.slice(start, i);
      const kind: ScadTokenKind = /^\/\*\s*\[[^\]]+\]\s*\*\/$/.test(text.trim())
        ? "section"
        : "comment";
      tokens.push({ kind, text });
      continue;
    }

    // String literal
    if (ch === '"') {
      const start = i;
      i++;
      while (i < len) {
        if (code[i] === "\\" && i + 1 < len) {
          i += 2;
          continue;
        }
        if (code[i] === '"') {
          i++;
          break;
        }
        i++;
      }
      tokens.push({ kind: "string", text: code.slice(start, i) });
      continue;
    }

    // Include/use angle-bracket path after include/use keyword
    if (ch === "<") {
      const prevNonWs = [...tokens].reverse().find((t) => t.kind !== "ws");
      if (prevNonWs?.kind === "directive") {
        const end = code.indexOf(">", i + 1);
        const lineEnd = code.indexOf("\n", i + 1);
        if (end !== -1 && (lineEnd === -1 || end < lineEnd)) {
          tokens.push({ kind: "string", text: code.slice(i, end + 1) });
          i = end + 1;
          continue;
        }
      }
    }

    // Special $-variable ($fn, $fa, $fs, $t, etc.)
    if (ch === "$" && i + 1 < len && isIdentStart(next)) {
      const start = i;
      i += 2;
      while (i < len && isIdentChar(code[i])) i++;
      tokens.push({ kind: "special", text: code.slice(start, i) });
      continue;
    }

    // Number literal
    if (isDigit(ch) || (ch === "." && isDigit(next))) {
      const start = i;
      while (i < len && isDigit(code[i])) i++;
      if (i < len && code[i] === ".") {
        i++;
        while (i < len && isDigit(code[i])) i++;
      }
      if (i < len && (code[i] === "e" || code[i] === "E")) {
        const expPos = i;
        i++;
        if (i < len && (code[i] === "+" || code[i] === "-")) i++;
        if (i < len && isDigit(code[i])) {
          while (i < len && isDigit(code[i])) i++;
        } else {
          i = expPos;
        }
      }
      tokens.push({ kind: "number", text: code.slice(start, i) });
      continue;
    }

    // Identifiers, keywords, builtins, library helpers
    if (isIdentStart(ch)) {
      const start = i;
      i++;
      while (i < len && isIdentChar(code[i])) i++;
      const word = code.slice(start, i);

      let j = i;
      while (j < len && (code[j] === " " || code[j] === "\t")) j++;
      const isCall = j < len && code[j] === "(";

      let kind: ScadTokenKind = "ident";
      if (word === "include" || word === "use") {
        kind = "directive";
      } else if (KEYWORDS.has(word)) {
        kind = "keyword";
      } else if (BUILTINS.has(word)) {
        kind = "builtin";
      } else if (LIB_SYMBOLS.has(word)) {
        kind = "lib";
      } else if (isCall) {
        kind = "fn";
      }
      tokens.push({ kind, text: word });
      continue;
    }

    // Operators / punctuation
    tokens.push({ kind: "op", text: ch });
    i++;
  }

  return tokens;
}

export function tokenizeScadLines(code: string): {
  lines: ScadToken[][];
  rawLines: string[];
} {
  const normalized = code.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const rawLines = normalized.split("\n");
  const tokens = tokenizeScad(normalized);

  const lines: ScadToken[][] = [[]];
  for (const tok of tokens) {
    if (!tok.text.includes("\n")) {
      lines[lines.length - 1].push(tok);
      continue;
    }
    const parts = tok.text.split("\n");
    for (let p = 0; p < parts.length; p++) {
      if (p > 0) lines.push([]);
      if (parts[p].length > 0) {
        lines[lines.length - 1].push({ kind: tok.kind, text: parts[p] });
      }
    }
  }

  while (lines.length < rawLines.length) lines.push([]);
  return { lines, rawLines };
}

function findMatches(haystackLower: string, needleLower: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  if (!needleLower) return ranges;
  let pos = 0;
  while (pos <= haystackLower.length - needleLower.length) {
    const idx = haystackLower.indexOf(needleLower, pos);
    if (idx === -1) break;
    ranges.push([idx, idx + needleLower.length]);
    pos = idx + needleLower.length;
  }
  return ranges;
}

export interface CodeDiffResult {
  changedLines: Set<number>;
  addedCount: number;
  removedCount: number;
  firstChangedLine: number;
}

export function computeChangedLineNumbers(prevCode: string, nextCode: string): CodeDiffResult {
  const changedLines = new Set<number>();
  if (!prevCode || !nextCode) {
    return { changedLines, addedCount: 0, removedCount: 0, firstChangedLine: 0 };
  }
  const prevLines = prevCode.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  const nextLines = nextCode.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");

  let prefix = 0;
  const minLen = Math.min(prevLines.length, nextLines.length);
  while (prefix < minLen && prevLines[prefix] === nextLines[prefix]) {
    prefix++;
  }

  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    prevLines[prevLines.length - 1 - suffix] === nextLines[nextLines.length - 1 - suffix]
  ) {
    suffix++;
  }

  const prevMid = prevLines.slice(prefix, prevLines.length - suffix);
  const nextMid = nextLines.slice(prefix, nextLines.length - suffix);

  if (prevMid.length === 0 && nextMid.length === 0) {
    return { changedLines, addedCount: 0, removedCount: 0, firstChangedLine: 0 };
  }

  let removedCount = 0;
  if (prevMid.length === 0) {
    for (let j = 0; j < nextMid.length; j++) {
      changedLines.add(prefix + j + 1);
    }
  } else if (nextMid.length === 0) {
    removedCount = prevMid.length;
  } else if (prevMid.length * nextMid.length <= 160_000) {
    const m = prevMid.length;
    const n = nextMid.length;
    const dp = new Uint16Array((m + 1) * (n + 1));
    const stride = n + 1;
    for (let i = 1; i <= m; i++) {
      const a = prevMid[i - 1];
      const rowOff = i * stride;
      const prevRowOff = (i - 1) * stride;
      for (let j = 1; j <= n; j++) {
        if (a === nextMid[j - 1]) {
          dp[rowOff + j] = dp[prevRowOff + (j - 1)] + 1;
        } else {
          const up = dp[prevRowOff + j];
          const left = dp[rowOff + (j - 1)];
          dp[rowOff + j] = up >= left ? up : left;
        }
      }
    }
    const matchedNext = new Uint8Array(n);
    const matchedPrev = new Uint8Array(m);
    let i = m;
    let j = n;
    while (i > 0 && j > 0) {
      if (prevMid[i - 1] === nextMid[j - 1]) {
        matchedPrev[i - 1] = 1;
        matchedNext[j - 1] = 1;
        i--;
        j--;
      } else if (dp[(i - 1) * stride + j] >= dp[i * stride + (j - 1)]) {
        i--;
      } else {
        j--;
      }
    }
    for (let k = 0; k < n; k++) {
      if (!matchedNext[k]) changedLines.add(prefix + k + 1);
    }
    for (let k = 0; k < m; k++) {
      if (!matchedPrev[k]) removedCount++;
    }
  } else {
    const prevSet = new Set(prevMid);
    const nextSet = new Set(nextMid);
    for (let k = 0; k < nextMid.length; k++) {
      if (!prevSet.has(nextMid[k])) changedLines.add(prefix + k + 1);
    }
    for (let k = 0; k < prevMid.length; k++) {
      if (!nextSet.has(prevMid[k])) removedCount++;
    }
  }

  let firstChangedLine = 0;
  if (changedLines.size > 0) {
    firstChangedLine = Math.min(...changedLines);
  } else if (removedCount > 0 && nextLines.length > 0) {
    firstChangedLine = Math.min(nextLines.length, prefix + 1);
  }

  return {
    changedLines,
    addedCount: changedLines.size,
    removedCount,
    firstChangedLine,
  };
}

export function renderScadLines(opts: {
  code: string;
  searchQuery?: string;
  overrides?: Record<string, unknown>;
  showOverrides?: boolean;
  changedLines?: Set<number>;
}): {
  fragment: DocumentFragment;
  matchMarks: HTMLElement[];
  lineCount: number;
  firstDiffRow: HTMLElement | null;
} {
  const { lines, rawLines } = tokenizeScadLines(opts.code);
  const query = (opts.searchQuery ?? "").trim().toLowerCase();
  const overrides = opts.showOverrides ? opts.overrides ?? {} : {};
  const hasOverrides = Object.keys(overrides).length > 0;

  const fragment = document.createDocumentFragment();
  const matchMarks: HTMLElement[] = [];
  let firstDiffRow: HTMLElement | null = null;
  let inTopCustomizer = true;

  for (let idx = 0; idx < lines.length; idx++) {
    const raw = rawLines[idx] ?? "";
    const trimmed = raw.trim();

    if (
      inTopCustomizer &&
      (/^(module|function)\s+[A-Za-z_]\w*\s*\(/.test(trimmed) ||
        /^(union|difference|intersection|hull|minkowski|translate|rotate|scale|mirror|linear_extrude|rotate_extrude|cube|sphere|cylinder|polyhedron|cuboid|cyl|diff|attachable)\s*\(/.test(
          trimmed
        ) ||
        trimmed.startsWith("{"))
    ) {
      inTopCustomizer = false;
    }

    let overrideBadgeVal: string | null = null;
    if (inTopCustomizer && hasOverrides) {
      const m = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*[^;]+;/);
      if (m && m[1] in overrides) {
        const v = overrides[m[1]];
        overrideBadgeVal = typeof v === "string" ? JSON.stringify(v) : JSON.stringify(v);
      }
    }

    const isDiffAdded = Boolean(opts.changedLines?.has(idx + 1));
    const row = document.createElement("div");
    const rowClasses = ["code-line"];
    if (overrideBadgeVal !== null) rowClasses.push("is-overridden");
    if (isDiffAdded) rowClasses.push("diff-added");
    row.className = rowClasses.join(" ");
    if (isDiffAdded && !firstDiffRow) {
      firstDiffRow = row;
    }

    const ln = document.createElement("span");
    ln.className = "code-ln";
    ln.textContent = String(idx + 1);

    const src = document.createElement("span");
    src.className = "code-src";

    const lineMatches = query ? findMatches(raw.toLowerCase(), query) : [];
    const tokens = lines[idx];

    if (tokens.length === 0) {
      src.appendChild(document.createTextNode("\u200b"));
    } else if (lineMatches.length === 0) {
      for (const tok of tokens) {
        if (tok.kind === "ws") {
          src.appendChild(document.createTextNode(tok.text));
        } else {
          const span = document.createElement("span");
          span.className = `tok-${tok.kind}`;
          span.textContent = tok.text;
          src.appendChild(span);
        }
      }
    } else {
      let charPos = 0;
      let matchIdx = 0;

      for (const tok of tokens) {
        const tokEnd = charPos + tok.text.length;
        let cur = charPos;

        while (cur < tokEnd) {
          while (matchIdx < lineMatches.length && lineMatches[matchIdx][1] <= cur) {
            matchIdx++;
          }
          const m = matchIdx < lineMatches.length ? lineMatches[matchIdx] : null;
          if (!m || m[0] >= tokEnd) {
            const slice = tok.text.slice(cur - charPos);
            if (tok.kind === "ws") {
              src.appendChild(document.createTextNode(slice));
            } else {
              const span = document.createElement("span");
              span.className = `tok-${tok.kind}`;
              span.textContent = slice;
              src.appendChild(span);
            }
            cur = tokEnd;
          } else if (m[0] > cur) {
            const endPos = Math.min(tokEnd, m[0]);
            const slice = tok.text.slice(cur - charPos, endPos - charPos);
            if (tok.kind === "ws") {
              src.appendChild(document.createTextNode(slice));
            } else {
              const span = document.createElement("span");
              span.className = `tok-${tok.kind}`;
              span.textContent = slice;
              src.appendChild(span);
            }
            cur = endPos;
          } else {
            const endPos = Math.min(tokEnd, m[1]);
            const slice = tok.text.slice(cur - charPos, endPos - charPos);
            const mark = document.createElement("mark");
            mark.className = "code-hl";
            mark.textContent = slice;
            src.appendChild(mark);
            matchMarks.push(mark);
            cur = endPos;
          }
        }
        charPos = tokEnd;
      }
    }

    if (overrideBadgeVal !== null) {
      const badge = document.createElement("span");
      badge.className = "code-override-pill";
      badge.title = "Active runtime override from Params";
      badge.textContent = `override: ${overrideBadgeVal}`;
      src.appendChild(badge);
    }

    row.appendChild(ln);
    row.appendChild(src);
    fragment.appendChild(row);
  }

  return {
    fragment,
    matchMarks,
    lineCount: lines.length,
    firstDiffRow,
  };
}
