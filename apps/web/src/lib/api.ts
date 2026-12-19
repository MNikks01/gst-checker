import { z } from "zod";

const Env = z.object({
  API_URL: z.string().url().default("http://localhost:3000"),
  /** The team's API key. Read only on the server: pages and server actions call the API, the browser never does. */
  WEB_API_KEY: z.string().min(1).optional(),
});
const env = () => Env.parse({ API_URL: process.env.API_URL || undefined, WEB_API_KEY: process.env.WEB_API_KEY || undefined });

export const Id = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);

const Verdict = z.enum(["supported", "contradicted", "not_supported", "needs_review"]);
export type Verdict = z.infer<typeof Verdict>;
const Kind = z.enum(["answer", "question"]);

const RuleSchema = z.object({
  id: z.number(),
  kind: z.enum(["act", "rule", "notification", "circular", "press"]),
  ref: z.string(),
  title: z.string(),
  text: z.string(),
  url: z.url({ protocol: /^https$/ }),
  from: z.string(),
  to: z.string().nullable(),
  checkedOn: z.string(),
});
export type Rule = z.infer<typeof RuleSchema>;
export const RuleListSchema = z.object({ rules: z.array(RuleSchema), total: z.number(), asOf: z.string() });
export const RuleDetailSchema = RuleSchema.extend({ versions: z.array(RuleSchema) });

const ClaimSchema = z.object({
  id: z.number(),
  checkId: z.number(),
  kind: Kind,
  question: z.string().nullable(),
  asOf: z.string(),
  text: z.string(),
  verdict: Verdict,
  madeBy: z.enum(["figures", "claude", "none"]),
  ruleId: z.number().nullable(),
  quote: z.string().nullable(),
  reason: z.string(),
  passages: z.array(z.number()),
  reviews: z.array(
    z.object({
      reviewer: z.string(),
      verdict: Verdict.exclude(["needs_review"]),
      ruleId: z.number().nullable(),
      quote: z.string().nullable(),
      note: z.string().nullable(),
      at: z.string(),
    }),
  ),
});
export type Claim = z.infer<typeof ClaimSchema>;
export const CheckSchema = z.object({
  id: z.number(),
  kind: Kind,
  question: z.string().nullable(),
  answer: z.string().nullable(),
  asOf: z.string(),
  status: z.enum(["queued", "done"]),
  createdAt: z.string(),
  claims: z.array(ClaimSchema),
  rules: z.array(RuleSchema),
});
export const CheckListSchema = z.object({
  checks: z.array(
    z.object({
      id: z.number(),
      kind: Kind,
      question: z.string().nullable(),
      excerpt: z.string().nullable(),
      asOf: z.string(),
      status: z.enum(["queued", "done"]),
      createdAt: z.string(),
      counts: z.record(Verdict, z.number()),
    }),
  ),
  total: z.number(),
});
export const QueueSchema = z.object({ claims: z.array(ClaimSchema), total: z.number(), rules: z.array(RuleSchema) });
export const CreatedSchema = z.object({ id: z.number() });

const ErrorBody = z.object({
  error: z.string(),
  issues: z.object({ formErrors: z.array(z.string()), fieldErrors: z.record(z.string(), z.array(z.string())) }).optional(),
});

export class NotConfigured extends Error {}
export const configured = () => Boolean(env().WEB_API_KEY);

async function call(path: string, init: RequestInit, fetchImpl: typeof fetch): Promise<Response> {
  const { API_URL, WEB_API_KEY } = env();
  if (!WEB_API_KEY) throw new NotConfigured("WEB_API_KEY is not set");
  return fetchImpl(new URL(path, API_URL), {
    ...init,
    cache: "no-store",
    signal: AbortSignal.timeout(5_000),
    headers: { authorization: `Bearer ${WEB_API_KEY}`, "content-type": "application/json", ...init.headers },
  });
}

/** Server-side GET validated against the contract above, so API drift fails here, not as a broken page. Null on 404. */
export async function apiGet<T>(path: string, schema: z.ZodType<T>, fetchImpl: typeof fetch = fetch): Promise<T | null> {
  const res = await call(path, {}, fetchImpl);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`API ${res.status} for ${path}`);
  return schema.parse(await res.json());
}

export async function apiPost(
  path: string,
  body: unknown,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true; data: unknown } | { ok: false; error: string }> {
  return send("POST", path, body, fetchImpl);
}

export function apiDelete(path: string, fetchImpl: typeof fetch = fetch) {
  return send("DELETE", path, undefined, fetchImpl);
}

/** A write for server actions. A 4xx comes back as its message so the form can show it; 5xx throws. */
async function send(
  method: "POST" | "DELETE",
  path: string,
  body: unknown,
  fetchImpl: typeof fetch,
): Promise<{ ok: true; data: unknown } | { ok: false; error: string }> {
  const res = await call(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, fetchImpl);
  if (res.ok) return { ok: true, data: res.status === 204 ? null : await res.json() };
  if (res.status >= 500) throw new Error(`API ${res.status} for ${path}`);
  const parsed = ErrorBody.safeParse(await res.json().catch(() => null));
  if (!parsed.success) return { ok: false, error: `Request failed (${res.status})` };
  // A validation 400 names the fields at fault, e.g. "login: Invalid".
  const { error, issues } = parsed.data;
  const details = [...(issues?.formErrors ?? []), ...Object.entries(issues?.fieldErrors ?? {}).map(([f, ms]) => `${f}: ${ms.join(", ")}`)];
  return { ok: false, error: details.length ? details.join("; ") : error };
}
