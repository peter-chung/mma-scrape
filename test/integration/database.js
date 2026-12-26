// A throwaway Postgres database for the integration tests, built from the real
// migrations. TEST_DATABASE_URL points at a local server and a user that can
// create databases and roles, e.g. postgres://postgres:postgres@localhost:5432/postgres
const fs = require("node:fs");
const path = require("node:path");
const { Client } = require("pg");

const MIGRATIONS_DIR = path.join(__dirname, "../../db/migrations");
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const SYNC_PASSWORD = "integration-test";

// Roles the migrations expect: Supabase creates the first two, and 001's header
// comment covers the third. Roles belong to the server, so they may exist already.
const CREATE_ROLES = `
  do $$
  begin
    if not exists (select 1 from pg_roles where rolname = 'anon') then
      create role anon nologin;
    end if;
    if not exists (select 1 from pg_roles where rolname = 'authenticated') then
      create role authenticated nologin;
    end if;
    if not exists (select 1 from pg_roles where rolname = 'fightcenter_sync') then
      create role fightcenter_sync login;
    end if;
  end
  $$;
  alter role fightcenter_sync login password '${SYNC_PASSWORD}';
`;

function getServerUrl() {
  if (!process.env.TEST_DATABASE_URL) {
    throw new Error("Set TEST_DATABASE_URL to a local Postgres server (see README)");
  }

  const url = new URL(process.env.TEST_DATABASE_URL);
  // The tests create roles and databases, so never let them near a hosted one.
  if (!LOCAL_HOSTS.has(url.hostname)) {
    throw new Error(`TEST_DATABASE_URL must be a local server, not ${url.hostname}`);
  }
  return url;
}

async function withClient(url, callback) {
  const client = new Client({ connectionString: url.toString() });
  await client.connect();
  try {
    return await callback(client);
  } finally {
    await client.end();
  }
}

/**
 * Creates the database and applies every migration in order.
 *
 * @returns {Promise<{ adminUrl: string, syncUrl: string, drop: () => Promise<void> }>}
 *   syncUrl logs in as the restricted role the app uses in production
 */
async function createTestDatabase() {
  const serverUrl = getServerUrl();
  const name = `mma_scrape_test_${process.pid}`;

  await withClient(serverUrl, async (client) => {
    await client.query(CREATE_ROLES);
    await client.query(`drop database if exists ${name} with (force)`);
    await client.query(`create database ${name}`);
  });

  const adminUrl = new URL(serverUrl);
  adminUrl.pathname = `/${name}`;

  await withClient(adminUrl, async (client) => {
    for (const file of fs.readdirSync(MIGRATIONS_DIR).sort()) {
      await client.query(fs.readFileSync(path.join(MIGRATIONS_DIR, file), "utf8"));
    }
  });

  const syncUrl = new URL(adminUrl);
  syncUrl.username = "fightcenter_sync";
  syncUrl.password = SYNC_PASSWORD;
  syncUrl.searchParams.set("sslmode", "disable");

  return {
    adminUrl: adminUrl.toString(),
    syncUrl: syncUrl.toString(),
    drop: () =>
      withClient(serverUrl, (client) => client.query(`drop database ${name} with (force)`)),
  };
}

module.exports = { createTestDatabase };
