const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const envPath = path.join(__dirname, ".env.local");

require("dotenv").config(
  fs.existsSync(envPath) ? { path: envPath } : undefined
);
const express = require("express");
const app = express();

const { getRequiredEnv, getPool } = require("./utils/db");
const runSync = require("./utils/runSync");

function sendServerError(res, err) {
  console.log(err.message);
  return res.status(500).json({ message: err.message });
}

function safeEqual(provided, expected) {
  if (!provided || !expected) {
    return false;
  }
  const a = Buffer.from(String(provided));
  const b = Buffer.from(String(expected));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function requireApiKey(req, res, next) {
  const apiKey = req.get("x-api-key") || req.body?.key;

  if (!safeEqual(apiKey, process.env.ADMIN_API_KEY)) {
    return res.status(401).json({ message: "invalid API key" });
  }

  return next();
}

async function handleSync(req, res) {
  try {
    console.log("sync started");
    // The pipeline workflow posts { trigger: "pipeline", github_run_id, dbt };
    // cron-job.org's backup call sends no body.
    const body = req.body ?? {};
    const summary = await runSync({
      trigger: body.trigger === "pipeline" ? "pipeline" : "cron",
      githubRunId: body.github_run_id,
      dbt: body.dbt,
    });
    console.log("sync finished", JSON.stringify(summary));

    // The BigQuery sync is saved either way, but a failed predictions step or
    // a failed or empty ESPN step answers 500 so cron-job.org's failure email
    // fires. The body still has the full summary (visible in its job history).
    const segmentProblems = summary.segments.error || summary.segments.warnings?.length;
    const problems = segmentProblems || summary.predictions.error;
    return res.status(problems ? 500 : 200).json(summary);
  } catch (err) {
    return sendServerError(res, err);
  }
}

getRequiredEnv("SUPABASE_DB_URL");
// Builds the pool (no connection yet) so a bad TLS/env setup fails at startup,
// e.g. a production deploy without SUPABASE_DB_CA_B64.
getPool();
process.env.ADMIN_API_KEY = process.env.ADMIN_API_KEY || getRequiredEnv("SCRAPER_KEY");

app.disable("x-powered-by");
app.use(express.json({ limit: "100kb" }));

// Nightly sync: BigQuery (last 30 days + upcoming) → Postgres, then ESPN
// segment times. Triggered daily by cron-job.org (POST with x-api-key), which
// also alerts on failure; can be run by hand the same way.
app.post("/sync", requireApiKey, handleSync);

// Listen only when run directly (`npm run dev` / `npm start`). On Vercel the
// exported app is the request handler, and importing this file (e.g. from a
// test) shouldn't bind a port.
if (require.main === module) {
  app.listen(3000, () => {
    console.log("Node API app is running on port 3000");
  });
}

module.exports = app;
