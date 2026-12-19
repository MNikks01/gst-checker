import { z } from "zod";

/**
 * The part of a rule that can be checked without a model: one number.
 * bound says which way a limit runs: "over" for a duty that starts above the number, "upto" for something allowed up to it.
 * items, for tax rates, are the exact names the rate applies to. needs, for everything else, are groups of words: a claim must
 * use one from each group, and none from not.
 */
const Fact = z
  .object({
    unit: z.enum(["percent", "inr", "days", "day", "monthday"]),
    value: z.number().nonnegative(),
    bound: z.enum(["over", "upto", "exact"]).default("exact"),
    items: z.array(z.string().min(1)).min(1).optional(),
    needs: z
      .array(z.array(z.string().min(1)).min(1))
      .min(1)
      .optional(),
    not: z.array(z.string().min(1)).default([]),
    quote: z.string().min(1),
  })
  .refine((f) => Boolean(f.items) !== Boolean(f.needs), "a fact has either items or needs");
export type Fact = z.infer<typeof Fact>;

const RuleIn = z
  .object({
    key: z.string().regex(/^[\w-]{1,80}$/),
    kind: z.enum(["act", "rule", "notification", "circular", "press"]),
    ref: z.string().min(1).max(200),
    title: z.string().min(1).max(200),
    text: z.string().min(1).max(4_000),
    url: z.url({ protocol: /^https$/ }),
    keywords: z.string().max(500).default(""),
    from: z.iso.date(),
    to: z.iso.date().nullable().default(null),
    facts: z.array(Fact).default([]),
  })
  .superRefine((r, ctx) => {
    for (const f of r.facts)
      if (!r.text.includes(f.quote)) ctx.addIssue({ code: "custom", message: `${r.key}: the quote "${f.quote}" is not in the text` });
  });

export const Corpus = z.object({ checkedOn: z.iso.date(), rules: z.array(RuleIn).min(1).max(10_000) });
export type Corpus = z.infer<typeof Corpus>;
export const Facts = z.array(Fact);

/** One rule as it read between two dates. Dates are YYYY-MM-DD, so they compare as strings. */
export interface Rule {
  id: number;
  key: string;
  kind: string;
  ref: string;
  title: string;
  text: string;
  url: string;
  keywords: string;
  facts: Fact[];
  from: string;
  to: string | null;
  checkedOn: string;
}

export const inForce = (r: Pick<Rule, "from" | "to">, on: string) => r.from <= on && (r.to === null || r.to >= on);

/** Today in India, where these rules apply. */
export const today = (now = new Date()) => now.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
