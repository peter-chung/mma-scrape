const { getPool, table } = require("./db");

const TRIGGERS = new Set(["pipeline", "cron", "manual"]);
// Rows older than this are deleted when a new run is recorded.
const RETENTION_DAYS = 180;

const DBT_COUNTS = ["models", "tests_passed", "tests_warned", "tests_failed", "elapsed_seconds"];

function isTimestamp(value) {
  return typeof value === "string" && value.length <= 40 && !Number.isNaN(Date.parse(value));
}

/**
 * The dbt summary the pipeline posts to /sync, reduced to known fields:
 * counts as non-negative numbers, freshness as one of dbt's statuses, the
 * latest scrape as a timestamp. Anything else is dropped, so the request body
 * can't put arbitrary data on the public status page. Null if nothing's left.
 */
function sanitizeDbtSummary(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return null;
  }

  const dbt = {};
  for (const key of DBT_COUNTS) {
    if (Number.isFinite(input[key]) && input[key] >= 0) {
      dbt[key] = input[key];
    }
  }
  if (["pass", "warn", "error", "runtime error"].includes(input.freshness)) {
    dbt.freshness = input.freshness;
  }
  if (isTimestamp(input.latest_scrape_at)) {
    dbt.latest_scrape_at = new Date(input.latest_scrape_at).toISOString();
  }

  return Object.keys(dbt).length ? dbt : null;
}

/** "github_run_id" from the request body, if it's a plausible id. */
function sanitizeRunId(value) {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

/**
 * How a run went, from runSync's summary: failed if the fights sync threw,
 * partial if predictions, insights or ESPN segments had problems, else success.
 */
function runStatus(summary, error) {
  if (error || !summary?.bigquery) {
    return "failed";
  }

  const segmentProblems = summary.segments?.error || summary.segments?.warnings?.length;
  return segmentProblems || summary.predictions?.error || summary.insights?.error
    ? "partial"
    : "success";
}

/** The pipeline_runs row for one sync run. */
function toPipelineRunRow({ startedAt, finishedAt, trigger, githubRunId, dbt, summary, error }) {
  return {
    started_at: new Date(startedAt).toISOString(),
    finished_at: new Date(finishedAt).toISOString(),
    status: runStatus(summary, error),
    trigger: TRIGGERS.has(trigger) ? trigger : "manual",
    github_run_id: sanitizeRunId(githubRunId),
    dbt: sanitizeDbtSummary(dbt),
    summary: summary ?? null,
    error: error ? String(error.message ?? error).slice(0, 2000) : null,
  };
}

/**
 * Saves one run for the status page and prunes old ones. Never throws: the
 * status page is a nice-to-have, and a failure here mustn't fail the sync.
 */
async function recordPipelineRun(run) {
  try {
    const row = toPipelineRunRow(run);
    const pool = getPool();
    await pool.query(
      `insert into ${table("pipeline_runs")}
        (started_at, finished_at, status, trigger, github_run_id, dbt, summary, error)
        values ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        row.started_at,
        row.finished_at,
        row.status,
        row.trigger,
        row.github_run_id,
        row.dbt && JSON.stringify(row.dbt),
        row.summary && JSON.stringify(row.summary),
        row.error,
      ]
    );
    await pool.query(
      `delete from ${table("pipeline_runs")} where started_at < now() - make_interval(days => $1)`,
      [RETENTION_DAYS]
    );
    return row.status;
  } catch (err) {
    console.warn("Recording the pipeline run failed:", err.message);
    return null;
  }
}

module.exports = { recordPipelineRun, toPipelineRunRow, sanitizeDbtSummary, runStatus };
