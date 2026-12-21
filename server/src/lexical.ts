/** Shared lexical boundaries. Offsets use UTF-16, as required by LSP. */
export interface LexicalSpan {
  start: number;
  end: number;
  kind: "comment" | "string";
  closed: boolean;
}

export function scanLexical(text: string): { mask: Uint8Array; spans: LexicalSpan[] } {
  const mask = new Uint8Array(text.length).fill(1);
  const spans: LexicalSpan[] = [];
  let i = 0;
  while (i < text.length) {
    const start = i;
    let kind: LexicalSpan["kind"] = "comment";
    let closed = false;
    if (text[i] === "#" && !/^#import\b/.test(text.slice(i))) {
      while (i < text.length && text[i] !== "\n" && text[i] !== "\r") i++;
      // At a line-ending caret, completion is still inside the comment.
      closed = false;
    } else if (text[i] === '"') {
      kind = "string";
      i++;
      while (i < text.length && text[i] !== "\n" && text[i] !== "\r") {
        if (text[i] === "\\") { i = Math.min(i + 2, text.length); continue; }
        if (text[i] === '"') { i++; closed = true; break; }
        i++;
      }
    } else {
      i++;
      continue;
    }
    mask.fill(0, start, i);
    spans.push({ start, end: i, kind, closed });
  }
  return { mask, spans };
}

/** Blank non-code without changing offsets, CRLF, or surrogate-pair widths. */
export function maskNonCode(text: string): string {
  const { mask } = scanLexical(text);
  return text.split("").map((ch, i) => mask[i] || ch === "\n" || ch === "\r" ? ch : " ").join("");
}

export function lexicalContextAt(text: string, offset: number): "code" | "comment" | "string" {
  const cursor = Math.max(0, Math.min(offset, text.length));
  for (const span of scanLexical(text).spans) {
    if (span.start < cursor && (cursor < span.end || (cursor === span.end && !span.closed))) {
      return span.kind;
    }
  }
  return "code";
}
