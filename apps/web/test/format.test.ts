import { describe, expect, it } from "vitest";
import { day, inForce, plural, today } from "@/lib/format";

describe("format", () => {
  it("shows the day itself, whatever the server's clock", () => expect(day("2025-09-22")).toBe("22 Sept 2025"));
  it("takes today from India", () => expect(today(new Date("2026-12-18T20:00:00Z"))).toBe("2026-12-19"));
  it("says when a rule applied", () =>
    expect([inForce("2025-09-22", null), inForce("2025-04-01", "2025-09-21")]).toEqual([
      "From 22 Sept 2025",
      "1 Apr 2025 to 21 Sept 2025",
    ]));
  it("counts in words", () => expect([plural(1, "claim"), plural(1200, "claim")]).toEqual(["1 claim", "1,200 claims"]));
});
