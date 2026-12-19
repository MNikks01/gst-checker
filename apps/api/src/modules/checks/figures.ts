import { inForce, type Fact, type Rule } from "../rules/rule.js";

export interface Figure {
  unit: Fact["unit"];
  value: number;
  /** Where it starts in the lower-case text. */
  at: number;
}

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const MONTH =
  "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
const month = (name: string) => MONTHS.findIndex((m) => m.startsWith(name.slice(0, 3))) + 1;
const pad = (n: number) => String(n).padStart(2, "0");
const DMY = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?(?: of)? ${MONTH},? (\\d{4})\\b`, "g");
const MDY = new RegExp(`\\b${MONTH} (\\d{1,2})(?:st|nd|rd|th)?,? (\\d{4})\\b`, "g");
const DM = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?(?: of)? ${MONTH}\\b`, "g");
const MD = new RegExp(`\\b${MONTH} (\\d{1,2})(?:st|nd|rd|th)?\\b`, "g");
const MULTIPLE: Record<string, number> = { lakh: 1e5, lac: 1e5, crore: 1e7, cr: 1e7, thousand: 1e3, k: 1e3 };

/** Reads the dates, then the other numbers, so that "22 September 2025" is never taken for an amount. */
export function read(claim: string): { dates: string[]; years: boolean; figures: Figure[]; rest: string } {
  let s = claim.toLowerCase().replace(/\s/g, " ");
  const dates: string[] = [];
  const figures: Figure[] = [];
  // Blank what was read with the same length, so positions stay true.
  const take = (re: RegExp, fn: (m: RegExpExecArray) => void) => {
    s = s.replace(re, (...args: unknown[]) => {
      const groups = args.slice(
        0,
        args.findIndex((a) => typeof a === "number"),
      ) as string[];
      fn(Object.assign(groups, { index: args[groups.length] as number, input: s }) as unknown as RegExpExecArray);
      return " ".repeat(groups[0]!.length);
    });
  };
  const date = (y: string, m: number, d: string) => dates.push(`${y}-${pad(m)}-${pad(Number(d))}`);
  take(DMY, (m) => date(m[3]!, month(m[2]!), m[1]!));
  take(MDY, (m) => date(m[3]!, month(m[1]!), m[2]!));
  take(/\b(\d{4})-(\d{2})-(\d{2})\b/g, (m) => date(m[1]!, Number(m[2]), m[3]!));
  take(/\b(\d{1,2})[/.](\d{1,2})[/.](\d{4})\b/g, (m) => date(m[3]!, Number(m[2]), m[1]!));
  let years = false;
  // A rule or section number is a name, not a figure. Nor is an engine size or a screen size: the words around it say what it is.
  take(/\b(?:section|sec\.?|rule|notification(?: no\.?)?|schedule|chapter|gstr|cmp|form)[\s-]*\d+[\w/-]*(?:\(\w+\))*/g, () => {});
  take(/\b\d+(?:,\d+)*\s?(?:cc|inch(?:es)?|metres?|meters?)\b/g, () => {});
  take(/(\d+(?:\.\d+)?)\s*(?:%|per\s?cent\b)/g, (m) => figures.push({ unit: "percent", value: Number(m[1]), at: m.index }));
  take(/(?:₹|\brs\.?|\binr)\s*(\d[\d,]*(?:\.\d+)?)\s*(?:(lakh|lac|crore|thousand|cr|k)s?\b)?/g, (m) => amount(m));
  take(/\b(\d[\d,]*(?:\.\d+)?)\s*(lakh|lac|crore|cr)s?\b/g, (m) => amount(m));
  take(/\b(\d[\d,]*(?:\.\d+)?)\s*()(?:rupees)\b/g, (m) => amount(m));
  take(DM, (m) => figures.push({ unit: "monthday", value: month(m[2]!) * 100 + Number(m[1]), at: m.index }));
  take(MD, (m) => figures.push({ unit: "monthday", value: month(m[1]!) * 100 + Number(m[2]), at: m.index }));
  take(/\b(\d+)[\s-]*days?\b/g, (m) => figures.push({ unit: "days", value: Number(m[1]), at: m.index }));
  take(/\b(\d{1,2})(?:st|nd|rd|th)\b/g, (m) => figures.push({ unit: "day", value: Number(m[1]), at: m.index }));
  take(/\b(?:19|20)\d{2}(?:-\d{2,4})?\b/g, () => void (years = true));
  return { dates, years, figures: figures.sort((a, b) => a.at - b.at), rest: s };

  function amount(m: RegExpExecArray) {
    const value = Number(m[1]!.replaceAll(",", "")) * (m[2] ? MULTIPLE[m[2]]! : 1);
    figures.push({ unit: "inr", value: Math.round(value * 100) / 100, at: m.index });
  }
}

const same = (a: Figure, b: Figure) => a.unit === b.unit && a.value === b.value;
/** Whether every number in the claim is also in the text. A claim with a number its rule never mentions is not proved by it. */
export function figuresIn(claim: string, text: string): boolean {
  const c = read(claim);
  const t = read(text);
  return c.figures.every((f) => t.figures.some((g) => same(f, g))) && c.dates.every((d) => t.dates.includes(d));
}

export interface Finding {
  verdict: "supported" | "contradicted";
  rule: Rule;
  quote: string;
  reason: string;
}

/** Words that say nothing a rule would have to back up. */
const GLUE = new Set(
  (
    "a an the is are was be been of on in at to for from by with under as that this these those it its and or your you we they their any all every each " +
    "now currently today present new current since after effective effect w.e.f wef starting gst tax taxes taxed taxable rate rates slab goods services tax india indian attract attracts " +
    "attracted carry carries charged levied levy falls fall pay pays paid payable apply applies applied applicable act cgst law must should shall need needs needed required mandatory " +
    "have has having if when whose who which where will can may only just also more than above over exceeds exceed exceeding exceeded crosses crossing beyond greater up upto below within " +
    "threshold limit cap is: set stands per cent percent rupees rs inr lakh lakhs crore crores cr date due before later latest nil zero exempt exempted fully free no"
  ).split(" "),
);
const words = (s: string) => s.toLowerCase().match(/[\p{L}][\p{L}\d'-]*/gu) ?? [];
/** The same word give or take its ending: "invoice", "invoices" and "invoicing". */
const akin = (a: string, b: string) => {
  if (a === b) return true;
  const n = Math.min(a.length, b.length);
  return n >= 4 && Math.abs(a.length - b.length) <= 4 && a.slice(0, Math.max(4, n - 3)) === b.slice(0, Math.max(4, n - 3));
};
/** A word the rule does not know may change what the claim means, as in "cement for exports". Then a person or a model must read it. */
const unknownWord = (claim: string, rule: Rule) => {
  const known = words(`${rule.title} ${rule.ref} ${rule.text} ${rule.keywords}`);
  return words(claim).find((w) => !GLUE.has(w) && !known.some((k) => akin(w, k)));
};

/** Words that turn a sentence around, date it, or make it less than a plain statement. */
const NOT_PLAIN =
  /\b(?:not|cannot|never|neither|nor|without|unless|except|excluding|instead|rather|until|till|earlier|previous(?! financial| year)|previously|formerly|used to|old|was|were|had been|reduced|increased|raised|cut|propos\w*|recommend\w*|expected|might|could|would|probably|likely|roughly|about|around|approximately|at least|at most|minimum|optional|voluntar\w*)\b|n't\b|\?/;
const NIL = /\b(?:nil|zero|fully exempt(?:ed)?|exempt(?:ed)?(?: from (?:gst|tax))?|no (?:gst|tax)|gst[- ]free|tax[- ]free)\b/;
/** Words that can empty a claim of its meaning, as in "exempt from 18% GST". They may only stand in for a rate of zero. */
const NONE = /\b(?:no|nil|zero|free|exempt(?:ed|ion)?(?! limit))\b/;
const AFTERWARDS = /\b(?:after|later|since|from)\b/;
const OTHER_TAX = /\b(?:cgst|sgst|igst|utgst|cess|itc|credit|interest|tds|tcs|penalty|margin|discount|composition|income)\b/;

const BEFORE_ITEM = new Set(["", "on", "for", "of", "the", "all", "every", "that", "now", "an", "a", "and", "or", ","]);
const AFTER_ITEM =
  /^(?:$|[.,:;)]|(?:is|are|at|attracts?|carry|carries|now|has|have|falls?|taxed|from|since|should|under|to|will|must|and|or|with effect|w\.e\.f|=|-)(?![\p{L}\d]))/u;

/** Finds the item as a thing of its own: "cement" in "GST on cement is", but not in "cement bricks" or "white cement". */
function namesItem(text: string, item: string): boolean {
  const name = item.toLowerCase();
  for (let i = text.indexOf(name); i >= 0; i = text.indexOf(name, i + 1)) {
    const before = text.slice(0, i);
    if (/[\p{L}\d-]$/u.test(before)) continue;
    const previous = /([\p{L}\d]+|,)\s*$/u.exec(before)?.[1] ?? "";
    if (BEFORE_ITEM.has(previous) && AFTER_ITEM.test(text.slice(i + name.length).trimStart())) return true;
  }
  return false;
}

const has = (text: string, w: string) => text.includes(w.toLowerCase());
function concerns(f: Fact, text: string): boolean {
  if (f.items) return /\b(?:gst|tax|taxed)\b/.test(text) && !OTHER_TAX.test(text) && f.items.some((i) => namesItem(text, i));
  return f.needs!.every((group) => group.some((w) => has(text, w))) && !f.not.some((w) => has(text, w));
}

const OVER =
  /\b(?:above|over|exceeds?|exceeding|exceeded|more than|cross(?:es|ing)?|beyond|greater than)(?: the| a| an| limit| threshold| of)*\s*$/;
const UPTO = /\b(?:up ?to|below|under|within|less than|maximum)(?: (?:an?|the|annual|aggregate|turnover|income|limit|total|of))*\s*$/;
const EXACT = /\b(?:threshold|limit|cap)\b[^.]{0,60}?(?:\bis|\bof|\bat|:|=)(?: now| currently| set at)?\s*$/;

/** How the claim words its limit. Undefined when it gives a number without saying what the number does. */
const wording = (before: string) => (OVER.test(before) ? "over" : UPTO.test(before) ? "upto" : EXACT.test(before) ? "exact" : undefined);

/** Whether a claimed limit agrees with the real one. Undefined when the claim is true but incomplete, or cannot be read. */
function agrees(f: Fact, value: number, text: string, at: number, isFormerValue: boolean): boolean | undefined {
  const said = wording(text.slice(0, at));
  if (f.bound === "exact") {
    // "More than 18%" and "after the 20th" are other claims than "18%" and "by the 20th".
    const loose = f.unit === "percent" ? said === "over" || said === "upto" : said === "over" || AFTERWARDS.test(text);
    return loose ? undefined : value === f.value;
  }
  // "May register" does not state a duty.
  if (f.bound === "over" && /\b(?:may|can)\b/.test(text)) return undefined;
  if (!said) return undefined;
  if (said === "exact") return value === f.value;
  if (said !== f.bound) return undefined;
  if (value === f.value) return true;
  // "Needed above ₹2 crore" is wrong when the limit is ₹5 crore. "Needed above ₹8 crore" is true of those businesses, unless
  // ₹8 crore is what the limit used to be: then the claim is out of date.
  const tooWide = f.bound === "over" ? value < f.value : value > f.value;
  return tooWide || isFormerValue ? false : undefined;
}

/**
 * Compares the one number in a plain claim with the rule in force on the date asked about. Returns undefined whenever it cannot
 * be sure what the claim says: staying silent sends the claim to Claude or to a person, and a wrong verdict would mislead.
 */
export function checkFigures(claim: string, asOf: string, rules: Rule[]): Finding | undefined {
  const c = read(claim);
  const text = claim.toLowerCase().replace(/\s/g, " ");
  if (c.years || c.dates.length > 1) return undefined;
  if (NOT_PLAIN.test(text.replace(NIL, " "))) return undefined;

  const isNil = NIL.test(text);
  const about = rules
    .filter((r) => inForce(r, asOf))
    .flatMap((rule) => rule.facts.map((fact) => ({ rule, fact })))
    .filter(({ fact }) => (c.figures.some((f) => f.unit === fact.unit) || (isNil && fact.unit === "percent")) && concerns(fact, text));
  const match = about[0];
  if (!match || about.length > 1) return undefined;
  const { rule, fact } = match;
  // A date may only say since when, and it must be the right one.
  if (
    c.dates.length &&
    !(c.dates[0] === rule.from && /\b(?:from|since|effective|w\.?e\.?f\.?|with effect from|starting|after)\b/.test(text))
  )
    return undefined;
  if (unknownWord(c.rest, rule)) return undefined;

  const found = c.figures.filter((f) => f.unit === fact.unit);
  if (NONE.test(text) && !(isNil && fact.items && found.length === 0)) return undefined;
  if (isNil && fact.items && found.length === 0) found.push({ unit: "percent", value: 0, at: 0 });
  const figure = found[0];
  if (!figure || found.length > 1) return undefined;
  // Any other number must be one the rule itself gives, such as the ₹7,500 in a rate for hotel rooms.
  const given = read(rule.text).figures;
  if (c.figures.some((f) => f !== figure && !given.some((g) => same(f, g)))) return undefined;

  const version = rules.find(
    (r) => r.key === rule.key && r.id !== rule.id && r.facts.some((f) => f.unit === fact.unit && f.value === figure.value),
  );
  const ok = agrees(fact, figure.value, text, figure.at, Boolean(version && version.from < rule.from));
  if (ok === undefined) return undefined;
  const reason = ok
    ? "The figure is the one in the rule."
    : version
      ? version.from < rule.from
        ? `Out of date: this was the rule until ${shown(version.to!)}.`
        : `Too early: this is the rule from ${shown(version.from)}.`
      : "The figure is not the one in the rule.";
  return { verdict: ok ? "supported" : "contradicted", rule, quote: fact.quote, reason };
}

export const shown = (date: string) =>
  new Date(date).toLocaleDateString("en-GB", { timeZone: "UTC", day: "numeric", month: "long", year: "numeric" });
