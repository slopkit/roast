const WRAP_COLUMNS = 80;

/**
 * Normalize line ends and drop characters that render as nothing or reorder
 * the text around them: control characters, zero-width and bidi marks.
 */
export function plainText(value: string): string {
  // oxlint-disable no-control-regex -- removing control characters is the point
  return value
    .replace(/\r\n?|[\u000B\u000C\u0085\u2028\u2029]/g, "\n")
    .replace(/\t/g, "  ")
    .replace(/[\u0000-\u0009\u000E-\u001F\u007F-\u009F]/g, "")
    .replace(/[\u00AD\u061C\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF\uFFF9-\uFFFB]/g, "")
    .replace(/[\u{E0000}-\u{E007F}]/gu, "");
  // oxlint-enable no-control-regex
}

/** One line of inline code. Backticks would end the span, so they become quotes. */
export function inlineCode(value: string, maxLength: number): string {
  const line = plainText(value).replace(/`/g, "'").replace(/\s+/g, " ").trim();
  const chars = Array.from(line);
  const text = chars.length > maxLength ? `${chars.slice(0, maxLength - 1).join("")}…` : line;
  return text ? `\`${text}\`` : "";
}

/** Code blocks do not wrap, so break long lines at spaces. */
function wrapLine(line: string): string[] {
  if (line.length <= WRAP_COLUMNS) return [line];
  const out: string[] = [];
  let current = "";
  for (const word of line.split(" ")) {
    if (current && current.length + 1 + word.length > WRAP_COLUMNS) {
      out.push(current);
      current = word;
    } else {
      current = current ? `${current} ${word}` : word;
    }
  }
  out.push(current);
  return out;
}

/**
 * Text of somebody else as a quoted code block. Nothing in it is markup, every
 * line of it starts with `> `, and the fence is longer than any run of
 * backticks in the text, so it cannot end the block and speak for us.
 */
export function quoteBlock(value: string, language = "text"): string {
  const text = plainText(value).trim();
  const longestRun = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(Math.max(3, longestRun + 1));
  return [
    `${fence}${language}`,
    ...text.split("\n").flatMap((line) => wrapLine(line.trimEnd())),
    fence,
  ]
    .map((line) => `> ${line}`)
    .join("\n");
}
