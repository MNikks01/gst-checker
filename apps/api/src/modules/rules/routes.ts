import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { IdParams, PageQuery } from "../../lib/params.js";
import type { RuleRepository } from "./repository.js";
import { today, type Rule } from "./rule.js";

const RuleQuery = PageQuery.extend({ q: z.string().trim().max(500).optional(), asOf: z.iso.date().optional() });

/** What clients see of a rule: not the facts and search words, which are how it is checked and found. */
export const viewRule = (r: Rule) => ({
  id: r.id,
  kind: r.kind,
  ref: r.ref,
  title: r.title,
  text: r.text,
  url: r.url,
  from: r.from,
  to: r.to,
  checkedOn: r.checkedOn,
});
export type RuleView = ReturnType<typeof viewRule>;

export function ruleRoutes({ repo, authenticate }: { repo: RuleRepository; authenticate: RequestHandler }): Router {
  const router = Router();
  router.get("/v1/rules", authenticate, async (req, res) => {
    const { q, asOf = today(), ...page } = RuleQuery.parse(req.query);
    const { rules, total } = await repo.list(q, asOf, page);
    res.json({ rules: rules.map(viewRule), total, asOf });
  });
  router.get("/v1/rules/:id", authenticate, async (req, res) => {
    const { id } = IdParams.parse(req.params);
    const versions = await repo.versions(id);
    const rule = versions.find((r) => r.id === id);
    if (!rule) return void res.status(404).json({ error: "Not found" });
    res.json({ ...viewRule(rule), versions: versions.map(viewRule) });
  });
  return router;
}
