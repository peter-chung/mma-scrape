const { syncFromBigQuery } = require("./syncFromBigQuery");
const { syncEspnSegments } = require("./matchSegments");
const { syncPredictions } = require("./syncPredictions");

/**
 * BigQuery (primary) first, then the model's predictions, then ESPN segment
 * times layered on top. A failed predictions or ESPN step doesn't undo the
 * BigQuery sync: fyte-center works without either (no win-probability bar;
 * unmatched fights render as "Unassigned Fights").
 *
 * @param {{ since?: string|null }} options  see syncFromBigQuery; null = full backfill
 */
async function runSync(options = {}) {
  const startedAt = Date.now();
  const bigquery = await syncFromBigQuery(options);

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
