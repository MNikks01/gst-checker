import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../../src/app.js";
import { loadConfig, type Config } from "../../src/config.js";
import { evaluate } from "../../src/eval.js";
import { DEMO_CORPUS, readCorpus } from "../../src/ingest.js";
import { createMetrics } from "../../src/lib/metrics.js";
import { migrate } from "../../src/lib/migrate.js";
import { ApiKeyRepository } from "../../src/modules/auth/repository.js";
import { CheckRepository, type Claim, type NewClaim } from "../../src/modules/checks/repository.js";
import { runCheck } from "../../src/modules/checks/run.js";
import { LlmError, noLlm, type Judgements, type Llm, type Split, type Written } from "../../src/modules/llm/claude.js";
import { RuleRepository } from "../../src/modules/rules/repository.js";
import type { RuleView } from "../../src/modules/rules/routes.js";
import type { Rule } from "../../src/modules/rules/rule.js";
import { inject } from "../inject.js";

const adminUrl = process.env.DATABASE_URL;
const dbName = `gstchecker_test_${process.pid}_${Date.now()}`;
const D = "2026-12-19";
type CheckView = {
  id: number;
  kind: string;
  status: string;
  question: string | null;
  answer: string | null;
  asOf: string;
  claims: Claim[];
  rules: RuleView[];
};

describe.skipIf(!adminUrl)("gst-checker (Postgres, stubbed Claude)", () => {
  let admin: pg.Pool;
  let pool: pg.Pool;
  let config: Config;
  let app: ReturnType<typeof buildApp>;
  let rules: RuleRepository;
  let key: string;
  let otherKey: string;

  const auth = (k: string) => ({ authorization: `Bearer ${k}` });
  const send = (method: "POST" | "DELETE", url: string, payload: object = {}, k = key, headers = {}) =>
    inject(app, { method, url, headers: { ...auth(k), ...headers }, payload });
  const get = (url: string, k = key) => inject(app, { url, headers: auth(k) });
  const queue = async (state = "open", k = key) =>
    (await get(`/v1/queue?state=${state}`, k)).json() as { claims: Claim[]; total: number; rules: RuleView[] };

  /** What the worker does with everything due. */
  const work = async (llm: Llm = noLlm, signal?: AbortSignal) => {
    const repo = new CheckRepository(pool);
    for (const job of await repo.claim(50, 60_000))
      await runCheck(job, {
        repo,
        rules,
        llm,
        metrics: createMetrics(),
        log: { warn() {} },
        maxAttempts: 3,
        random: () => 0,
        ...(signal ? { signal } : {}),
      });
  };
  const run = async (path: "checks" | "questions", body: object, llm: Llm = noLlm) => {
    const res = await send("POST", `/v1/${path}`, body);
    expect(res.statusCode).toBe(202);
    await work(llm);
    return (await get(`/v1/checks/${res.json().id}`)).json() as CheckView;
  };
  const claude = (over: {
    split?: (answer: string) => Split;
    judge?: (claims: string[], rules: Rule[]) => Judgements["results"];
    answer?: (rules: Rule[]) => Written["sentences"];
  }): Llm => ({
    enabled: true,
    split: async (a) => over.split?.(a) ?? { claims: [], ignored: [] },
    judge: async (i) => ({ results: over.judge?.(i.claims, i.rules) ?? [] }),
    answer: async (i) => ({ sentences: over.answer?.(i.rules) ?? [] }),
  });
  const failing = (retryable: boolean): Llm => {
    const fail = () => Promise.reject(new LlmError("model returned 529", retryable));
    return { enabled: true, split: fail, judge: fail, answer: fail };
  };
  const rule = (key: string, on = D) =>
    pool
      .query<{ id: number }>("SELECT id::int FROM rules WHERE key = $1 AND daterange(from_date, to_date, '[]') @> $2::date", [key, on])
      .then((r) => r.rows[0]!.id);

  beforeAll(async () => {
    admin = new pg.Pool({ connectionString: adminUrl, max: 1 });
    await admin.query(`CREATE DATABASE ${dbName}`);
    const url = new URL(adminUrl!);
    url.pathname = `/${dbName}`;
    pool = new pg.Pool({ connectionString: url.toString() });
    pool.on("error", () => {}); // the database is dropped under it at the end
    await migrate(pool);
    config = loadConfig({
      DATABASE_URL: url.toString(),
      CHECK_RATE_LIMIT_PER_MINUTE: "1000",
      RATE_LIMIT_PER_MINUTE: "100000",
      LOG_LEVEL: "silent",
    });
    rules = new RuleRepository(pool);
    expect(await rules.isEmpty()).toBe(true);
    await rules.load(readCorpus(DEMO_CORPUS));
    app = buildApp({ config, pool });
  });
  beforeEach(async () => {
    await pool.query("TRUNCATE api_keys CASCADE");
    const keys = new ApiKeyRepository(pool);
    key = await keys.create("team");
    otherKey = await keys.create("other team");
  });
  afterAll(async () => {
    if (!admin) return;
    await pool.end();
    await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
    await admin.end();
  });

  describe("without Claude", () => {
    it("checks the figures, quotes the rule, and leaves everything else for a person", async () => {
      const c = await run("checks", {
        question: "GST on building supplies?",
        answer:
          "Here is a summary:\n- Cement attracts 28% GST.\n- Interest on late GST is 18% a year.\n- You can claim ITC on your own office building.",
        asOf: D,
      });
      expect(c.claims.map((x) => [x.verdict, x.madeBy])).toEqual([
        ["contradicted", "figures"],
        ["supported", "figures"],
        ["needs_review", "none"],
      ]);
      expect(c.claims[0]).toMatchObject({
        quote: "Cement is taxed at 18% GST",
        reason: "Out of date: this was the rule until 21 September 2025.",
      });
      const cited = c.rules.find((r) => r.id === c.claims[0]!.ruleId)!;
      expect(cited).toMatchObject({ from: "2025-09-22", to: null, url: expect.stringMatching(/^https:\/\/www\.pib\.gov\.in\//) });
      expect(cited.text).toContain(c.claims[0]!.quote);
      const suggested = c.claims[2]!.passages.map((id) => c.rules.find((r) => r.id === id)!.ref);
      expect(suggested).toContain("CGST Act, section 17(5)(c) and (d)");
    });

    it("uses the rule in force on the date asked about", async () => {
      const answer = "E-invoicing is mandatory for businesses with turnover above ₹10 crore.";
      expect((await run("checks", { answer, asOf: "2023-01-10" })).claims[0]!.verdict).toBe("supported");
      expect((await run("checks", { answer, asOf: D })).claims[0]!.verdict).toBe("contradicted");
    });

    it("writes no answer to a question, and queues it with the closest rules", async () => {
      const c = await run("questions", { question: "When is GSTR-3B due?", asOf: D });
      expect(c.claims).toHaveLength(1);
      expect(c.claims[0]).toMatchObject({ verdict: "needs_review", madeBy: "none", text: "When is GSTR-3B due?", quote: null });
      expect(c.rules.find((r) => r.id === c.claims[0]!.passages[0])!.title).toBe("Due date of GSTR-3B");
      const none = await run("questions", { question: "zzz qqq", asOf: D });
      expect(none.claims[0]).toMatchObject({ verdict: "needs_review", passages: [] });
    });

    it("gives no wrong verdict on the labelled set, and finds the right rule", async () => {
      const r = await evaluate(rules, noLlm);
      expect(r.wrong).toEqual([]);
      expect(r.right).toBeGreaterThanOrEqual(55);
      expect(r.missed).toEqual([]);
    });
  });

  describe("with Claude", () => {
    const CAR = "ITC is available on a five-seater car bought for a director.";
    const quote = "Input tax credit is not available on motor vehicles that carry up to 13 people including the driver";
    const asIs = (a: string): Split => ({ claims: [{ source: a, text: a }], ignored: [] });

    it("asks Claude only about what the figures cannot settle", async () => {
      const car = await rule("cgst-17-5-vehicles");
      let asked: string[] = [];
      const c = await run(
        "checks",
        { answer: `Cement attracts 18% GST. ${CAR} Hope this helps!`, asOf: D },
        claude({
          split: () => ({
            claims: [
              { source: "Cement attracts 18% GST.", text: "Cement attracts 18% GST." },
              { source: CAR, text: CAR },
            ],
            ignored: ["Hope this helps!"],
          }),
          judge: (claims) => {
            asked = claims;
            return [{ claim: 1, verdict: "contradicted", rule: car, quote, reason: "Cars for up to 13 people are blocked." }];
          },
        }),
      );
      expect(asked).toEqual([CAR]);
      expect(c.claims.map((x) => [x.verdict, x.madeBy])).toEqual([
        ["supported", "figures"],
        ["contradicted", "claude"],
      ]);
      expect(c.claims[1]).toMatchObject({ ruleId: car, quote });
    });

    it.each([
      [
        "a quote that is not in the rule",
        (id: number) => ({ rule: id, quote: "Input tax credit is available on all cars" }),
        /quote is not in the rule/,
      ],
      ["a rule it was not given", () => ({ rule: 999_999, quote }), /not given to it/],
    ])("throws away a verdict with %s", async (_name, wrong, reason) => {
      const id = await rule("cgst-17-5-vehicles");
      const c = await run(
        "checks",
        { answer: CAR, asOf: D },
        claude({ split: asIs, judge: () => [{ claim: 1, verdict: "supported", reason: "r", ...wrong(id) }] }),
      );
      expect(c.claims[0]).toMatchObject({ verdict: "needs_review", madeBy: "none", quote: null, ruleId: null });
      expect(c.claims[0]!.reason).toMatch(reason);
    });

    it("does not call a claim supported when it has a number the rule lacks", async () => {
      const id = await rule("cgst-17-5-vehicles");
      const answer = "ITC is blocked on cars costing more than ₹10 lakh.";
      const c = await run(
        "checks",
        { answer, asOf: D },
        claude({ split: asIs, judge: () => [{ claim: 1, verdict: "supported", rule: id, quote, reason: "r" }] }),
      );
      expect(c.claims[0]).toMatchObject({ verdict: "needs_review", reason: "The claim has a number that the rule does not mention." });
    });

    it("keeps what Claude leaves out, invents or skips from being lost", async () => {
      const c = await run(
        "checks",
        { answer: `${CAR} Cement attracts 28% GST. Exports are zero-rated.`, asOf: D },
        claude({
          split: () => ({
            claims: [
              { source: CAR, text: CAR.replace("five", "5") },
              { source: "This was never in the answer.", text: "Invented." },
              // A silent correction must not hide the mistake.
              { source: "Cement attracts 28% GST.", text: "Cement attracts 18% GST." },
            ],
            ignored: [],
          }),
        }),
      );
      expect(c.claims.map((x) => [x.text, x.verdict])).toEqual([
        [CAR.replace("five", "5"), "needs_review"],
        ["Cement attracts 28% GST.", "contradicted"],
        ["Exports are zero-rated.", "needs_review"],
      ]);
    });

    it("answers a question only in sentences that rest on a quoted rule", async () => {
      const id = await rule("rule-61");
      const good = {
        text: "A monthly filer must file GSTR-3B by the 20th of the next month.",
        rule: id,
        quote: "must file GSTR-3B by the 20th of the next month",
      };
      const c = await run(
        "questions",
        { question: "When is GSTR-3B due?", asOf: D },
        claude({
          answer: () => [
            good,
            { ...good, text: "GSTR-3B is due on the 25th of the next month." },
            { ...good, quote: "by the 25th of the next month" },
          ],
        }),
      );
      expect(c.claims.map((x) => x.verdict)).toEqual(["supported", "needs_review", "needs_review"]);
      expect(c.claims[0]).toMatchObject({ madeBy: "claude", ruleId: id, quote: good.quote });
      const silent = await run("questions", { question: "When is GSTR-3B due?", asOf: D }, claude({}));
      expect(silent.claims[0]).toMatchObject({ verdict: "needs_review", reason: "The closest rules do not answer this question." });
    });

    it("retries a busy model, then falls back to the figures", async () => {
      const { id } = (await send("POST", "/v1/checks", { answer: `Cement attracts 28% GST. ${CAR}`, asOf: D })).json() as { id: number };
      const status = async () => ((await get(`/v1/checks/${id}`)).json() as CheckView).status;
      await work(failing(true));
      await work(failing(true));
      expect(await status()).toBe("queued");
      await work(failing(true));
      const c = (await get(`/v1/checks/${id}`)).json() as CheckView;
      expect([c.status, ...c.claims.map((x) => x.verdict)]).toEqual(["done", "contradicted", "needs_review"]);
      expect((await run("checks", { answer: CAR, asOf: D }, failing(false))).claims[0]!.verdict).toBe("needs_review");
    });

    it("hands a check back at shutdown, and stores the result of only one worker", async () => {
      const stop = new AbortController();
      stop.abort();
      const { id } = (await send("POST", "/v1/checks", { answer: CAR, asOf: D })).json() as { id: number };
      await work(failing(true), stop.signal);
      const repo = new CheckRepository(pool);
      const [first] = await repo.claim(1, 0);
      const [second] = await repo.claim(1, 60_000);
      expect([first!.id, second!.id]).toEqual([id, id]);
      const claim: NewClaim = { text: "x", verdict: "needs_review", madeBy: "none", ruleId: null, quote: null, reason: "r", passages: [] };
      const stored = await Promise.all([repo.finish(first!, [claim]), repo.finish(second!, [claim]), repo.finish(second!, [claim])]);
      expect(stored[0]).toBe(false);
      expect(stored.filter(Boolean)).toHaveLength(1);
      expect(((await get(`/v1/checks/${id}`)).json() as CheckView).claims).toHaveLength(1);
    });
  });

  describe("review", () => {
    const answer = "You can claim ITC on your own office building.";
    const open = async () => {
      await run("checks", { answer, asOf: D });
      return (await queue()).claims[0]!;
    };

    it("records each decision with its rule and quote, and the newest one counts", async () => {
      const claim = await open();
      const ruleId = await rule("cgst-17-5-property");
      const quote = "Input tax credit is not available on works contracts, goods or services used to build immovable property";
      const decide = (b: object) => send("POST", `/v1/claims/${claim.id}/reviews`, { reviewer: "A. Reviewer", ...b });
      const first = await decide({ verdict: "contradicted", ruleId, quote, note: "Blocked, client PAN ABCDE1234F" });
      expect(first.statusCode).toBe(201);
      expect((first.json() as Claim).reviews[0]).toMatchObject({
        reviewer: "A. Reviewer",
        verdict: "contradicted",
        ruleId,
        quote,
        note: "Blocked, client PAN [PAN]",
      });
      expect((await queue()).total).toBe(0);
      await decide({ verdict: "not_supported" });
      const done = await queue("reviewed");
      expect(done.claims[0]!.reviews.map((r) => r.verdict)).toEqual(["not_supported", "contradicted"]);
      expect(done.claims[0]!.verdict).toBe("needs_review"); // what the tool said first is kept
      const list = (await get("/v1/checks")).json() as { checks: { counts: object }[] };
      expect(list.checks[0]!.counts).toEqual({ supported: 0, contradicted: 0, not_supported: 1, needs_review: 0 });
    });

    it("lets a person override a verdict that was already made", async () => {
      const c = await run("checks", { answer: "Cement attracts 18% GST.", asOf: D });
      const res = await send("POST", `/v1/claims/${c.claims[0]!.id}/reviews`, {
        reviewer: "Lead",
        verdict: "not_supported",
        note: "Needs the HSN code",
      });
      expect(res.statusCode).toBe(201);
      expect((await queue("reviewed")).claims[0]).toMatchObject({ verdict: "supported", reviews: [{ verdict: "not_supported" }] });
    });

    it("refuses a decision without a real rule and a real quote", async () => {
      const claim = await open();
      const ruleId = await rule("rate-cement");
      const old = await rule("rate-cement", "2025-08-01");
      const quote = "Cement is taxed at 18% GST";
      const decide = async (b: object) => {
        const r = await send("POST", `/v1/claims/${claim.id}/reviews`, { reviewer: "Lead", ...b });
        return [r.statusCode, (r.json() as { error: string }).error];
      };
      expect(await decide({ verdict: "supported" })).toEqual([400, "Invalid request"]);
      expect(await decide({ verdict: "needs_review" })).toEqual([400, "Invalid request"]);
      expect(await decide({ verdict: "supported", ruleId, quote: "Cement is taxed at 5% GST" })).toEqual([
        400,
        "The quote must be copied word for word from the rule",
      ]);
      expect(await decide({ verdict: "supported", ruleId: old, quote: "Cement is taxed at 28% GST" })).toEqual([
        400,
        "This rule was not in force on 2026-12-19",
      ]);
      expect(await decide({ verdict: "supported", ruleId: 999_999, quote })).toEqual([400, "There is no such rule"]);
      expect((await queue()).total).toBe(1);
    });

    it("needs a written answer before a question counts as answered", async () => {
      await run("questions", { question: "When is GSTR-3B due?", asOf: D });
      const claim = (await queue()).claims[0]!;
      const body = {
        reviewer: "Lead",
        verdict: "supported",
        ruleId: await rule("rule-61"),
        quote: "must file GSTR-3B by the 20th of the next month",
      };
      expect((await send("POST", `/v1/claims/${claim.id}/reviews`, body)).json()).toEqual({ error: "Write the answer in the note" });
      expect((await send("POST", `/v1/claims/${claim.id}/reviews`, { ...body, note: "By the 20th." })).statusCode).toBe(201);
    });
  });

  describe("rules", () => {
    it("searches, and shows every version of a rule", async () => {
      const found = (await get(`/v1/rules?q=blocked%20credit%20car&asOf=${D}`)).json() as { rules: RuleView[]; total: number };
      expect(found.rules[0]!.ref).toBe("CGST Act, section 17(5)(a)");
      const id = await rule("e-invoice");
      const { versions } = (await get(`/v1/rules/${id}`)).json() as { versions: RuleView[] };
      expect(versions.map((v) => v.from)).toEqual(["2023-08-01", "2022-10-01", "2022-04-01", "2021-04-01"]);
      const all = (await get(`/v1/rules?asOf=${D}&limit=100`)).json() as { rules: RuleView[]; total: number };
      expect(all.total).toBe(all.rules.length);
      expect(all.rules.every((r) => r.from <= D && (r.to === null || r.to >= D))).toBe(true);
      expect(((await get("/v1/rules?q=%27%20%26%20!%3A*")).json() as { total: number }).total).toBe(0);
    });

    it("closes one version and opens the next in one load, and refuses two versions for one day", async () => {
      const r = {
        key: "test-load",
        kind: "circular" as const,
        ref: "Circular 1",
        title: "Test",
        text: "The fee is ₹100.",
        url: "https://example.gov.in/1",
        keywords: "",
        facts: [],
      };
      const load = (...versions: { from: string; to: string | null }[]) =>
        rules.load({ checkedOn: D, rules: versions.map((v) => ({ ...r, ...v })) });
      expect(await load({ from: "2024-01-01", to: null })).toEqual({ added: 1, updated: 0 });
      expect(await load({ from: "2025-01-01", to: null }, { from: "2024-01-01", to: "2024-12-31" })).toEqual({ added: 1, updated: 1 });
      await expect(load({ from: "2026-01-01", to: null })).rejects.toThrow(/exclusion constraint/);
      expect((await pool.query("SELECT 1 FROM rules WHERE key = 'test-load'")).rowCount).toBe(2);
      await pool.query("DELETE FROM rules WHERE key = 'test-load'");
    });
  });

  describe("the API", () => {
    it("needs a valid key everywhere", async () => {
      for (const url of ["/v1/checks", "/v1/checks/1", "/v1/queue", "/v1/rules", "/v1/rules/1"]) {
        expect((await inject(app, url)).statusCode, url).toBe(401);
        expect((await get(url, "gst_wrong")).statusCode, url).toBe(401);
      }
      for (const url of ["/v1/checks", "/v1/questions", "/v1/claims/1/reviews"])
        expect((await inject(app, { method: "POST", url, payload: {} })).statusCode, url).toBe(401);
      expect((await inject(app, { method: "DELETE", url: "/v1/checks/1" })).statusCode).toBe(401);
      await pool.query("UPDATE api_keys SET revoked_at = now() WHERE name = 'team'");
      expect((await get("/v1/checks")).statusCode).toBe(401);
    });

    it("keeps teams apart", async () => {
      const c = await run("checks", { answer: "Exports are zero-rated.", asOf: D });
      expect((await get(`/v1/checks/${c.id}`, otherKey)).statusCode).toBe(404);
      expect((await send("DELETE", `/v1/checks/${c.id}`, {}, otherKey)).statusCode).toBe(404);
      expect(
        (await send("POST", `/v1/claims/${c.claims[0]!.id}/reviews`, { reviewer: "Eve", verdict: "not_supported" }, otherKey)).statusCode,
      ).toBe(404);
      expect((await queue("open", otherKey)).total).toBe(0);
      expect(((await get("/v1/checks", otherKey)).json() as { total: number }).total).toBe(0);
      expect((await queue()).total).toBe(1);
    });

    it("refuses bad input with a message that helps", async () => {
      const post = async (path: string, body: object) => (await send("POST", path, body)).statusCode;
      expect(await post("/v1/checks", {})).toBe(400);
      expect(await post("/v1/checks", { answer: "x".repeat(10_001) })).toBe(400);
      expect(await post("/v1/checks", { answer: "Cement is 18%.", asOf: "2016-01-01" })).toBe(400);
      expect(await post("/v1/checks", { answer: "Cement is 18%.", asOf: "soon" })).toBe(400);
      expect(await post("/v1/checks", { answer: "Cement \0 is 18%." })).toBe(400);
      expect((await send("POST", "/v1/checks", { answer: "123 456" })).json()).toEqual({ error: "The answer has no sentence to check" });
      expect(((await send("POST", "/v1/checks", { answer: "Cement is taxed. ".repeat(41) })).json() as { error: string }).error).toMatch(
        /41 sentences/,
      );
      expect((await get("/v1/checks/abc")).statusCode).toBe(400);
      expect((await get("/v1/checks?limit=1000")).statusCode).toBe(400);
      expect(
        (
          await inject(app, {
            method: "POST",
            url: "/v1/checks",
            headers: { ...auth(key), "content-type": "application/json" },
            payload: "{",
          })
        ).json(),
      ).toEqual({ error: "Invalid JSON body" });
      expect(await post("/v1/checks", { answer: "x".repeat(60_000) })).toBe(413);
      expect((await get("/nope")).statusCode).toBe(404);
    });

    it("creates one check for a retried request", async () => {
      const headers = { "idempotency-key": "retry-0001" };
      const body = { answer: "Cement is 18%.", asOf: D };
      const [a, b] = [await send("POST", "/v1/checks", body, key, headers), await send("POST", "/v1/checks", body, key, headers)];
      expect(b.json()).toEqual(a.json());
      expect((await send("POST", "/v1/checks", { ...body, answer: "Cement is 28%." }, key, headers)).statusCode).toBe(422);
      expect((await send("POST", "/v1/checks", body, otherKey, headers)).json()).not.toEqual(a.json());
      expect(((await get("/v1/checks")).json() as { total: number }).total).toBe(1);
    });

    it("does not store identifiers, and deletes a check for good", async () => {
      const c = await run("checks", {
        question: "For GSTIN 27ABCDE1234F1Z5?",
        answer: "Call +91 98765 43210 or write to a@b.example about PAN ABCDE1234F.",
        asOf: D,
      });
      expect(c.question).toBe("For GSTIN [GSTIN]?");
      expect(c.answer).toBe("Call [phone] or write to [email] about PAN [PAN].");
      expect((await send("DELETE", `/v1/checks/${c.id}`)).statusCode).toBe(204);
      expect((await get(`/v1/checks/${c.id}`)).statusCode).toBe(404);
      expect((await queue()).total).toBe(0);
    });

    it("limits new checks per key, and tells browsers nothing without an allowlist", async () => {
      const strict = buildApp({ config: { ...config, CHECK_RATE_LIMIT_PER_MINUTE: 2, CORS_ORIGINS: ["https://ok.example"] }, pool });
      const post = (k: string) =>
        inject(strict, { method: "POST", url: "/v1/questions", headers: auth(k), payload: { question: "GST on cement?" } });
      expect([(await post(key)).statusCode, (await post(key)).statusCode, (await post(key)).statusCode]).toEqual([202, 202, 429]);
      expect((await post(otherKey)).statusCode).toBe(202);
      const cors = async (a: typeof app, origin: string) =>
        (await inject(a, { url: "/healthz", headers: { origin } })).headers["access-control-allow-origin"];
      expect([
        await cors(strict, "https://ok.example"),
        await cors(strict, "https://evil.example"),
        await cors(app, "https://ok.example"),
      ]).toEqual(["https://ok.example", undefined, undefined]);
    });

    it("reports health, fails readiness while draining or without its database, and hides what went wrong", async () => {
      expect((await inject(app, "/readyz")).statusCode).toBe(200);
      const draining = buildApp({ config, pool, isShuttingDown: () => true });
      expect([(await inject(draining, "/healthz")).statusCode, (await inject(draining, "/readyz")).statusCode]).toEqual([200, 503]);
      const dead = new pg.Pool({ connectionString: "postgres://u:p@127.0.0.1:1/none", connectionTimeoutMillis: 500 });
      const broken = buildApp({ config, pool: dead });
      expect((await inject(broken, "/readyz")).statusCode).toBe(503);
      const res = await inject(broken, { url: "/v1/checks", headers: auth(key) });
      expect([res.statusCode, res.json()]).toEqual([500, { error: "Internal Server Error" }]);
      expect((await inject(broken, "/metrics")).body).toContain('dependency_up{dependency="postgres"} 0');
      await dead.end();
      const echoed = await inject(app, { url: "/healthz", headers: { "x-request-id": "abc-123" } });
      expect(echoed.headers["x-request-id"]).toBe("abc-123");
    });
  });
});
