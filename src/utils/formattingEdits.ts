export interface ScopedFormatEdit {
  start: number;
  end: number;
  text: string;
}

/** Return the smallest formatter edit when every changed source line is in scope. */
export function scopedFormatEdit(
  source: string,
  formatted: string,
  startLine: number,
  endLine: number,
): ScopedFormatEdit | undefined {
  if (source === formatted || startLine < 0 || endLine < startLine) return undefined;

  let prefix = 0;
  const sharedLength = Math.min(source.length, formatted.length);
  while (prefix < sharedLength && source.charCodeAt(prefix) === formatted.charCodeAt(prefix)) prefix++;

  let suffix = 0;
  while (suffix < source.length - prefix && suffix < formatted.length - prefix
    && source.charCodeAt(source.length - suffix - 1) === formatted.charCodeAt(formatted.length - suffix - 1)) suffix++;

  const end = source.length - suffix;
  const changedStartLine = lineAt(source, prefix);
  const changedEndLine = lineAt(source, end > prefix ? end - 1 : prefix);
  if (changedStartLine < startLine || changedEndLine > endLine) return undefined;

  return {
    start: prefix,
    end,
    text: formatted.slice(prefix, formatted.length - suffix),
  };
}

function lineAt(text: string, offset: number): number {
  let line = 0;
  for (let index = 0; index < offset; index++) {
    if (text.charCodeAt(index) === 10) line++;
  }
  return line;
}
