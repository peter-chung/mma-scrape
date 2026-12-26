// Runs the real API against a real Postgres: POST /sync over HTTP, the actual
// SQL and migrations, and the restricted role used in production. Only the two
// outside services, BigQuery and ESPN, are replaced with fixed responses.
const test = require("node:test");
const assert = require("node:assert/strict");
const { BigQuery } = require("@google-cloud/bigquery");
const { Client } = require("pg");
const { createTestDatabase } = require("./database");

const API_KEY = "test-key";
const ESPN_HOST = "site.api.espn.com";

const DAY_MS = 24 * 60 * 60 * 1000;
const dateFromToday = (days) => new Date(Date.now() + days * DAY_MS).toISOString().slice(0, 10);
const PAST = dateFromToday(-7);
const UPCOMING = dateFromToday(14);
const MAIN_CARD = `${UPCOMING}T22:00:00.000Z`;
const PRELIMS = `${UPCOMING}T20:00:00.000Z`;

const realFetch = globalThis.fetch;

let database;
let admin;
let server;
let closePool;
let warehouse;
let espn;

// The warehouse as the pipeline leaves it: one completed fight and two upcoming.
function defaultWarehouse() {
  return {
    fct_fights: [
      fight("past-1", "past", PAST, "alice", "bella", {
        event_completed: true,
        winner_fighter_id: "alice",
        fighter_1_result: "W",
        fighter_2_result: "L",
        fighter_1_sig_str_landed: 50,
        fighter_2_sig_str_landed: 20,
      }),
      fight("next-1", "next", UPCOMING, "carla", "dana"),
      fight("next-2", "next", UPCOMING, "erin", "fiona", { fight_order: 1 }),
    ],
    fct_fight_rounds: [
      round("past-1", "alice", 1, 1, 30),
      round("past-1", "alice", 1, 2, 20),
      round("past-1", "bella", 2, 1, 15),
      round("past-1", "bella", 2, 2, 5),
    ],
    dim_fighters: ["alice", "bella", "carla", "dana", "erin", "fiona", "gina"].map((id) => ({
      fighter_id: id,
      first_name: id[0].toUpperCase() + id.slice(1),
      last_name: "Test",
    })),
    fight_predictions: [
      prediction("next-1", "carla", "dana", 0.7),
      prediction("not-synced", "x", "y", 0.5),
    ],
    model_metrics: [{ run_at: { value: `${PAST}T12:00:00.000Z` }, model_version: "v1", accuracy: 0.63 }],
    insight: [{ year: 2026, finish_rate: 0.5 }],
  };
}

function fight(fight_id, event_id, date, fighter_1_id, fighter_2_id, extra = {}) {
  return {
    fight_id,
    event_id,
    event_name: `Event ${event_id}`,
    event_date: { value: date },
    event_status: "scheduled",
    event_completed: false,
    fight_order: 0,
    fighter_1_id,
    fighter_2_id,
    ...extra,
  };
}

function round(fight_id, fighter_id, corner, number, sig_str_landed) {
  return { fight_id, fighter_id, corner, round: number, sig_str_landed };
}

function prediction(fight_id, red_fighter_id, blue_fighter_id, red_win_prob) {
  return {
    fight_id,
    red_fighter_id,
    blue_fighter_id,
    red_win_prob,
    kind: "pre_fight",
    model_version: "v1",
    predicted_at: { value: `${PAST}T12:00:00.000Z` },
  };
}

function defaultEspn() {
  return [
    {
      id: "1",
      name: "Event next",
      status: { type: { state: "pre" } },
      competitions: [bout(PRELIMS, "Erin Test", "Fiona Test"), bout(MAIN_CARD, "Carla Test", "Dana Test")],
    },
  ];
}

function bout(date, first, second) {
  return {
    date,
    competitors: [
      { order: 1, athlete: { fullName: first } },
      { order: 2, athlete: { fullName: second } },
    ],
  };
}

// Answers each query with the rows of the table it reads from.
async function fakeBigQuery({ query, params }) {
  const name = query.match(/`[^`]*\.([a-z_]+)`/)[1].replace(/^insight_.*/, "insight");
  const rows = warehouse[name.replace("_log", "")];

  if (rows instanceof Error) {
    throw rows;
  }
  return [params?.ids ? rows.filter((row) => params.ids.includes(row.fighter_id)) : rows];
}

async function fakeFetch(url, options) {
  if (new URL(url).hostname !== ESPN_HOST) {
    return realFetch(url, options);
  }
  return Response.json({ events: espn });
}

function postSync({ key = API_KEY, body } = {}) {
  return realFetch(`http://127.0.0.1:${server.address().port}/sync`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(key && { "x-api-key": key }) },
    body: body && JSON.stringify(body),
  });
}

async function select(sql) {
  return (await admin.query(sql)).rows;
}

async function count(table) {
  return (await select(`select count(*)::int as n from fightcenter.${table}`))[0].n;
}

/** Runs `callback` as the public role fyte-center reads with. */
async function asPublic(callback) {
  await admin.query("set role anon");
  try {
    return await callback();
  } finally {
    await admin.query("reset role");
  }
}

test.before(async () => {
  database = await createTestDatabase();

  // Set before loading the app, so a developer's .env.local can't override them.
  process.env.SUPABASE_DB_URL = database.syncUrl;
  process.env.DB_SCHEMA = "fightcenter";
  process.env.ADMIN_API_KEY = API_KEY;

  test.mock.method(BigQuery.prototype, "query", fakeBigQuery);
  test.mock.method(globalThis, "fetch", fakeFetch);
  test.mock.method(console, "log", () => {});
  test.mock.method(console, "warn", () => {});
  test.mock.method(console, "error", () => {});

  ({ closePool } = require("../../utils/db"));
  const app = require("../../index");
  server = await new Promise((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });

  admin = new Client({ connectionString: database.adminUrl });
  await admin.connect();
});

test.after(async () => {
  await new Promise((resolve) => (server ? server.close(resolve) : resolve()));
  await closePool?.();
  await admin?.end();
  await database?.drop();
});

test.beforeEach(async () => {
  warehouse = defaultWarehouse();
  espn = defaultEspn();
  await admin.query(`
    truncate fightcenter.events, fightcenter.fighters, fightcenter.fights, fightcenter.fight_stats,
      fightcenter.fight_round_stats, fightcenter.fight_predictions, fightcenter.model_metrics,
      fightcenter.insights, fightcenter.pipeline_runs
  `);
});

test("POST /sync refuses a missing or wrong API key and writes nothing", async () => {
  assert.equal((await postSync({ key: null })).status, 401);
  assert.equal((await postSync({ key: "wrong" })).status, 401);
  assert.equal(await count("events"), 0);
  assert.equal(await count("pipeline_runs"), 0);
});

test("POST /sync carries the warehouse and ESPN data through to Postgres", async () => {
  const response = await postSync({
    body: { trigger: "pipeline", github_run_id: 123, dbt: { models: 17, tests_passed: 63, note: "dropped" } },
  });
  const summary = await response.json();

  assert.equal(response.status, 200, JSON.stringify(summary));
  assert.equal(summary.bigquery.fights, 3);

  assert.deepEqual(
    await select(`
      select f.fight_id, s.corner, s.fighter_id, s.result, s.sig_str_landed
      from fightcenter.fights f join fightcenter.fight_stats s using (fight_id)
      where f.fight_id = 'past-1' order by s.corner
    `),
    [
      { fight_id: "past-1", corner: 1, fighter_id: "alice", result: "W", sig_str_landed: 50 },
      { fight_id: "past-1", corner: 2, fighter_id: "bella", result: "L", sig_str_landed: 20 },
    ]
  );
  assert.equal(await count("fight_round_stats"), 4);

  // The prediction for a fight Postgres doesn't have is skipped.
  assert.deepEqual(await select("select fight_id, red_win_prob from fightcenter.fight_predictions"), [
    { fight_id: "next-1", red_win_prob: 0.7 },
  ]);
  assert.equal(await count("insights"), 4);

  assert.deepEqual(
    await select(`
      select fight_id, card_segment, segment_start from fightcenter.fights
      where event_id = 'next' order by fight_order
    `),
    [
      { fight_id: "next-1", card_segment: "main", segment_start: new Date(MAIN_CARD) },
      { fight_id: "next-2", card_segment: "prelims", segment_start: new Date(PRELIMS) },
    ]
  );

  const [run] = await select("select status, trigger, github_run_id, dbt from fightcenter.pipeline_runs");
  assert.deepEqual(run, {
    status: "success",
    trigger: "pipeline",
    github_run_id: "123",
    dbt: { models: 17, tests_passed: 63 },
  });
});

test("running the sync twice leaves the same rows, not duplicates", async () => {
  const tables = ["events", "fighters", "fights", "fight_stats", "fight_round_stats", "fight_predictions"];
  const counts = () => Promise.all(tables.map(count));

  assert.equal((await postSync()).status, 200);
  const first = await counts();
  assert.equal((await postSync()).status, 200);

  assert.deepEqual(await counts(), first);
  assert.equal(await count("pipeline_runs"), 2);
});

test("a later sync applies changed details, opponent swaps, dropped fights and cancelled events", async () => {
  await postSync();

  // Dana is out and Gina is in, at a new weight; next-2 is off the card.
  warehouse.fct_fights = [
    warehouse.fct_fights[0],
    fight("next-1", "next", UPCOMING, "carla", "gina", { weight_class: "Catch Weight" }),
  ];
  espn[0].competitions = [bout(MAIN_CARD, "Carla Test", "Gina Test")];
  assert.equal((await postSync()).status, 200);

  assert.deepEqual(
    await select("select fighter_id from fightcenter.fight_stats where fight_id = 'next-1' order by corner"),
    [{ fighter_id: "carla" }, { fighter_id: "gina" }]
  );
  assert.deepEqual(
    await select("select weight_class from fightcenter.fights where fight_id = 'next-1'"),
    [{ weight_class: "Catch Weight" }]
  );
  assert.deepEqual(await select("select 1 from fightcenter.fights where fight_id = 'next-2'"), []);
  assert.deepEqual(await select("select 1 from fightcenter.fight_stats where fight_id = 'next-2'"), []);

  // Then the whole event is cancelled.
  warehouse.fct_fights[1].event_status = "cancelled";
  await postSync();

  assert.deepEqual(await select("select event_id from fightcenter.events"), [{ event_id: "past" }]);
  assert.deepEqual(await select("select fight_id from fightcenter.fights"), [{ fight_id: "past-1" }]);
  assert.equal(await count("fight_predictions"), 0);
});

test("a sync that fails partway rolls back and keeps the previous data", async () => {
  await postSync();

  // Round 11 breaks a check constraint on fight_round_stats, the last insert:
  // by then the new winner and the emptied fight_stats are already written.
  warehouse.fct_fights[0].winner_fighter_id = "bella";
  warehouse.fct_fight_rounds.push(round("past-1", "alice", 1, 11, 1));
  assert.equal((await postSync()).status, 500);

  assert.deepEqual(
    await select("select winner_fighter_id from fightcenter.fights where fight_id = 'past-1'"),
    [{ winner_fighter_id: "alice" }]
  );
  assert.equal(await count("fight_stats"), 6);
  assert.equal(await count("fight_round_stats"), 4);

  const runs = await select("select status, error from fightcenter.pipeline_runs order by id");
  assert.deepEqual(runs.map((run) => run.status), ["success", "failed"]);
  assert.match(runs[1].error, /check constraint/);
});

test("a failed predictions step answers 500 but keeps the fights", async () => {
  warehouse.fight_predictions = new Error("BigQuery is down");
  const response = await postSync();

  assert.equal(response.status, 500);
  assert.equal((await response.json()).predictions.error, "BigQuery is down");
  assert.equal(await count("fights"), 3);
  assert.deepEqual(await select("select status, trigger from fightcenter.pipeline_runs"), [
    { status: "partial", trigger: "cron" },
  ]);
});

test("the public role can read the data but not change it or see run errors", async () => {
  await postSync();
  const denied = { code: "42501" }; // insufficient_privilege

  await asPublic(async () => {
    assert.equal(await count("fights"), 3);
    assert.equal((await select("select status from fightcenter.pipeline_runs")).length, 1);

    await assert.rejects(select("select error from fightcenter.pipeline_runs"), denied);
    await assert.rejects(select("delete from fightcenter.fights"), denied);
    await assert.rejects(select("update fightcenter.events set name = 'x'"), denied);
  });
});
