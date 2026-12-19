import { describe, expect, it } from "vitest";
import { isQuoted, redact, sentences } from "../../src/modules/checks/text.js";
import { Corpus, inForce, today } from "../../src/modules/rules/rule.js";
import { DEMO_CORPUS, readCorpus } from "../../src/ingest.js";

describe("sentences", () => {
  it("splits prose, bullets and numbered lists, and leaves out headings", () => {
    expect(
      sentences(
        "## Summary\nHere is what applies:\n- **Cement** is at 18%. It was 28%.\n2. File by the 20th.\n\nThe limit is Rs. 5 crore under Notif. 10/2023, i.e. turnover. Done",
      ),
    ).toEqual([
      "Cement is at 18%.",
      "It was 28%.",
      "File by the 20th.",
      "The limit is Rs. 5 crore under Notif. 10/2023, i.e. turnover.",
      "Done",
    ]);
  });
  it("keeps decimals and finds nothing in an empty answer", () => {
    expect(sentences("The limit is ₹2.5 lakh.")).toEqual(["The limit is ₹2.5 lakh."]);
    expect(sentences("---\n\n123\n")).toEqual([]);
  });
});

describe("redact", () => {
  it("removes identifiers and leaves amounts", () => {
    expect(redact("GSTIN 27ABCDE1234F1Z5, PAN ABCDE1234F, a.b@example.com, +91 98765 43210")).toBe(
      "GSTIN [GSTIN], PAN [PAN], [email], [phone]",
    );
    expect(redact("Turnover of ₹9876543210 or 98,76,54,321")).toBe("Turnover of ₹9876543210 or 98,76,54,321");
  });
});

it("finds a quote only if its words are there", () => {
  const text = "Interest on GST paid late is 18% a year.";
  expect(isQuoted("interest  on GST paid late is 18%", text)).toBe(true);
  expect(isQuoted("interest on GST paid late is 24%", text)).toBe(false);
  expect(isQuoted("GST", text)).toBe(false);
});

describe("rules", () => {
  const rule = { key: "k", kind: "act", ref: "r", title: "t", text: "The rate is 18%.", url: "https://example.org", from: "2025-01-01" };
  const parse = (r: object) => Corpus.safeParse({ checkedOn: "2026-12-19", rules: [{ ...rule, ...r }] }).success;
  it("refuses a fact whose quote is not in the text, and links that are not https", () => {
    const fact = { unit: "percent", value: 18, items: ["x"] };
    expect(parse({ facts: [{ ...fact, quote: "rate is 18%" }] })).toBe(true);
    expect(parse({ facts: [{ ...fact, quote: "rate is 28%" }] })).toBe(false);
    expect(parse({ url: "javascript:alert(1)" })).toBe(false);
  });
  it("links every bundled rule to an official site", () => {
    for (const r of readCorpus(DEMO_CORPUS).rules) expect(new URL(r.url).hostname).toMatch(/\.gov\.in$/);
  });
  it("is in force from its first day to its last, and knows the date in India", () => {
    const r = { from: "2025-09-22", to: "2026-10-31" };
    expect(["2025-09-21", "2025-09-22", "2026-10-31", "2026-11-01"].map((d) => inForce(r, d))).toEqual([false, true, true, false]);
    expect(today(new Date("2026-12-18T20:00:00Z"))).toBe("2026-12-19");
  });
});
