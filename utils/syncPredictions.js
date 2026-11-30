const { withTransaction, insertRows, table } = require("./db");
const { getBigQueryClient, bqTable, unwrap } = require("./syncFromBigQuery");

const PREDICTION_COLUMNS = [
  "fight_id",
  "red_fighter_id",
  "blue_fighter_id",
  "red_win_prob",
  "kind",
  "model_version",
  "predicted_at",
];

const METRICS_COLUMNS = [
  "run_at",
  "model_version",
  "test_start",
  "test_end",
  "test_fights",
  "accuracy",
  "log_loss",
  "brier",
  "baseline_red_accuracy",
  "experienced_test_fights",
  "experienced_accuracy",
  "final_train_fights",
  "upcoming_fights",
];

// One prediction per fight. ufc-data-pipeline writes, each night:
// - fight_predictions (replaced): today's predictions for upcoming fights
//   (kind 'upcoming') and backtest predictions for recent completed fights;
// - fight_predictions_log (appended): each night's upcoming predictions.
// A fight's latest prediction from before it happened is its 'pre_fight'
// prediction (for completed fights, what the model said going in); fights the
// model never predicted live fall back to their backtest prediction.
const PREDICTIONS_QUERY = `
  with pre_fight as (
    select fight_id, red_fighter_id, blue_fighter_id, red_win_prob, model_version, predicted_at
    from ${bqTable("fight_predictions_log")}
    union all
    select fight_id, red_fighter_id, blue_fighter_id, red_win_prob, model_version, predicted_at
    from ${bqTable("fight_predictions")}
    where kind = 'upcoming'
  ),

  latest_pre_fight as (
    select * from pre_fight
    qualify row_number() over (partition by fight_id order by predicted_at desc) = 1
  )

  select *, 'pre_fight' as kind from latest_pre_fight
  union all
  select fight_id, red_fighter_id, blue_fighter_id, red_win_prob, model_version, predicted_at,
    'backtest' as kind
  from ${bqTable("fight_predictions")}
  where kind = 'backtest'
    and fight_id not in (select fight_id from latest_pre_fight)
`;

function toPredictionRow(row) {
  return {
    fight_id: row.fight_id,
    red_fighter_id: row.red_fighter_id,
    blue_fighter_id: row.blue_fighter_id,
    red_win_prob: row.red_win_prob,
    kind: row.kind,
    model_version: row.model_version,
    predicted_at: unwrap(row.predicted_at),
  };
}

function toMetricsRow(row) {
  return Object.fromEntries(METRICS_COLUMNS.map((column) => [column, unwrap(row[column])]));
}

/**
 * Replace fightcenter.fight_predictions with BigQuery's current predictions
 * and add the latest model_metrics run. Predictions for fights Postgres doesn't
 * have (outside what's been synced, or since removed from a card) are skipped.
 */
async function syncPredictions() {
  const bigquery = getBigQueryClient();
  const [[predictionRows], [metricsRows]] = await Promise.all([
    bigquery.query({ query: PREDICTIONS_QUERY }),
    bigquery.query({
      query: `select * from ${bqTable("model_metrics")} order by run_at desc limit 1`,
    }),
  ]);

  // An empty result would wipe the table; more likely something upstream broke.
  if (!predictionRows.length) {
    throw new Error("BigQuery returned no fight predictions");
  }

  const predictions = predictionRows.map(toPredictionRow);

  return withTransaction(async (client) => {
    const { rows: known } = await client.query(
      `select fight_id from ${table("fights")} where fight_id = any($1)`,
      [predictions.map((prediction) => prediction.fight_id)]
    );
    const knownIds = new Set(known.map((row) => row.fight_id));
    const kept = predictions.filter((prediction) => knownIds.has(prediction.fight_id));

    await client.query(`delete from ${table("fight_predictions")}`);
    await insertRows(client, "fight_predictions", PREDICTION_COLUMNS, kept);

    const metrics = metricsRows.map(toMetricsRow);
    await insertRows(client, "model_metrics", METRICS_COLUMNS, metrics, {
      conflictColumns: ["run_at"],
      onConflict: { update: true },
    });

    return {
      predictions: kept.length,
      preFight: kept.filter((prediction) => prediction.kind === "pre_fight").length,
      backtest: kept.filter((prediction) => prediction.kind === "backtest").length,
      skippedUnknownFights: predictions.length - kept.length,
      modelVersion: metrics[0]?.model_version ?? null,
      modelRunAt: metrics[0]?.run_at ?? null,
    };
  });
}

module.exports = { syncPredictions, toPredictionRow, toMetricsRow };
