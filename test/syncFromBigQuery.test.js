const test = require("node:test");
const assert = require("node:assert/strict");
const {
  toFightStatsRows,
  toFightRoundStatsRows,
  splitCancelledEvents,
} = require("../utils/syncFromBigQuery");

test("splitCancelledEvents drops cancelled events' fights and lists their ids", () => {
  const { fightRows, cancelledEventIds } = splitCancelledEvents([
    { fight_id: "a1", event_id: "a", event_status: "upcoming" },
    { fight_id: "b1", event_id: "b", event_status: "cancelled" },
    { fight_id: "b2", event_id: "b", event_status: "cancelled" },
    { fight_id: "c1", event_id: "c", event_status: "completed" },
  ]);

  assert.deepEqual(fightRows.map((row) => row.fight_id), ["a1", "c1"]);
  assert.deepEqual(cancelledEventIds, ["b"]);
});

test("splitCancelledEvents fails clearly when fct_fights predates event_status", () => {
  assert.throws(() => splitCancelledEvents([{ fight_id: "a1", event_id: "a" }]), /dbt run/);
});

test("toFightStatsRows builds one row per corner", () => {
  const rows = toFightStatsRows({
    fight_id: "f1",
    fighter_1_id: "a",
    fighter_2_id: "b",
    fighter_1_result: "W",
    fighter_2_result: "L",
    fighter_1_knockdowns: 1,
  });

  assert.deepEqual(
    rows.map(({ fighter_id, corner, result }) => ({ fighter_id, corner, result })),
    [
      { fighter_id: "a", corner: 1, result: "W" },
      { fighter_id: "b", corner: 2, result: "L" },
    ]
  );
  assert.equal(rows[0].knockdowns, 1);
});

test("toFightStatsRows skips a corner with no fighter (opponent TBD)", () => {
  assert.deepEqual(
    toFightStatsRows({ fight_id: "f2", fighter_1_id: "a", fighter_2_id: null }).map(
      ({ fighter_id, corner }) => ({ fighter_id, corner })
    ),
    [{ fighter_id: "a", corner: 1 }]
  );
  assert.deepEqual(
    toFightStatsRows({ fight_id: "f3", fighter_1_id: null, fighter_2_id: "b" }).map(
      ({ fighter_id, corner }) => ({ fighter_id, corner })
    ),
    [{ fighter_id: "b", corner: 2 }]
  );
});

test("toFightRoundStatsRows keeps round stats and drops warehouse-only columns", () => {
  const [row] = toFightRoundStatsRows(
    [
      {
        fight_round_id: "f1-1-2",
        fight_id: "f1",
        event_id: "e1",
        fighter_id: "a",
        corner: 1,
        round: 2,
        sig_str_landed: 12,
        sig_str_attempted: 20,
        knockdowns: 1,
        event_date: { value: "2026-01-01" },
        event_status: "completed",
      },
    ],
    [{ fight_id: "f1", fighter_id: "a" }]
  );

  assert.equal(row.round, 2);
  assert.equal(row.corner, 1);
  assert.equal(row.sig_str_landed, 12);
  assert.equal(row.knockdowns, 1);
  assert.ok(!("fight_round_id" in row));
  assert.ok(!("event_date" in row));
  assert.ok(!("result" in row));
  assert.ok(!("sig_str_pct" in row));
});

test("toFightRoundStatsRows drops rounds for fighters not in this sync's fight_stats", () => {
  const rows = toFightRoundStatsRows(
    [
      { fight_id: "f1", fighter_id: "a", corner: 1, round: 1 },
      // the fighter on this corner changed since the fight was scraped
      { fight_id: "f1", fighter_id: "old", corner: 2, round: 1 },
      // a fight outside the synced set
      { fight_id: "f9", fighter_id: "a", corner: 1, round: 1 },
    ],
    [
      { fight_id: "f1", fighter_id: "a" },
      { fight_id: "f1", fighter_id: "b" },
    ]
  );

  assert.deepEqual(
    rows.map(({ fight_id, fighter_id }) => `${fight_id}|${fighter_id}`),
    ["f1|a"]
  );
});
