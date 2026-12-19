import type { RuleRepository } from "../rules/repository.js";
import { viewRule, type RuleView } from "../rules/routes.js";
import { inForce } from "../rules/rule.js";
import type { PageQuery } from "../../lib/params.js";
import type { CheckRepository, Claim, Review } from "./repository.js";
import { isQuoted, redact, sentences } from "./text.js";

export const MAX_SENTENCES = 40;

/** A request that cannot be done as asked; the message is safe to show. */
export class RequestError extends Error {
  readonly expose = true;
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

export class CheckService {
  constructor(
    private readonly checks: CheckRepository,
    private readonly rules: RuleRepository,
  ) {}

  create(apiKeyId: number, c: { question?: string | undefined; answer?: string | undefined; asOf: string }): Promise<number> {
    if (c.answer !== undefined) {
      const n = sentences(c.answer).length;
      if (n === 0) throw new RequestError("The answer has no sentence to check");
      if (n > MAX_SENTENCES) throw new RequestError(`The answer has ${n} sentences. Check at most ${MAX_SENTENCES} at a time`);
    }
    return this.checks.create(apiKeyId, {
      kind: c.answer === undefined ? "question" : "answer",
      question: c.question ? redact(c.question) : null,
      answer: c.answer === undefined ? null : redact(c.answer),
      asOf: c.asOf,
    });
  }

  async get(apiKeyId: number, id: number) {
    const check = await this.checks.get(apiKeyId, id);
    return check && { ...check, rules: await this.cited(check.claims) };
  }

  async queue(apiKeyId: number, state: "open" | "reviewed", page: PageQuery) {
    const { claims, total } = await this.checks.queue(apiKeyId, state, page);
    return { claims, total, rules: await this.cited(claims) };
  }

  async review(apiKeyId: number, claimId: number, r: Omit<Review, "at">): Promise<Claim | undefined> {
    const claim = await this.checks.getClaim(apiKeyId, claimId);
    if (!claim) return undefined;
    if (r.ruleId !== null) {
      const [rule] = await this.rules.byIds([r.ruleId]);
      if (!rule) throw new RequestError("There is no such rule");
      if (!inForce(rule, claim.asOf)) throw new RequestError(`This rule was not in force on ${claim.asOf}`);
      if (r.quote === null || !isQuoted(r.quote, rule.text)) throw new RequestError("The quote must be copied word for word from the rule");
    }
    // A question has no answer until the reviewer writes one.
    if (claim.kind === "question" && claim.madeBy === "none" && claim.text === claim.question && r.verdict !== "not_supported" && !r.note)
      throw new RequestError("Write the answer in the note");
    await this.checks.review(claimId, { ...r, note: r.note && redact(r.note) });
    return this.checks.getClaim(apiKeyId, claimId);
  }

  private async cited(claims: Claim[]): Promise<RuleView[]> {
    const ids = claims.flatMap((c) => [
      ...(c.ruleId ? [c.ruleId] : []),
      ...c.passages,
      ...c.reviews.flatMap((r) => (r.ruleId ? [r.ruleId] : [])),
    ]);
    return (await this.rules.byIds([...new Set(ids)])).map(viewRule);
  }
}
