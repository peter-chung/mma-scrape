# mma-scrape

[![ci](https://github.com/peter-chung/mma-scrape/actions/workflows/ci.yml/badge.svg)](https://github.com/peter-chung/mma-scrape/actions/workflows/ci.yml)

The sync service for **[FyteCenter](https://fyte-center.vercel.app)**. Each night it copies:
- UFC events, matchups, fighter stats, per-round stats, model predictions and insight tables, from the [ufc-data-pipeline](https://github.com/peter-chung/ufc-data-pipeline) BigQuery warehouse
- each fight's broadcast segment and start time, from ESPN (Main Card / Prelims / Early Prelims, matched by event date ±1 day and fighter-name pair)

It writes everything into the Supabase Postgres database that [fyte-center](https://github.com/peter-chung/fyte-center) reads, and records every run for the site's public [pipeline status page](https://fyte-center.vercel.app/status). The site only reads; this service is the only writer.

```mermaid
flowchart LR
    pipeline["ufc-data-pipeline<br/>GitHub Actions"] -->|"POST /sync<br/>(dbt results)"| sync
    bq[("BigQuery<br/>analytics")] --> sync["mma-scrape<br/>Express · Vercel"]
    espn["ESPN scoreboard API"] --> sync
    cron["cron-job.org<br/>6 AM backup"] -->|POST /sync| sync
    sync --> pg[("Supabase Postgres<br/>fightcenter schema")]
    pg --> site["fyte-center"]
```

## Design

- **One transaction for the core data.** Fighters, events, fights and per-fighter stats are written in a single transaction, so the site never sees half a sync.
  - **Wholesale replace:** stats for each synced fight are deleted and re-inserted rather than patched, so a late opponent swap can't leave a stale row behind.
  - **Cascades:** per-round stats cascade from their fight stats through a composite foreign key.
- **Optional steps can't break the core sync.** Predictions, insights and ESPN segments each run after the fights are saved. A failure is reported in the summary and recorded as a *partial* run, but the fights stay saved.
- **Every run is recorded.** `pipeline_runs` stores each run with:
  - when it ran and what triggered it (nightly pipeline, cron backup or manual)
  - its status: success, partial or failed
  - the row counts written
  - the dbt results the pipeline sends

  Recording is non-fatal too.
- **Untrusted input is narrowed.** The `/sync` body only contributes known numeric fields and dbt's freshness statuses to what's stored, so it can't put arbitrary content on the public status page.
- **Least privilege.** The service connects as `fightcenter_sync`, a role with rights only on the `fightcenter` schema, inside a Supabase project shared with another app.
  - **Public reads:** row-level security allows the public role to `select` only.
  - **Private errors:** `pipeline_runs.error` is withheld from the public through column-level grants.
- **Verified TLS.** In production, the database connection verifies Supabase's certificate against its root CA. Without it, the service refuses to start rather than send the password over an unverified connection.

## Technology

- Supabase Postgres (`pg`) for serving storage, schema in `db/migrations/`
- BigQuery (`@google-cloud/bigquery`) as the source of truth
- Express (single `POST /sync` endpoint, deployed on Vercel)
- Node's built-in test runner; CI runs the unit and integration tests on every pull request

## Database setup

FightCenter shares a Supabase project with another app, isolated in its own `fightcenter`
schema. The sync connects as a restricted role that can only access that schema.

1. In the Supabase SQL editor, create the role (don't commit the password):
   `create role fightcenter_sync login password '<strong password>';`
2. Run the files in `db/migrations/` in order in the SQL editor (or with
   `psql`) as `postgres`.
   Migrations here are applied by hand. They are not part of that project's Supabase CLI
   history, so if the other app uses `supabase db pull`/`db diff`, limit those commands
   to its own schemas. They are:
   `001` core tables, roles and RLS · `002` predictions and model metrics ·
   `003` per-round stats · `004` pipeline runs · `005` insights.
3. Set `SUPABASE_DB_URL` to the transaction-pooler URL with username
   `fightcenter_sync.<project-ref>` (see `.env.example`).
4. For fyte-center's reads, `fightcenter` is listed under Dashboard → Data API → Settings →
   Exposed schemas; it queries with `createClient(url, publishableKey, { db: { schema: "fightcenter" } })`.

## Sync

```
npm run backfill        # all history, run once locally
npm run sync            # nightly window: events from the last 30 days + upcoming
npm run sync -- --segments-only   # only re-match ESPN segment times
npm run sync -- --predictions-only   # only re-sync the model's predictions
npm run sync -- --segments-backfill [--since 2015-01-01] [--dry-run]
                        # one-time: ESPN card sections for past events that have none
npm test                # unit tests (sync mapping, run recording, segment matching, predictions)
npm run test:integration   # the API and SQL against a real Postgres (see Integration tests)
```

ESPN only keeps distinct per-section start times for past events from about 2016 on, so the
segments backfill leaves older events as a single card. It also skips events whose ESPN times
don't run main → prelims → early prelims down the card (a few old events have them out of order).
New events keep the sections they got while upcoming, so the backfill doesn't need to run again.

Events the warehouse marks `event_status = 'cancelled'` (future-dated, but gone from ufcstats'
upcoming-events page) are skipped, and deleted from Postgres if an earlier sync stored them.
This needs `fct_fights` built with `event_status` (ufc-data-pipeline).

In production, the ufc-data-pipeline GitHub Actions run (5 AM Phoenix) calls `POST /sync` with
an `x-api-key` header right after loading the warehouse; a daily [cron-job.org](https://cron-job.org)
job at 6 AM makes the same call as a backup and emails on failure. The same request triggers a
sync by hand.

See `.env.example` for the environment variables.

## Integration tests

`test/integration/` calls `POST /sync` over HTTP and checks what lands in a real Postgres. Each
run creates its own database, applies the files in `db/migrations/`, connects as the restricted
`fightcenter_sync` role and drops the database at the end. BigQuery and ESPN are replaced with
fixed responses. The tests cover:

- the API key check
- data going from the warehouse and ESPN through to each table
- running the sync twice without duplicates
- changed details, opponent swaps, dropped fights and cancelled events
- rolling back a sync that fails partway
- keeping the fights when the predictions step fails
- what the public role can and can't access

They need a local Postgres server, and refuse to run against any other host:

```
docker run --rm -d -p 5432:5432 -e POSTGRES_PASSWORD=postgres postgres:17
TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres npm run test:integration
```

## Tables (schema `fightcenter`)

- `events`: one row per ufcstats event, plus ESPN segment start times
- `fighters`: bio, physical attributes, career and UFC records, career rate stats
- `fights`: one row per fight, with `fight_order` (0 = main event) and the ESPN `card_segment`
- `fight_stats`: one row per fighter per fight (participants, results and per-fight stats)
- `fight_predictions`: the red corner's win probability per fight, from ufc-data-pipeline's
  nightly model. `pre_fight` is the latest prediction made before the fight (upcoming fights,
  and completed fights the model predicted live); `backtest` covers recent completed fights
  from before live predictions began, scored by a model trained only on earlier fights.
  Replaced on every sync.
- `model_metrics`: one row per model run, with its backtest accuracy
- `fight_round_stats`: one row per fighter per round, from `fct_fight_rounds`. Tied to its
  `fight_stats` row, so replacing a fight's stats replaces its rounds too
- `insights`: one row per ufc-data-pipeline insight model, holding its rows as a JSON array,
  for fyte-center's `/insights` page. Replaced on every sync
- `pipeline_runs`: one row per sync run (see Design), kept for 180 days. Everything but `error`
  is publicly readable

Predictions and insights sync after the fights and before ESPN segments. If either fails, the
rest of the sync is kept and the run is recorded as partial; a failed predictions step also
makes `/sync` answer 500.

RLS allows public `select` only (what fyte-center uses); writes are limited to the
`fightcenter_sync` role.

## Endpoint

#### POST /sync

Requires `x-api-key` (`ADMIN_API_KEY`, or `SCRAPER_KEY`). Runs the BigQuery sync, then the
predictions and insights syncs and the ESPN segment match, records the run, and returns a JSON
summary. The pipeline sends an optional JSON body,
`{ "trigger": "pipeline", "github_run_id": 123, "dbt": { "models": 15, "tests_passed": 49, … } }`,
which is saved with the run; a call without a body is recorded as the cron backup. Answers 500 if the
predictions step failed, or the ESPN step failed or looks broken (no ESPN events, or none
matched), even though the BigQuery part is saved.
