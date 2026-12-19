import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import pino from "pino";
import { loadConfig } from "./config.js";
import { createPool } from "./lib/pool.js";
import { RuleRepository } from "./modules/rules/repository.js";
import { Corpus } from "./modules/rules/rule.js";

export const DEMO_CORPUS = new URL("../corpus/gst-demo.json", import.meta.url);
export const readCorpus = (file: string | URL) => Corpus.parse(JSON.parse(readFileSync(file, "utf8")));

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const config = loadConfig();
  const pool = createPool(config, pino({ level: config.LOG_LEVEL }), "gst-checker-ingest");
  try {
    const { added, updated } = await new RuleRepository(pool).load(readCorpus(process.argv[2] ?? DEMO_CORPUS));
    console.log(`rules added: ${added}, updated: ${updated}`);
  } finally {
    await pool.end();
  }
}
