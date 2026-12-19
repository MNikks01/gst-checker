# GST Checker

Paste an answer about Indian GST, from an AI tool or a colleague. It is split into claims, and each claim is compared with the rule that was in force on the date you choose. You see the verdict, the words of the rule it rests on and the official source. What cannot be settled goes to a person.

![gst-checker demo](docs/demo.gif)

**Not tax advice.** The bundled rules are a small demo set: 42 rules in 67 versions, restated in our own words, not the official text. Each links to an official site and was checked on 19 December 2026. Open the source before you rely on one.

## Features

- **Verdicts with proof:** supported, contradicted, not supported or needs review. Supported and contradicted always carry a rule and a quote that is checked to be in our restatement of it.
- **The right date:** each rule has the dates it applied. "Cement attracts 28% GST" is right for August 2025 and wrong today, and the reason says until when it was the rule.
- **Figures first:** rates, turnover limits, due dates and time limits are compared by code. It decides only when a claim is a plain statement with one number and no word the rule does not know. Otherwise it stays silent.
- **Claude for the rest:** it splits the answer into claims and judges those the figures cannot settle, using only the rules it is given. A verdict is thrown away if the quote is not in the rule, the rule was not given to it, or a supported claim has a number the rule lacks. Sentences it leaves out are added back.
- **Questions:** Claude answers only in sentences that each rest on a quoted rule.
- **Without `ANTHROPIC_API_KEY`:** figures and search still work. Everything else, including every question, goes to the review queue with the closest rules. Nothing unproven is shown as settled.
- **Review queue:** a person decides with a rule and a word-for-word quote, or marks a claim as not supported. Any verdict can be overridden. Every decision is kept, with the name and time, and the newest counts.

| Endpoint                              | Auth    | Purpose                                                                   |
| ------------------------------------- | ------- | ------------------------------------------------------------------------- |
| `POST /v1/checks`                     | API key | Check an answer: `{answer, question?, asOf?}`. Takes an `Idempotency-Key` |
| `POST /v1/questions`                  | API key | Ask a question: `{question, asOf?}`. Takes an `Idempotency-Key`           |
| `GET /v1/checks?limit&offset`         | API key | Checks, newest first, with their claims counted by verdict                |
| `GET /v1/checks/:id`                  | API key | One check with its claims, the rules they cite and every decision         |
| `DELETE /v1/checks/:id`               | API key | Delete it, with its claims and decisions                                  |
| `GET /v1/queue?state=open\|reviewed`  | API key | Claims waiting for a person, or already decided                           |
| `POST /v1/claims/:id/reviews`         | API key | Record a decision: `{reviewer, verdict, ruleId?, quote?, note?}`          |
| `GET /v1/rules?q&asOf&limit&offset`   | API key | Search the rules in force on a date                                       |
| `GET /v1/rules/:id`                   | API key | A rule with all its versions                                              |
| `GET /healthz`, `/readyz`, `/metrics` | no      | Liveness, readiness (Postgres; fails while draining), Prometheus          |

Each API key is one team and sees only its own checks. Another team's return 404. The rules are the same for everyone.

**Frontend:** built, because the claim view and the review queue are the product. The Next.js app calls the API server-side with one API key, which never reaches the browser. It has no login of its own, so reviewers type their names: deploy it behind SSO or a VPN.

## How often is it right?

`apps/api/eval/cases.json` holds 101 labelled claims and 20 questions. `pnpm eval` runs them through the same code as the worker.

|                                | Right | Wrong | Left for a person |
| ------------------------------ | ----- | ----- | ----------------- |
| Claims, figures only, no model | 59    | 0     | 42                |

For the questions, the right rule was the first search result for 19 and in the top 4 for all 20.

Read this with care. The claims were written by the same person as the rules, and the checks were improved after looking at the first 71. The other 30 were written after that and had 18 right, none wrong and 12 left on their first run. These are not real client questions, and **the planned comparison with 100 real questions from chartered accountants was not done.** Claude's verdicts were not measured, as no API key was used here.

## Run

```bash
cp .env.example .env                          # set POSTGRES_PASSWORD
docker compose up -d --build --wait           # postgres, api on :3000, worker, web on :3001
docker compose exec api node dist/keys.js web # prints an API key once: put it in .env as WEB_API_KEY
docker compose up -d --wait web
```

**Rules:** a new database starts with the bundled set. To add or change rules, write a file like `apps/api/corpus/gst-demo.json` and load it with `node dist/ingest.js <file>`. A rule is updated by its key and start date. To change the law from a date, close the old version and add the new one in the same file. A file with two versions for one day, or a figure whose quote is not in the rule, is refused whole.

Development needs Node 24, pnpm 12 and Docker:

```bash
pnpm install && pnpm lint && pnpm typecheck && pnpm build
DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres pnpm test  # integration tests skip without it
scripts/smoke.sh http://localhost:3000 gst_...                               # against the stack
cd apps/web && pnpm e2e                                                      # Playwright, against the stack, without a model
```

## Tech

```
apps/api/   Express 5: TypeScript (ESM, strict), Postgres 17 via pg, zod, pino, prom-client, Sentry, Anthropic SDK
  corpus/, eval/            the bundled rules and the labelled set
  src/modules/rules/        rule versions, search, ingestion
  src/modules/checks/       figures.ts (the checks without a model), run.ts (one check, start to end), reviews
  src/modules/llm/, auth/, health/
  src/worker.ts             runs queued checks
apps/web/   Next.js 16 (App Router, React 19, Tailwind 4), server-rendered; writes via server actions
ops/prometheus/  scrape config, p95/p99 recording rules, alerts
scripts/    smoke.sh, backup.sh, restore.sh, backup-restore-test.sh
```

**Type safety:** TypeScript strict with `noUncheckedIndexedAccess`, and typescript-eslint's type-checked rules. Every SQL query has a typed row. zod validates env, requests, rule files, Claude's answers, and every API response the web app reads. Postgres itself refuses a supported or contradicted claim without a rule and a quote.

**Operations:**

- **Queue:** Postgres rows claimed with `SKIP LOCKED` and a lease, so workers can be added and a dead worker's check is picked up again. A result is stored once.
- **Failures:** a Claude call times out after 60 s. A busy or unreachable model is tried again with backoff, up to 3 times, and then the figures decide what they can and people get the rest. SQL statements stop after 10 s.
- **Database pool:** `DB_POOL_MAX` is 10 per process. Keep (API + worker replicas) × 10 below Postgres `max_connections` (100 by default, so up to 9 processes).
- **Shutdown:** SIGTERM fails readiness, drains requests, hands unfinished checks back to the queue, then closes the pool under `SHUTDOWN_TIMEOUT_MS`. `docker compose stop` exits 0 for every service.
- **What to watch:** `ops/prometheus/alerts.yml` covers the API or worker down, 5xx rate, p99 latency, readiness, a stalled worker, checks or reviews piling up, failing Claude calls, and Claude verdicts that do not hold. `docker compose --profile monitoring up` starts Prometheus on :9090. Errors go to Sentry when `SENTRY_DSN` is set.
- **Rollback:** images are tagged with the git SHA, so a rollback redeploys the previous tag. Migrations only add (expand, then contract in a later release), so the previous image still runs.
- **Backups:** `backup.sh` and `restore.sh` use `pg_dump` and `pg_restore`. `backup-restore-test.sh` restores into a scratch database and compares row counts.

**Security:** API keys are random, stored as SHA-256 hashes and shown once. Rate limits apply per IP, and per key for anything that may call Claude. GSTINs, PANs, email addresses and mobile numbers are removed before a text is stored or sent to Claude. Names of people and companies are not, so leave those out. Pasted text is treated as data, never as instructions, and shown as text, never as HTML. CORS allows only `CORS_ORIGINS` (none by default). Credential headers are redacted from logs, and clients never see 5xx details. Containers run as non-root, read-only, with all capabilities dropped. `.trivyignore` lists two busybox findings that had no published fix, with an expiry date.

**Measured** (API and worker on the host, Postgres in Docker, MacBook, k6 for 45 s, no model, one team with 20,000 checks and 100,000 claims): 20 reviewers reading the queue, checks and rules, while 5 new answers arrive per second. That is 3,718 requests at about 81 req/s with 0 failures. p95 was 39 ms for the queue, 26 ms for the list of checks, 20 ms for one check, 8 ms for a rule search and 18 ms to submit an answer. A submitted answer of five claims was finished within 1.1 s at p95, most of it waiting for the next poll.

## Tradeoffs

- **No formal proof:** a verdict means one figure or one quoted sentence matched. "Supported" does not mean a claim is complete, or that no other rule applies.
- **Small set of rules:** mostly GST, and two on income tax. State rules, most rates and most exceptions are missing. Rate changes before 22 September 2025 go back only to April 2025. Some rules of October and November 2026 link to the government's press release, because the notifications themselves could not be opened.
- **Silence over guessing:** without a model, about two claims in five go to a person, including some easy ones.
- **Not run live:** Claude was tested against a stand-in for its API, so prompts and quality are unproven.
- **Postgres text search, no pgvector:** it found the right rule for all 20 questions. Embeddings would earn their place with thousands of rules, or questions that share no words with them.
- **No Python worker and no Redis:** nothing here parses PDFs, so rules are added as JSON, and one Postgres table is enough as a queue.
- **The review form offers the closest rules only.** To cite another one, use the API.
- **English only.**
