import { describe, expect, it } from "vitest";
import { readCorpus, DEMO_CORPUS } from "../../src/ingest.js";
import { checkFigures, figuresIn, read } from "../../src/modules/checks/figures.js";
import type { Rule } from "../../src/modules/rules/rule.js";

const corpus = readCorpus(DEMO_CORPUS);
const rules: Rule[] = corpus.rules.map((r, i) => ({ ...r, id: i + 1, checkedOn: corpus.checkedOn }));
const check = (claim: string, asOf = "2026-12-19") => {
  const f = checkFigures(claim, asOf, rules);
  return f && { verdict: f.verdict, key: f.rule.key, reason: f.reason };
};

describe("reading figures", () => {
  const figures = (s: string) => read(s).figures.map((f) => [f.unit, f.value]);
  it("reads amounts the way Indian answers write them", () => {
    expect(figures("₹5 crore, Rs. 2.5 lakh, INR 50,000, 1,00,000 rupees, 20 lakhs and Rs 7,500")).toEqual([
      ["inr", 5e7],
      ["inr", 250_000],
      ["inr", 50_000],
      ["inr", 100_000],
      ["inr", 2_000_000],
      ["inr", 7_500],
    ]);
    expect(figures("18%, 5 per cent, 0.5 percent")).toEqual([
      ["percent", 18],
      ["percent", 5],
      ["percent", 0.5],
    ]);
  });
  it("keeps dates, years, section numbers and sizes apart from amounts", () => {
    expect(read("From 22 September 2025, or Sept 22, 2025, or 22/09/2025").dates).toEqual(["2025-09-22", "2025-09-22", "2025-09-22"]);
    expect(figures("Under section 16(4), rule 48(4) and GSTR-3B for FY 2025-26, a 350cc bike")).toEqual([]);
    expect(figures("by 30 November, by the 20th, within 180 days")).toEqual([
      ["monthday", 1130],
      ["day", 20],
      ["days", 180],
    ]);
  });
  it("says whether a claim has a number its rule never mentions", () => {
    expect(figuresIn("You pay ₹50,000", "exceeds ₹50,000")).toBe(true);
    expect(figuresIn("18% of ₹1,00,000 is ₹18,000", "taxed at 18% GST")).toBe(false);
    expect(figuresIn("From 1 July 2025", "From 1 July 2026")).toBe(false);
  });
});

describe("checkFigures", () => {
  it("compares with the rule in force on the date asked about", () => {
    expect(check("Cement attracts 28% GST.")).toEqual({
      verdict: "contradicted",
      key: "rate-cement",
      reason: "Out of date: this was the rule until 21 September 2025.",
    });
    expect(check("Cement attracts 28% GST.", "2025-09-21")?.verdict).toBe("supported");
    expect(check("Cement attracts 18% GST.", "2025-09-21")).toMatchObject({
      verdict: "contradicted",
      reason: "Too early: this is the rule from 22 September 2025.",
    });
    expect(check("Cement attracts 18% GST.", "2019-01-01")).toBeUndefined();
  });
  it("reads which way a limit runs", () => {
    expect(check("E-invoicing is mandatory for turnover above ₹5 crore")?.verdict).toBe("supported");
    expect(check("E-invoicing is mandatory for turnover above ₹2 crore")?.verdict).toBe("contradicted");
    expect(check("E-invoicing is mandatory for turnover above ₹10 crore")?.reason).toMatch(/^Out of date/);
    // True of those businesses, so not wrong, but not the rule either.
    expect(check("E-invoicing is mandatory for turnover above ₹8 crore")).toBeUndefined();
    expect(check("E-invoicing is mandatory for turnover below ₹5 crore")).toBeUndefined();
    expect(check("A business with a turnover of ₹8 crore must issue e-invoices")).toBeUndefined();
  });
  it("does not read the over in turnover as a limit", () => {
    expect(check("The composition scheme is available up to a turnover of ₹1.5 crore")?.verdict).toBe("supported");
    expect(check("The composition scheme is available up to a turnover of ₹3 crore")?.verdict).toBe("contradicted");
    expect(check("E-invoicing is mandatory with a turnover of ₹2 crore")).toBeUndefined();
  });
  it("takes nil, exempt and no GST as a rate of zero", () => {
    for (const s of ["Notebooks are exempt from GST", "GST on notebooks is nil", "No GST on notebooks"])
      expect(check(s)?.verdict, s).toBe("supported");
    expect(check("Cement is exempt from GST")?.verdict).toBe("contradicted");
  });

  // Each of these holds the right number and is still false, or is about something else. Silence is the only safe answer.
  it.each([
    "Cement is not taxed at 18% GST.",
    "Cement is exempt from 18% GST.",
    "No 18% GST on cement.",
    "GST on cement is above 18%.",
    "GST on cement is at least 18%.",
    "GST on cement is 18% plus a 5% surcharge.",
    "GST on cement for exports is 18%.",
    "If cement is sold to an SEZ, GST is 0%.",
    "GST on white cement is 28%.",
    "GST on cement bricks is 12%.",
    "Cement was taxed at 28% GST.",
    "The Council proposed 18% GST on cement.",
    "Is cement taxed at 18% GST?",
    "CGST on cement is 9%.",
    "ITC on cement is 100% of the GST.",
    "Interest on late GST is 18% a day.",
    "Interest on late GST is 18% a month.",
    "GSTR-3B must be filed after the 20th of the next month.",
    "GSTR-3B must be filed by the 20th of the next year.",
    "GSTR-3B must be filed by the 20th of the same month.",
    "GSTR-3B must be filed by the 20th of the next month, on paper.",
    "GSTR-3B is due by the 20th, with a late fee of ₹500.",
    "Businesses with turnover above ₹5 crore are exempt from e-invoicing.",
    "Businesses with turnover above ₹5 crore may issue e-invoices.",
    "Businesses with turnover above ₹5 crore cannot issue e-invoices.",
    "ITC for a financial year must be claimed by 30 November of that financial year.",
    "ITC for a financial year can be claimed after 30 November of the next year.",
    "Composition is available above a turnover of ₹1.5 crore.",
    "Service providers in special category States must register above a turnover of ₹20 lakh.",
    "An e-way bill is needed for goods weighing over 50,000 kg.",
  ])("stays silent on: %s", (claim) => expect(check(claim)).toBeUndefined());

  it("takes time in proportion to the text", () => {
    const start = performance.now();
    for (const s of [
      "1,".repeat(5000),
      "over the ".repeat(1200) + "₹5 crore e-invoice turnover",
      "limit " + "is ".repeat(3000),
      "1 ".repeat(5000) + "may",
      "cement ".repeat(1500),
    ])
      check(s);
    expect(performance.now() - start).toBeLessThan(2_000);
  });
});
