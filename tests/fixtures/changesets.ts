import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { createClient, type Client } from "@libsql/client";
import { migrateDatabase } from "../../src/server/database/migrations";

/** Applies the first `count` checked-in changesets, so a changeset's test does not depend on the ones added after it. */
async function migrateFirst(client: Client, count: number) {
  const directory = mkdtempSync(join(tmpdir(), "ufer-changesets-"));
  const journal = JSON.parse(readFileSync("drizzle/sqlite/meta/_journal.json", "utf8"));
  const entries = journal.entries.slice(0, count);

  try {
    mkdirSync(join(directory, "meta"));

    for (const entry of entries) {
      cpSync(`drizzle/sqlite/${entry.tag}.sql`, join(directory, `${entry.tag}.sql`));
    }

    writeFileSync(join(directory, "meta/_journal.json"), JSON.stringify({
      ...journal,
      entries
    }));
    await migrateDatabase(client, directory);
  } finally {
    rmSync(directory, {
      recursive: true,
      force: true
    });
  }
}

function position(changeset: string) {
  const journal: {
    entries: {
      tag: string;
    }[];
  } = JSON.parse(readFileSync("drizzle/sqlite/meta/_journal.json", "utf8"));
  const index = journal.entries.findIndex(entry => entry.tag === changeset);

  if (index < 0) {
    throw new Error(`Unknown changeset ${changeset}`);
  }

  return index;
}

/** An in-memory database as it is right before the changeset. */
export async function databaseBefore(context: TestContext, changeset: string) {
  const client = createClient({
    url: ":memory:"
  });

  context.after(() => client.close());
  await migrateFirst(client, position(changeset));

  return client;
}

/** Applies the changesets up to and including the given one. */
export function applyThrough(client: Client, changeset: string) {
  return migrateFirst(client, position(changeset) + 1);
}
