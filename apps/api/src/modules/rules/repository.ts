import type pg from "pg";
import { transaction } from "../../lib/tx.js";
import type { PageQuery } from "../../lib/params.js";
import { Facts, type Corpus, type Rule } from "./rule.js";

interface RuleRow {
  id: string;
  key: string;
  kind: string;
  ref: string;
  title: string;
  text: string;
  url: string;
  keywords: string;
  facts: unknown;
  from_date: string;
  to_date: string | null;
  checked_on: string;
}
const COLUMNS =
  "id, key, kind, ref, title, text, url, keywords, facts, from_date::text AS from_date, to_date::text AS to_date, checked_on::text AS checked_on";

const toRule = (r: RuleRow): Rule => ({
  id: Number(r.id),
  key: r.key,
  kind: r.kind,
  ref: r.ref,
  title: r.title,
  text: r.text,
  url: r.url,
  keywords: r.keywords,
  facts: Facts.parse(r.facts),
  from: r.from_date,
  to: r.to_date,
  checkedOn: r.checked_on,
});

// Any word of the query may match, and the best match comes first. Words that are in nearly every rule say nothing.
const QUERY = `SELECT string_agg(quote_literal(l), ' | ')::tsquery AS q
  FROM unnest(tsvector_to_array(to_tsvector('english', $1))) l WHERE l <> ALL ('{gst,tax,india,rate,rule}')`;

export class RuleRepository {
  constructor(private readonly pool: pg.Pool) {}

  /** Adds or updates rules by key and start date. Returns how many of each. One bad rule undoes the whole load. */
  async load(corpus: Corpus): Promise<{ added: number; updated: number }> {
    return transaction(this.pool, async (db) => {
      let added = 0;
      for (const r of corpus.rules) {
        const { rows } = await db.query<{ added: boolean }>(
          `INSERT INTO rules (key, kind, ref, title, text, url, keywords, facts, from_date, to_date, checked_on)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
           ON CONFLICT (key, from_date) DO UPDATE SET kind = EXCLUDED.kind, ref = EXCLUDED.ref, title = EXCLUDED.title, text = EXCLUDED.text,
             url = EXCLUDED.url, keywords = EXCLUDED.keywords, facts = EXCLUDED.facts, to_date = EXCLUDED.to_date, checked_on = EXCLUDED.checked_on
           RETURNING xmax = 0 AS added`,
          [r.key, r.kind, r.ref, r.title, r.text, r.url, r.keywords, JSON.stringify(r.facts), r.from, r.to, corpus.checkedOn],
        );
        if (rows[0]!.added) added++;
      }
      return { added, updated: corpus.rules.length - added };
    });
  }

  async isEmpty(): Promise<boolean> {
    const { rows } = await this.pool.query<{ empty: boolean }>("SELECT NOT EXISTS (SELECT 1 FROM rules) AS empty");
    return rows[0]!.empty;
  }

  /** Every version of every rule that has a figure to check. */
  async withFacts(): Promise<Rule[]> {
    const { rows } = await this.pool.query<RuleRow>(`SELECT ${COLUMNS} FROM rules WHERE facts <> '[]' ORDER BY key, from_date`);
    return rows.map(toRule);
  }

  async search(query: string, on: string, limit: number): Promise<Rule[]> {
    const { rows } = await this.pool.query<RuleRow>(
      `WITH query AS (${QUERY})
       SELECT ${COLUMNS} FROM rules, query WHERE search @@ q AND daterange(from_date, to_date, '[]') @> $2::date
       ORDER BY ts_rank(search, q) DESC, id LIMIT $3`,
      [query, on, limit],
    );
    return rows.map(toRule);
  }

  /** Rules in force on a date, the best match first, or by reference when there is no query. */
  async list(query: string | undefined, on: string, page: PageQuery): Promise<{ rules: Rule[]; total: number }> {
    const { rows } = await this.pool.query<RuleRow & { total: number }>(
      `WITH query AS (${QUERY})
       SELECT ${COLUMNS}, count(*) OVER ()::int AS total FROM rules, query
       WHERE ($1 = '' OR search @@ q) AND daterange(from_date, to_date, '[]') @> $2::date
       ORDER BY CASE WHEN $1 <> '' THEN ts_rank(search, q) END DESC NULLS LAST, title, id LIMIT $3 OFFSET $4`,
      [query ?? "", on, page.limit, page.offset],
    );
    return { rules: rows.map(toRule), total: rows[0]?.total ?? 0 };
  }

  async byIds(ids: number[]): Promise<Rule[]> {
    if (ids.length === 0) return [];
    const { rows } = await this.pool.query<RuleRow>(`SELECT ${COLUMNS} FROM rules WHERE id = ANY ($1)`, [ids]);
    return rows.map(toRule);
  }

  /** A rule and the other versions of it, newest first. */
  async versions(id: number): Promise<Rule[]> {
    const { rows } = await this.pool.query<RuleRow>(
      `SELECT ${COLUMNS} FROM rules WHERE key = (SELECT key FROM rules WHERE id = $1) ORDER BY from_date DESC`,
      [id],
    );
    return rows.map(toRule);
  }
}
