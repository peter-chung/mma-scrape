const { withTransaction, insertRows } = require("./db");
const { getBigQueryClient, bqTable, unwrap } = require("./syncFromBigQuery");

// insights.key → the ufc-data-pipeline model it comes from
// (dbt/models/marts/insights). fyte-center's /insights page reads these keys.
const INSIGHT_MODELS = {
  finish_methods_by_year: "insight_finish_methods_by_year",
  finish_rate_by_division: "insight_finish_rate_by_division",
  physical_edges: "insight_physical_edges",
  striking_volume: "insight_striking_volume",
};

// BigQuery rows → plain JSON objects (DATE/TIMESTAMP values come wrapped).
function toInsightRows(rows) {
  return rows.map((row) =>
    Object.fromEntries(Object.entries(row).map(([column, value]) => [column, unwrap(value)]))
  );
}

/**
 * Copies each insight model's rows into fightcenter.insights, all in one
 * transaction so the page never mixes old and new numbers. Throws if any
 * model can't be read (runSync records that as a partial sync).
 */
async function syncInsights(bigquery = getBigQueryClient()) {
  const insights = [];

  for (const [key, model] of Object.entries(INSIGHT_MODELS)) {
    const [rows] = await bigquery.query({ query: `select * from ${bqTable(model)}` });
    insights.push({ key, rows: JSON.stringify(toInsightRows(rows)) });
  }

  await withTransaction((client) =>
    insertRows(client, "insights", ["key", "rows"], insights, {
      conflictColumns: ["key"],
      onConflict: { update: true },
    })
  );

  return { insights: insights.length };
}

module.exports = { syncInsights, toInsightRows, INSIGHT_MODELS };
