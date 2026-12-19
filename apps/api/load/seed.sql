-- Load-test data for one team: 20,000 checked answers with 100,000 claims, 10,000 of them open and 10,000 reviewed.
-- The rules must be loaded first. psql "$DATABASE_URL" -v key_id=<api_keys.id> -f apps/api/load/seed.sql
WITH c AS (
  INSERT INTO checks (api_key_id, kind, question, answer, as_of, status, finished_at, created_at)
  SELECT :key_id, 'answer', 'Load question ' || g, 'Cement attracts 28% GST.', '2026-12-01', 'done', now(), now() - g * interval '1 minute'
  FROM generate_series(1, 20000) g RETURNING id
), r AS (SELECT array_agg(id) AS ids FROM rules)
INSERT INTO claims (check_id, api_key_id, position, text, verdict, made_by, rule_id, quote, reason, passages, reviewed_at)
SELECT c.id, :key_id, n, 'Load claim ' || n || ' of check ' || c.id,
       CASE WHEN n = 0 THEN 'needs_review' WHEN n % 2 = 0 THEN 'contradicted' ELSE 'supported' END,
       CASE WHEN n = 0 THEN 'none' ELSE 'figures' END,
       CASE WHEN n > 0 THEN r.ids[1 + c.id % 60] END, CASE WHEN n > 0 THEN 'A quote from the rule' END, 'Load',
       ARRAY[r.ids[1 + c.id % 60], r.ids[2 + c.id % 60], r.ids[3 + c.id % 60]], CASE WHEN n = 0 AND c.id % 2 = 0 THEN now() END
FROM c, r, generate_series(0, 4) n;
INSERT INTO reviews (claim_id, reviewer, verdict, note)
SELECT id, 'Load reviewer', 'not_supported', 'Load' FROM claims WHERE api_key_id = :key_id AND reviewed_at IS NOT NULL;
ANALYZE;
