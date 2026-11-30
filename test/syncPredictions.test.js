const test = require("node:test");
const assert = require("node:assert/strict");
const { toPredictionRow, toMetricsRow } = require("../utils/syncPredictions");

test("toPredictionRow unwraps BigQuery's timestamp", () => {
  const row = toPredictionRow({
    fight_id: "f1",
    red_fighter_id: "a",
    blue_fighter_id: "b",
    red_win_prob: 0.6123,
    kind: "pre_fight",
    model_version: "v2",
    predicted_at: { value: "2026-11-30T19:29:42.683467Z" },
  });

  assert.equal(row.predicted_at, "2026-11-30T19:29:42.683467Z");
  assert.equal(row.red_win_prob, 0.6123);
  assert.equal(row.kind, "pre_fight");
});

test("toMetricsRow keeps only the synced columns, unwrapping dates", () => {
  const row = toMetricsRow({
    run_at: { value: "2026-11-30T19:29:42.683467Z" },
    model_version: "v2",
    test_start: { value: "2024-01-01" },
    accuracy: 0.6352,
    not_a_column: 1,
  });

  assert.equal(row.run_at, "2026-11-30T19:29:42.683467Z");
  assert.equal(row.test_start, "2024-01-01");
  assert.equal(row.accuracy, 0.6352);
  assert.equal(row.brier, undefined);
  assert.ok(!("not_a_column" in row));
});
