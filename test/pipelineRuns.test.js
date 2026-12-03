const test = require("node:test");
const assert = require("node:assert/strict");
const { toPipelineRunRow, sanitizeDbtSummary, runStatus } = require("../utils/pipelineRuns");

const okSummary = {
  bigquery: { fights: 94 },
  predictions: { upcoming: 12 },
  segments: { warnings: [] },
};

test("runStatus: success, partial or failed", () => {
  assert.equal(runStatus(okSummary, null), "success");
  assert.equal(runStatus({ ...okSummary, predictions: { error: "boom" } }, null), "partial");
  assert.equal(runStatus({ ...okSummary, segments: { warnings: ["no ESPN card"] } }, null), "partial");
  assert.equal(runStatus({ ...okSummary, segments: { error: "timeout" } }, null), "partial");
  assert.equal(runStatus({ ...okSummary, insights: { error: "no such table" } }, null), "partial");
  assert.equal(runStatus(null, new Error("BigQuery down")), "failed");
});

test("sanitizeDbtSummary keeps known fields and drops the rest", () => {
  assert.deepEqual(
    sanitizeDbtSummary({
      models: 12,
      tests_passed: 49,
      tests_warned: 0,
      tests_failed: 0,
      elapsed_seconds: 31.5,
      freshness: "pass",
      latest_scrape_at: "2026-12-03T12:02:11Z",
      note: "<script>alert(1)</script>",
      tests_failed_extra: 5,
    }),
    {
      models: 12,
      tests_passed: 49,
      tests_warned: 0,
      tests_failed: 0,
      elapsed_seconds: 31.5,
      freshness: "pass",
      latest_scrape_at: "2026-12-03T12:02:11.000Z",
    }
  );
});

test("sanitizeDbtSummary rejects bad values and empty input", () => {
  assert.deepEqual(
    sanitizeDbtSummary({ models: -1, tests_passed: "49", freshness: "great", latest_scrape_at: "soon", tests_failed: 2 }),
    { tests_failed: 2 }
  );
  assert.equal(sanitizeDbtSummary(null), null);
  assert.equal(sanitizeDbtSummary("models=12"), null);
  assert.equal(sanitizeDbtSummary([1, 2]), null);
  assert.equal(sanitizeDbtSummary({ unknown: 1 }), null);
});

test("toPipelineRunRow builds a successful pipeline run", () => {
  const row = toPipelineRunRow({
    startedAt: Date.UTC(2026, 11, 3, 12, 5),
    finishedAt: Date.UTC(2026, 11, 3, 12, 6),
    trigger: "pipeline",
    githubRunId: "46986661177",
    dbt: { tests_passed: 49 },
    summary: okSummary,
    error: null,
  });

  assert.equal(row.status, "success");
  assert.equal(row.trigger, "pipeline");
  assert.equal(row.github_run_id, 46986661177);
  assert.deepEqual(row.dbt, { tests_passed: 49 });
  assert.equal(row.started_at, "2026-12-03T12:05:00.000Z");
  assert.equal(row.error, null);
});

test("toPipelineRunRow records a failure and normalizes untrusted fields", () => {
  const row = toPipelineRunRow({
    startedAt: 0,
    finishedAt: 1000,
    trigger: "attacker",
    githubRunId: "not-a-number",
    dbt: undefined,
    summary: null,
    error: new Error("x".repeat(5000)),
  });

  assert.equal(row.status, "failed");
  assert.equal(row.trigger, "manual");
  assert.equal(row.github_run_id, null);
  assert.equal(row.dbt, null);
  assert.equal(row.error.length, 2000);
});
