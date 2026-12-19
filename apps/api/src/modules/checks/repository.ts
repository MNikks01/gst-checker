import type pg from "pg";
import type { PageQuery } from "../../lib/params.js";
import { transaction } from "../../lib/tx.js";

export type Kind = "answer" | "question";
export type Verdict = "supported" | "contradicted" | "not_supported" | "needs_review";
export type Decision = Exclude<Verdict, "needs_review">;

export interface CheckJob {
  id: number;
  apiKeyId: number;
  kind: Kind;
  question: string | null;
  answer: string | null;
  asOf: string;
  attempts: number;
}
export interface NewClaim {
  text: string;
  verdict: Verdict;
  madeBy: "figures" | "claude" | "none";
  ruleId: number | null;
  quote: string | null;
  reason: string;
  passages: number[];
}
export interface Review {
  reviewer: string;
  verdict: Decision;
  ruleId: number | null;
  quote: string | null;
  note: string | null;
  at: string;
}
export interface Claim extends NewClaim {
  id: number;
  checkId: number;
  kind: Kind;
  question: string | null;
  asOf: string;
  /** Newest first; the first one counts. */
  reviews: Review[];
}
export interface CheckSummary {
  id: number;
  kind: Kind;
  question: string | null;
  excerpt: string | null;
  asOf: string;
  status: "queued" | "done";
  createdAt: string;
  /** Claims by the verdict that counts now: the last reviewer's, or else the first one. */
  counts: Record<Verdict, number>;
}

interface ClaimRow {
  id: string;
  check_id: string;
  kind: Kind;
  question: string | null;
  as_of: string;
  text: string;
  verdict: Verdict;
  made_by: NewClaim["madeBy"];
  rule_id: string | null;
  quote: string | null;
  reason: string;
  passages: string[];
  reviews: Review[];
}
const CLAIM = `SELECT c.id, c.check_id, k.kind, k.question, k.as_of::text AS as_of, c.text, c.verdict, c.made_by, c.rule_id, c.quote, c.reason, c.passages,
    COALESCE((SELECT jsonb_agg(jsonb_build_object('reviewer', r.reviewer, 'verdict', r.verdict, 'ruleId', r.rule_id, 'quote', r.quote,
      'note', r.note, 'at', r.created_at) ORDER BY r.id DESC) FROM reviews r WHERE r.claim_id = c.id), '[]') AS reviews
  FROM claims c JOIN checks k ON k.id = c.check_id`;
const toClaim = (r: ClaimRow): Claim => ({
  id: Number(r.id),
  checkId: Number(r.check_id),
  kind: r.kind,
  question: r.question,
  asOf: r.as_of,
  text: r.text,
  verdict: r.verdict,
  madeBy: r.made_by,
  ruleId: r.rule_id === null ? null : Number(r.rule_id),
  quote: r.quote,
  reason: r.reason,
  passages: r.passages.map(Number),
  reviews: r.reviews,
});

interface CheckRow {
  id: string;
  kind: Kind;
  question: string | null;
  answer: string | null;
  as_of: string;
  status: "queued" | "done";
  created_at: Date;
}

export class CheckRepository {
  constructor(private readonly pool: pg.Pool) {}

  async create(apiKeyId: number, c: { kind: Kind; question: string | null; answer: string | null; asOf: string }): Promise<number> {
    const { rows } = await this.pool.query<{ id: string }>(
      "INSERT INTO checks (api_key_id, kind, question, answer, as_of) VALUES ($1, $2, $3, $4, $5) RETURNING id",
      [apiKeyId, c.kind, c.question, c.answer, c.asOf],
    );
    return Number(rows[0]!.id);
  }

  async claim(limit: number, leaseMs: number): Promise<CheckJob[]> {
    const { rows } = await this.pool.query<CheckRow & { api_key_id: string; attempts: number }>(
      `WITH due AS (
         SELECT id FROM checks WHERE status = 'queued' AND run_after <= now() ORDER BY run_after LIMIT $1 FOR UPDATE SKIP LOCKED
       )
       UPDATE checks c SET run_after = now() + make_interval(secs => $2::float8 / 1000), attempts = c.attempts + 1
       FROM due WHERE c.id = due.id
       RETURNING c.id, c.api_key_id, c.kind, c.question, c.answer, c.as_of::text AS as_of, c.status, c.created_at, c.attempts`,
      [limit, leaseMs],
    );
    return rows.map((r) => ({
      id: Number(r.id),
      apiKeyId: Number(r.api_key_id),
      kind: r.kind,
      question: r.question,
      answer: r.answer,
      asOf: r.as_of,
      attempts: r.attempts,
    }));
  }

  /** Stores the outcome once. A worker that lost its lease, or whose check was deleted, changes nothing and gets false. */
  async finish(job: CheckJob, claims: NewClaim[]): Promise<boolean> {
    return transaction(this.pool, async (db) => {
      const { rowCount } = await db.query(
        "UPDATE checks SET status = 'done', finished_at = now() WHERE id = $1 AND status = 'queued' AND attempts = $2",
        [job.id, job.attempts],
      );
      if (!rowCount) return false;
      for (const [position, c] of claims.entries())
        await db.query(
          `INSERT INTO claims (check_id, api_key_id, position, text, verdict, made_by, rule_id, quote, reason, passages)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
          [job.id, job.apiKeyId, position, c.text, c.verdict, c.madeBy, c.ruleId, c.quote, c.reason, c.passages],
        );
      return true;
    });
  }

  async retry(job: CheckJob, inMs: number): Promise<void> {
    await this.pool.query(
      "UPDATE checks SET run_after = now() + make_interval(secs => $3::float8 / 1000) WHERE id = $1 AND status = 'queued' AND attempts = $2",
      [job.id, job.attempts, inMs],
    );
  }

  async backlog(): Promise<{ checks: number; review: number }> {
    const { rows } = await this.pool.query<{ checks: number; review: number }>(
      `SELECT (SELECT count(*) FROM checks WHERE status = 'queued' AND run_after <= now())::int AS checks,
              (SELECT count(*) FROM claims WHERE verdict = 'needs_review' AND reviewed_at IS NULL)::int AS review`,
    );
    return rows[0]!;
  }

  async list(apiKeyId: number, page: PageQuery): Promise<{ checks: CheckSummary[]; total: number }> {
    const { rows } = await this.pool.query<Omit<CheckRow, "answer"> & { excerpt: string | null; counts: Partial<Record<Verdict, number>> }>(
      `SELECT k.id, k.kind, k.question, left(k.answer, 160) AS excerpt, k.as_of::text AS as_of, k.status, k.created_at,
         COALESCE((SELECT jsonb_object_agg(verdict, n) FROM (
           SELECT COALESCE(r.verdict, c.verdict) AS verdict, count(*) AS n FROM claims c
           LEFT JOIN LATERAL (SELECT verdict FROM reviews WHERE claim_id = c.id ORDER BY id DESC LIMIT 1) r ON true
           WHERE c.check_id = k.id GROUP BY 1) v), '{}') AS counts
       FROM checks k WHERE k.api_key_id = $1 ORDER BY k.id DESC LIMIT $2 OFFSET $3`,
      [apiKeyId, page.limit, page.offset],
    );
    const total = await this.pool.query<{ n: number }>("SELECT count(*)::int AS n FROM checks WHERE api_key_id = $1", [apiKeyId]);
    return {
      checks: rows.map((r) => ({
        id: Number(r.id),
        kind: r.kind,
        question: r.question,
        excerpt: r.excerpt,
        asOf: r.as_of,
        status: r.status,
        createdAt: r.created_at.toISOString(),
        counts: { supported: 0, contradicted: 0, not_supported: 0, needs_review: 0, ...r.counts },
      })),
      total: total.rows[0]!.n,
    };
  }

  async get(apiKeyId: number, id: number) {
    const { rows } = await this.pool.query<CheckRow>(
      "SELECT id, kind, question, answer, as_of::text AS as_of, status, created_at FROM checks WHERE id = $1 AND api_key_id = $2",
      [id, apiKeyId],
    );
    const r = rows[0];
    if (!r) return undefined;
    const claims = await this.pool.query<ClaimRow>(`${CLAIM} WHERE c.check_id = $1 ORDER BY c.position`, [id]);
    return {
      id,
      kind: r.kind,
      question: r.question,
      answer: r.answer,
      asOf: r.as_of,
      status: r.status,
      createdAt: r.created_at.toISOString(),
      claims: claims.rows.map(toClaim),
    };
  }

  async remove(apiKeyId: number, id: number): Promise<boolean> {
    const { rowCount } = await this.pool.query("DELETE FROM checks WHERE id = $1 AND api_key_id = $2", [id, apiKeyId]);
    return Boolean(rowCount);
  }

  async getClaim(apiKeyId: number, id: number): Promise<Claim | undefined> {
    const { rows } = await this.pool.query<ClaimRow>(`${CLAIM} WHERE c.id = $1 AND c.api_key_id = $2`, [id, apiKeyId]);
    return rows[0] && toClaim(rows[0]);
  }

  /** Claims nobody could decide, oldest first; or the ones a person has decided, newest first. */
  async queue(apiKeyId: number, state: "open" | "reviewed", page: PageQuery): Promise<{ claims: Claim[]; total: number }> {
    const where =
      state === "open"
        ? "c.api_key_id = $1 AND c.verdict = 'needs_review' AND c.reviewed_at IS NULL"
        : "c.api_key_id = $1 AND c.reviewed_at IS NOT NULL";
    const order = state === "open" ? "c.id" : "c.reviewed_at DESC, c.id DESC";
    const [claims, total] = await Promise.all([
      this.pool.query<ClaimRow>(`${CLAIM} WHERE ${where} ORDER BY ${order} LIMIT $2 OFFSET $3`, [apiKeyId, page.limit, page.offset]),
      this.pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM claims c WHERE ${where}`, [apiKeyId]),
    ]);
    return { claims: claims.rows.map(toClaim), total: total.rows[0]!.n };
  }

  async review(claimId: number, r: Omit<Review, "at">): Promise<void> {
    await transaction(this.pool, async (db) => {
      await db.query("UPDATE claims SET reviewed_at = now() WHERE id = $1", [claimId]);
      await db.query("INSERT INTO reviews (claim_id, reviewer, verdict, rule_id, quote, note) VALUES ($1, $2, $3, $4, $5, $6)", [
        claimId,
        r.reviewer,
        r.verdict,
        r.ruleId,
        r.quote,
        r.note,
      ]);
    });
  }
}
