import { Router, type RequestHandler, type Response } from "express";
import { z } from "zod";
import { IdParams, PageQuery } from "../../lib/params.js";
import { today } from "../rules/rule.js";
import type { CheckRepository } from "./repository.js";
import type { CheckService } from "./service.js";

// Postgres text cannot hold a NUL character.
const text = (max: number) =>
  z
    .string()
    .trim()
    .min(3)
    .max(max)
    .refine((s) => !s.includes("\0"), "must be plain text");
const asOf = z.iso
  .date()
  .refine((d) => d >= "2017-07-01" && d <= "2100-01-01", "must be on or after 1 July 2017, when GST began")
  .default(() => today());
const CheckIn = z.object({ answer: text(10_000), question: text(1_000).optional(), asOf });
const QuestionIn = z.object({ question: text(1_000), asOf });
const QueueQuery = PageQuery.extend({ state: z.enum(["open", "reviewed"]).default("open") });
const base = { reviewer: text(100), note: text(2_000).nullable().default(null) };
const ReviewIn = z.discriminatedUnion("verdict", [
  z.object({ verdict: z.enum(["supported", "contradicted"]), ruleId: z.number().int().positive(), quote: text(4_000), ...base }),
  z.object({ verdict: z.literal("not_supported"), ...base }).transform((r) => ({ ...r, ruleId: null, quote: null })),
]);

export interface CheckRouteDeps {
  service: CheckService;
  repo: CheckRepository;
  authenticate: RequestHandler;
  idempotent: RequestHandler;
  /** Each new check may call Claude. */
  limit: RequestHandler;
}

export function checkRoutes({ service, repo, authenticate, idempotent, limit }: CheckRouteDeps): Router {
  const router = Router();
  const notFound = (res: Response) => void res.status(404).json({ error: "Not found" });

  router.post("/v1/checks", authenticate, limit, idempotent, async (req, res) => {
    res.status(202).json({ id: await service.create(res.locals.apiKeyId!, CheckIn.parse(req.body)), status: "queued" });
  });
  router.post("/v1/questions", authenticate, limit, idempotent, async (req, res) => {
    res.status(202).json({ id: await service.create(res.locals.apiKeyId!, QuestionIn.parse(req.body)), status: "queued" });
  });
  router.get("/v1/checks", authenticate, async (req, res) => {
    res.json(await repo.list(res.locals.apiKeyId!, PageQuery.parse(req.query)));
  });
  router.get("/v1/checks/:id", authenticate, async (req, res) => {
    const check = await service.get(res.locals.apiKeyId!, IdParams.parse(req.params).id);
    if (!check) return notFound(res);
    res.json(check);
  });
  router.delete("/v1/checks/:id", authenticate, async (req, res) => {
    if (!(await repo.remove(res.locals.apiKeyId!, IdParams.parse(req.params).id))) return notFound(res);
    res.status(204).end();
  });
  router.get("/v1/queue", authenticate, async (req, res) => {
    const { state, ...page } = QueueQuery.parse(req.query);
    res.json(await service.queue(res.locals.apiKeyId!, state, page));
  });
  router.post("/v1/claims/:id/reviews", authenticate, idempotent, async (req, res) => {
    const claim = await service.review(res.locals.apiKeyId!, IdParams.parse(req.params).id, ReviewIn.parse(req.body));
    if (!claim) return notFound(res);
    res.status(201).json(claim);
  });
  return router;
}
