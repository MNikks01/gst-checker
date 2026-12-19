import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import pino from "pino";
import { z } from "zod";
import { loadConfig } from "./config.js";
import { createMetrics } from "./lib/metrics.js";
import { createPool } from "./lib/pool.js";
import type { CheckJob, NewClaim } from "./modules/checks/repository.js";
import { runCheck } from "./modules/checks/run.js";
import { ClaudeLlm, noLlm, type Llm } from "./modules/llm/claude.js";
import { RuleRepository } from "./modules/rules/repository.js";

const Cases = z.object({
  claims: z.array(
    z.object({
      claim: z.string(),
      expect: z.enum(["supported", "contradicted", "not_supported"]),
      rule: z.string().nullable(),
      asOf: z.iso.date(),
    }),
  ),
  questions: z.array(z.object({ question: z.string(), rule: z.string(), asOf: z.iso.date() })),
});
export const readCases = () => Cases.parse(JSON.parse(readFileSync(new URL("../eval/cases.json", import.meta.url), "utf8")));

/** Runs the labelled cases through the same code as the worker. Leaving a claim for a person is not an error; a wrong verdict is. */
export async function evaluate(rules: RuleRepository, llm: Llm) {
  const { claims, questions } = readCases();
  const keyOf = new Map<number, string>();
  const wrong: string[] = [];
  const open: string[] = [];
  let right = 0;
  for (const [n, c] of claims.entries()) {
    let found: NewClaim[] = [];
    const job: CheckJob = { id: n, apiKeyId: 0, kind: "answer", question: null, answer: c.claim, asOf: c.asOf, attempts: 1 };
    await runCheck(job, {
      repo: {
        finish: (_job, result) => Promise.resolve(Boolean((found = result))),
        retry: () => Promise.reject(new Error("Claude did not answer")),
      },
      rules,
      llm,
      metrics: createMetrics(),
      log: { warn: (o, m) => console.error(m, o) },
      maxAttempts: 1,
    });
    const got = found[0]!;
    for (const r of await rules.byIds([...got.passages, ...(got.ruleId ? [got.ruleId] : [])])) keyOf.set(r.id, r.key);
    const line = `${c.claim} (${c.asOf}): expected ${c.expect}, got ${got.verdict}`;
    if (got.verdict === "needs_review") open.push(c.claim);
    else if (found.length === 1 && got.verdict === c.expect && (got.ruleId === null || keyOf.get(got.ruleId) === c.rule)) right++;
    else wrong.push(line);
  }
  const missed: string[] = [];
  let first = 0;
  for (const q of questions) {
    const at = (await rules.search(q.question, q.asOf, 4)).findIndex((r) => r.key === q.rule);
    if (at === 0) first++;
    if (at < 0) missed.push(q.question);
  }
  return { claims: claims.length, right, wrong, open, questions: questions.length, first, missed };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const config = loadConfig();
  const pool = createPool(config, pino({ level: config.LOG_LEVEL }), "gst-checker-eval");
  try {
    const llm = config.ANTHROPIC_API_KEY ? new ClaudeLlm(config.ANTHROPIC_API_KEY, config.MODEL, config.LLM_TIMEOUT_MS) : noLlm;
    const r = await evaluate(new RuleRepository(pool), llm);
    console.log(
      `Claims (${llm.enabled ? `figures and ${config.MODEL}` : "figures only, no model"}): ${r.right} right, ${r.wrong.length} wrong, ${r.open.length} left for a person, of ${r.claims}`,
    );
    for (const w of r.wrong) console.log(`  wrong: ${w}`);
    for (const o of r.open) console.log(`  left: ${o}`);
    console.log(
      `Questions: the right rule is first for ${r.first} and in the top 4 for ${r.questions - r.missed.length}, of ${r.questions}`,
    );
    for (const m of r.missed) console.log(`  missed: ${m}`);
    if (r.wrong.length) process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
