const { syncFromBigQuery } = require("./syncFromBigQuery");
const { syncEspnSegments } = require("./matchSegments");
const { syncPredictions } = require("./syncPredictions");
const { recordPipelineRun } = require("./pipelineRuns");

/**
 * BigQuery (primary) first, then the model's predictions, then ESPN segment
 * times layered on top. A failed predictions or ESPN step doesn't undo the
 * BigQuery sync: fyte-center works without either (no win-probability bar;
 * unmatched fights render as "Unassigned Fights").
 *
 * Every run, successful or not, is recorded in pipeline_runs for
 * fyte-center's /status page (see recordPipelineRun; never fails the sync).
 *
 * @param {object} options
 * @param {string|null} [options.since]  see syncFromBigQuery; null = full backfill
 * @param {"pipeline"|"cron"|"manual"} [options.trigger]  who started the run
 * @param {number|string} [options.githubRunId]  the pipeline's workflow run, if any
 * @param {object} [options.dbt]  the pipeline's dbt summary, if any
 */
async function runSync({ trigger = "manual", githubRunId = null, dbt = null, ...syncOptions } = {}) {
  const startedAt = Date.now();
  const run = { startedAt, trigger, githubRunId, dbt };

  let summary;
  try {
    summary = await syncSteps(syncOptions, startedAt);
  } catch (err) {
    await recordPipelineRun({ ...run, finishedAt: Date.now(), summary: null, error: err });
    throw err;
  }

  await recordPipelineRun({ ...run, finishedAt: Date.now(), summary, error: null });
  return summary;
}

async function syncSteps(syncOptions, startedAt) {
  const bigquery = await syncFromBigQuery(syncOptions);

  // After the fights sync, so predictions for newly added fights find them.
  let predictions;
  try {
    predictions = await syncPredictions();
  } catch (err) {
    console.error("Predictions sync failed:", err.message);
    predictions = { error: err.message };
  }

  let segments;
  try {
    segments = await syncEspnSegments();
  } catch (err) {
    console.error("ESPN segment sync failed:", err.message);
    segments = { error: err.message };
  }

  return { bigquery, predictions, segments, durationMs: Date.now() - startedAt };
}

module.exports = runSync;
