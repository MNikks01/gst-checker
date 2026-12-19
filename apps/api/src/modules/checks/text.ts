/** Text with quotes, spaces and case evened out, for finding a quote. The words themselves must match. */
export const norm = (s: string) =>
  s
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[‐‑–—]/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

/** Whether the quote is, word for word, in the text. */
export const isQuoted = (quote: string, text: string) => norm(quote).length >= 8 && norm(text).includes(norm(quote));

/** Removes what a tax answer often carries and a check never needs: GSTIN, PAN, email addresses and mobile numbers. */
export const redact = (s: string) =>
  s
    .replace(/\b\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]\b/gi, "[GSTIN]")
    .replace(/\b[A-Z]{5}\d{4}[A-Z]\b/gi, "[PAN]")
    .replace(/[\w.+-]{1,64}@[\w-]{1,63}\.[\w.-]{1,200}/g, "[email]")
    .replace(/(^|[^\d,.₹])(?:\+91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}(?![\d,])/g, "$1[phone]");

const ABBREVIATION =
  /(?:\b(?:rs|no|nos|sec|s|ss|r|art|vs|etc|approx|govt|ltd|pvt|dr|mr|ms|st|cl|para|notif|i\.e|e\.g|w\.e\.f|u\/s)\.|\b[A-Z]\.)$/i;

/** Sentences and bullet points, without Markdown. Headings and lines that end in a colon make no claim. */
export function sentences(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    if (/^\s*#{1,6}\s/.test(raw)) continue;
    const line = raw
      .replace(/^\s*(?:[-*•>]|\d{1,2}[.)])\s+/, "")
      .replace(/\*\*|__|`/g, "")
      .trim();
    let start = 0;
    for (const m of line.matchAll(/[.!?](?=\s+\S)/g)) {
      const end = m.index + 1;
      if (ABBREVIATION.test(line.slice(Math.max(start, end - 12), end))) continue;
      out.push(line.slice(start, end).trim());
      start = end;
    }
    out.push(line.slice(start).trim());
  }
  return out.filter((s) => /\p{L}{2}/u.test(s) && !s.endsWith(":"));
}
