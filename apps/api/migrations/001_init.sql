CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE TABLE api_keys (
  id          bigserial PRIMARY KEY,
  name        text NOT NULL,
  key_hash    char(64) NOT NULL UNIQUE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  revoked_at  timestamptz
);

-- One row is one rule as it read between two dates. Rows with the same key are the same rule over time.
-- The law is the same for every team, so rules belong to no API key. They change only through the ingest script.
CREATE TABLE rules (
  id          bigserial PRIMARY KEY,
  key         text NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('act', 'rule', 'notification', 'circular', 'press')),
  ref         text NOT NULL,
  title       text NOT NULL,
  text        text NOT NULL,
  url         text NOT NULL,
  keywords    text NOT NULL DEFAULT '',
  facts       jsonb NOT NULL DEFAULT '[]',
  from_date   date NOT NULL,
  to_date     date,
  checked_on  date NOT NULL,
  search      tsvector NOT NULL GENERATED ALWAYS AS (
    setweight(to_tsvector('english', title || ' ' || ref || ' ' || keywords), 'A') || setweight(to_tsvector('english', text), 'B')
  ) STORED,
  UNIQUE (key, from_date),
  CHECK (to_date IS NULL OR to_date >= from_date),
  -- Two versions of one rule are never in force on the same day. Deferred, so a load can close one and open the next.
  EXCLUDE USING gist (key WITH =, daterange(from_date, to_date, '[]') WITH &&) DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX rules_search_idx ON rules USING gin (search);

-- A pasted answer to check, or a question to answer from the rules.
CREATE TABLE checks (
  id           bigserial PRIMARY KEY,
  api_key_id   bigint NOT NULL REFERENCES api_keys(id),
  kind         text NOT NULL CHECK (kind IN ('answer', 'question')),
  question     text,
  answer       text,
  as_of        date NOT NULL,
  status       text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'done')),
  attempts     int NOT NULL DEFAULT 0,
  run_after    timestamptz NOT NULL DEFAULT now(),
  created_at   timestamptz NOT NULL DEFAULT now(),
  finished_at  timestamptz,
  CHECK (CASE kind WHEN 'answer' THEN answer IS NOT NULL ELSE question IS NOT NULL END)
);
CREATE INDEX checks_due_idx ON checks (run_after) WHERE status = 'queued';
CREATE INDEX checks_team_idx ON checks (api_key_id, id DESC);

-- made_by: figures (a number compared with the rule), claude, or none (nobody could say, so a person must).
CREATE TABLE claims (
  id           bigserial PRIMARY KEY,
  check_id     bigint NOT NULL REFERENCES checks(id) ON DELETE CASCADE,
  api_key_id   bigint NOT NULL REFERENCES api_keys(id),
  position     int NOT NULL,
  text         text NOT NULL,
  verdict      text NOT NULL CHECK (verdict IN ('supported', 'contradicted', 'not_supported', 'needs_review')),
  made_by      text NOT NULL CHECK (made_by IN ('figures', 'claude', 'none')),
  rule_id      bigint REFERENCES rules(id),
  quote        text,
  reason       text NOT NULL,
  -- The closest rules found, for the reviewer.
  passages     bigint[] NOT NULL DEFAULT '{}',
  reviewed_at  timestamptz,
  UNIQUE (check_id, position),
  -- A verdict that rests on a rule always carries the rule and its words.
  CHECK (verdict NOT IN ('supported', 'contradicted') OR (rule_id IS NOT NULL AND quote IS NOT NULL)),
  CHECK (made_by <> 'none' OR verdict = 'needs_review')
);
CREATE INDEX claims_open_idx ON claims (api_key_id, id) WHERE verdict = 'needs_review' AND reviewed_at IS NULL;
CREATE INDEX claims_reviewed_idx ON claims (api_key_id, reviewed_at DESC, id DESC) WHERE reviewed_at IS NOT NULL;

-- Every decision is kept. The newest one counts.
CREATE TABLE reviews (
  id          bigserial PRIMARY KEY,
  claim_id    bigint NOT NULL REFERENCES claims(id) ON DELETE CASCADE,
  reviewer    text NOT NULL,
  verdict     text NOT NULL CHECK (verdict IN ('supported', 'contradicted', 'not_supported')),
  rule_id     bigint REFERENCES rules(id),
  quote       text,
  note        text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (verdict = 'not_supported' OR (rule_id IS NOT NULL AND quote IS NOT NULL))
);
CREATE INDEX reviews_claim_idx ON reviews (claim_id, id DESC);

-- Stored responses for Idempotency-Key retries on create endpoints; rows older than 24 h are replaced on reuse.
CREATE TABLE idempotency_keys (
  api_key_id    bigint NOT NULL REFERENCES api_keys(id),
  key           text NOT NULL,
  request_hash  char(64) NOT NULL,
  status_code   int,
  response      jsonb,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (api_key_id, key)
);
