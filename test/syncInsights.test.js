const test = require("node:test");
const assert = require("node:assert/strict");
const { toInsightRows, INSIGHT_MODELS } = require("../utils/syncInsights");

test("toInsightRows unwraps BigQuery's wrapped values and keeps the rest", () => {
  assert.deepEqual(
    toInsightRows([{ year: 2026, fights: 516, decision_pct: 43.4, is_partial_year: true, as_of: { value: "2026-12-03" } }]),
    [{ year: 2026, fights: 516, decision_pct: 43.4, is_partial_year: true, as_of: "2026-12-03" }]
  );
});

test("insight keys are the lowercase names the migration accepts", () => {
  for (const key of Object.keys(INSIGHT_MODELS)) {
    assert.match(key, /^[a-z_]+$/);
  }
  assert.ok(Object.values(INSIGHT_MODELS).every((model) => model.startsWith("insight_")));
});
