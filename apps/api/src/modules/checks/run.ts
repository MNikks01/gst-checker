import type { Metrics } from "../../lib/metrics.js";
import { backoffMs } from "../../lib/retry.js";
import { LlmError, type Llm } from "../llm/claude.js";
import type { RuleRepository } from "../rules/repository.js";
import { inForce, type Rule } from "../rules/rule.js";
import { checkFigures, figuresIn } from "./figures.js";
import type { CheckJob, CheckRepository, NewClaim } from "./repository.js";
import { isQuoted, norm, sentences } from "./text.js";

export interface RunDeps {
  repo: Pick<CheckRepository, "finish" | "retry">;
  rules: Pick<RuleRepository, "search" | "withFacts">;
  llm: Llm;
  metrics: Metrics;
  log: { warn(obj: object, msg: string): void };
  maxAttempts: number;
  random?: () => number;
  /** Aborted at shutdown. */
  signal?: AbortSignal;
}

const CLAIM_PASSAGES = 4;
const QUESTION_PASSAGES = 6;
const MAX_CLAIMS = 80;

const open = (text: string, reason: string, passages: Rule[]): NewClaim => ({
  text,
  verdict: "needs_review",
  madeBy: "none",
  ruleId: null,
  quote: null,
  reason,
  passages: passages.map((r) => r.id),
});

/** Runs one check and stores every claim with its verdict. What neither the figures nor Claude can settle is left for a person. */
export async function runCheck(job: CheckJob, d: RunDeps): Promise<void> {
  let claims: NewClaim[];
  try {
    claims = await decide(job, d, d.llm.enabled);
  } catch (err) {
    if (d.signal?.aborted) return d.repo.retry(job, 0);
    if (!(err instanceof LlmError)) throw err;
    if (err.retryable && job.attempts < d.maxAttempts) return d.repo.retry(job, backoffMs(job.attempts, d.random));
    d.log.warn({ err, checkId: job.id }, "Claude could not read a check; only the figures were checked");
    claims = await decide(job, d, false);
  }
  if (!(await d.repo.finish(job, claims))) return;
  d.metrics.checks.inc({ kind: job.kind });
  for (const c of claims) d.metrics.claims.inc({ verdict: c.verdict, by: c.madeBy });
}

async function decide(job: CheckJob, d: RunDeps, useLlm: boolean): Promise<NewClaim[]> {
  return job.kind === "question" ? answerQuestion(job, d, useLlm) : checkAnswer(job, d, useLlm);
}

async function call<T>(d: RunDeps, purpose: string, fn: () => Promise<T>): Promise<T> {
  try {
    const result = await d.metrics.track("anthropic", fn);
    d.metrics.llmCalls.inc({ purpose, status: "ok" });
    return result;
  } catch (err) {
    d.metrics.llmCalls.inc({ purpose, status: "failed" });
    throw err;
  }
}

/** Why a claim is still open when a verdict from Claude does not hold. Undefined when it does hold. */
function flaw(claim: string, verdict: string, rule: Rule | undefined, quote: string): string | undefined {
  if (!rule) return "Claude named a rule that was not given to it.";
  if (!isQuoted(quote, rule.text)) return "Claude's quote is not in the rule, so its verdict was thrown away.";
  if (verdict === "supported" && !figuresIn(claim, rule.text)) return "The claim has a number that the rule does not mention.";
  return undefined;
}

async function checkAnswer(job: CheckJob, d: RunDeps, useLlm: boolean): Promise<NewClaim[]> {
  const answer = job.answer ?? "";
  const texts = useLlm ? await split(answer, d) : sentences(answer);
  const facts = await d.rules.withFacts();
  const passages = await Promise.all(texts.map((t) => d.rules.search(t, job.asOf, CLAIM_PASSAGES)));
  const claims = texts.map((text, i): NewClaim | undefined => {
    const f = checkFigures(text, job.asOf, facts);
    return (
      f && {
        text,
        verdict: f.verdict,
        madeBy: "figures",
        ruleId: f.rule.id,
        quote: f.quote,
        reason: f.reason,
        passages: passages[i]!.map((r) => r.id),
      }
    );
  });
  const left = texts.flatMap((_, i) => (claims[i] ? [] : [i]));
  if (useLlm && left.length) {
    // Each rule once, whichever claims it was found for.
    const rules = [...new Map(left.flatMap((i) => passages[i]!).map((r) => [r.id, r])).values()];
    const { results } = rules.length
      ? await call(d, "judge", () =>
          d.llm.judge({ question: job.question, asOf: job.asOf, claims: left.map((i) => texts[i]!), rules }, d.signal),
        )
      : { results: [] };
    for (const [n, i] of left.entries()) {
      const r = results.find((x) => x.claim === n + 1);
      if (!r) continue;
      if (r.verdict === "not_supported") {
        claims[i] = { ...open(texts[i]!, r.reason, passages[i]!), verdict: "not_supported", madeBy: "claude" };
        continue;
      }
      const rule = rules.find((x) => x.id === r.rule);
      const wrong = flaw(texts[i]!, r.verdict, rule, r.quote);
      if (wrong) d.metrics.rejected.inc();
      claims[i] = wrong
        ? open(texts[i]!, wrong, passages[i]!)
        : { ...open(texts[i]!, r.reason, passages[i]!), verdict: r.verdict, madeBy: "claude", ruleId: rule!.id, quote: r.quote.trim() };
    }
  }
  return texts.map(
    (text, i) =>
      claims[i] ??
      open(
        text,
        passages[i]!.length ? "No figure here can be checked by itself." : "No rule in the collection is close to this.",
        passages[i]!,
      ),
  );
}

/** Claude's claims, kept honest: every sentence of the answer ends up in a claim or is named as making none. */
async function split(answer: string, d: RunDeps): Promise<string[]> {
  const own = sentences(answer);
  const parts = await call(d, "split", () => d.llm.split(answer, d.signal));
  const whole = norm(answer);
  const from = parts.claims.filter((c) => c.text.trim() && norm(c.source) && whole.includes(norm(c.source)));
  // A rewritten claim may not bring in a number; then its own words are used.
  const claims = from.map((c) => ({
    at: whole.indexOf(norm(c.source)),
    text: figuresIn(c.text, c.source) ? c.text.trim() : c.source.trim(),
  }));
  const covered = [...from.map((c) => norm(c.source)), ...parts.ignored.map(norm).filter(Boolean)];
  for (const s of own) {
    const n = norm(s);
    if (!covered.some((c) => c.includes(n) || n.includes(c))) claims.push({ at: whole.indexOf(n), text: s });
  }
  return claims.length > MAX_CLAIMS ? own : claims.sort((a, b) => a.at - b.at).map((c) => c.text);
}

async function answerQuestion(job: CheckJob, d: RunDeps, useLlm: boolean): Promise<NewClaim[]> {
  const question = job.question ?? "";
  const rules = await d.rules.search(question, job.asOf, QUESTION_PASSAGES);
  if (!rules.length) return [open(question, "No rule in the collection is close to this question.", [])];
  if (!useLlm) return [open(question, "No answer was written. The closest rules are listed for a person to answer from.", rules)];
  const { sentences: written } = await call(d, "answer", () => d.llm.answer({ question, asOf: job.asOf, rules }, d.signal));
  if (!written.length) return [open(question, "The closest rules do not answer this question.", rules)];
  const facts = await d.rules.withFacts();
  return written.map((s) => {
    const rule = rules.find((r) => r.id === s.rule && inForce(r, job.asOf));
    const figures = checkFigures(s.text, job.asOf, facts);
    const wrong = flaw(s.text, "supported", rule, s.quote) ?? (figures?.verdict === "contradicted" ? figures.reason : undefined);
    if (wrong) d.metrics.rejected.inc();
    return wrong
      ? open(s.text, wrong, rules)
      : {
          ...open(s.text, "Written from this rule.", rules),
          verdict: "supported",
          madeBy: "claude",
          ruleId: rule!.id,
          quote: s.quote.trim(),
        };
  });
}
