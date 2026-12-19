import express from "express";
import type pg from "pg";
import type { Config } from "./config.js";
import { bearerAuth, createBaseApp, finish, perMinute } from "./lib/http.js";
import { idempotency } from "./lib/idempotency.js";
import { createMetrics, type Metrics } from "./lib/metrics.js";
import { ApiKeyRepository } from "./modules/auth/repository.js";
import { CheckRepository } from "./modules/checks/repository.js";
import { checkRoutes } from "./modules/checks/routes.js";
import { CheckService } from "./modules/checks/service.js";
import { healthRoutes } from "./modules/health/routes.js";
import { RuleRepository } from "./modules/rules/repository.js";
import { ruleRoutes } from "./modules/rules/routes.js";

export interface AppDeps {
  config: Config;
  pool: pg.Pool;
  metrics?: Metrics;
  /** True once shutdown has begun, so readiness fails while in-flight requests drain. */
  isShuttingDown?: () => boolean;
}

/** Composition root: wires modules together. HTTP lives in routes, logic in the domain files, SQL in repositories. */
export function buildApp({ config, pool, metrics = createMetrics(), isShuttingDown = () => false }: AppDeps) {
  const app = createBaseApp({
    logLevel: config.LOG_LEVEL,
    trustProxy: config.TRUST_PROXY,
    corsOrigins: config.CORS_ORIGINS,
    httpDuration: metrics.httpDuration,
  });
  const keys = new ApiKeyRepository(pool);
  const authenticate = bearerAuth((k) => keys.findActiveId(k));
  const perKey = (limit: number) => perMinute(limit, (_req, res) => `key:${res.locals.apiKeyId}`);
  const rules = new RuleRepository(pool);
  const checks = new CheckRepository(pool);

  app.use(healthRoutes({ metrics, isShuttingDown, ping: () => pool.query("SELECT 1") }));
  app.use(perMinute(config.RATE_LIMIT_PER_MINUTE));
  app.use(express.json({ limit: "50kb" }));
  app.use(ruleRoutes({ repo: rules, authenticate }));
  app.use(
    checkRoutes({
      repo: checks,
      service: new CheckService(checks, rules),
      authenticate,
      idempotent: idempotency(pool),
      limit: perKey(config.CHECK_RATE_LIMIT_PER_MINUTE),
    }),
  );
  return finish(app);
}
