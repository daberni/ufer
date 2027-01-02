import { and, eq, gt, isNull, ne, sql } from "drizzle-orm";
import { bookableAccount } from "@/features/transactions/server/booking-accounts";
import { Temporal } from "temporal-polyfill";
import { existingTransactionsAs } from "@/server/database/existing-transactions";
import { database } from "@/server/database/connection";
import type { AuthContext } from "@/server/security/session";
import { accounts, requisitions } from "@/server/database/schema";
import { timestamp } from "@/lib/time";
import { HttpError } from "@/lib/errors";
import { withTransaction } from "@/server/database/transaction";
import { findConnectTarget } from "./bank-account-repository";

export type ConnectionRemoval = {
  outcome: "missing";
} | {
  outcome: "authorizing";
} | {
  outcome: "removed";
  retainedAccounts: number;
  /** Names of the accounts that stayed active because archiving needs a balance of 0. */
  notArchived: string[];
};

export type AuthorizationRecord = {
  id: string;
  bank: string;
  country: string;
  stateHash: string;
  browserHash: string;
  authorizationId: string;
  targetAccountId: string | null;
  actor: AuthContext;
};

/** A manual account that is neither archived nor linked, which an authorization may connect. */
export async function findConnectableAccount(id: string) {
  const db = await database();

  return db.select({
    id: accounts.id
  }).from(accounts).where(and(eq(accounts.id, id), eq(accounts.provider, "manual"), bookableAccount, isNull(accounts.requisition_id), isNull(accounts.archived_at))).get();
}

/** Records the authorization, or returns false when its target account is no longer an active manual account. */
export async function insertAuthorization(record: AuthorizationRecord) {
  return withTransaction(async tx => {
    // The target is read again here because it may have changed while the provider requests ran.
    if (record.targetAccountId && !(await findConnectTarget(tx, record.targetAccountId))) {
      return false;
    }

    await tx.insert(requisitions).values({
      id: record.id,
      workspace_id: record.actor.workspaceId,
      initiated_by_user_id: record.actor.userId,
      auth_session_id: record.actor.sessionId,
      bank_name: record.bank,
      bank_country: record.country,
      state_hash: record.stateHash,
      browser_hash: record.browserHash,
      state_expires_at: timestamp(Temporal.Now.instant().add({
        minutes: 15
      })),
      authorization_id: record.authorizationId,
      target_account_id: record.targetAccountId
    });

    return true;
  });
}

function pendingAuthorization(stateHash: string, browserHash: string, actor: AuthContext, now: string) {
  return and(eq(requisitions.workspace_id, actor.workspaceId), eq(requisitions.initiated_by_user_id, actor.userId), eq(requisitions.auth_session_id, actor.sessionId), eq(requisitions.state_hash, stateHash), eq(requisitions.browser_hash, browserHash), isNull(requisitions.used_at), gt(requisitions.state_expires_at, now), eq(requisitions.status, "PENDING"));
}

export async function consumeAuthorization(stateHash: string, browserHash: string, actor: AuthContext) {
  const db = await database();

  const now = timestamp();

  return db.update(requisitions).set({
    used_at: now,
    status: "EXCHANGING"
  }).where(pendingAuthorization(stateHash, browserHash, actor, now)).returning().get();
}

export async function cancelPendingAuthorization(stateHash: string, browserHash: string, actor: AuthContext) {
  const db = await database();

  const now = timestamp();

  await db.update(requisitions).set({
    used_at: now,
    status: "ERROR",
    error: "The bank authorization was cancelled."
  }).where(pendingAuthorization(stateHash, browserHash, actor, now));
}

export async function clearRevokedSession(id: string, sessionCipher: string) {
  const db = await database();

  await db.update(requisitions).set({
    session_cipher: null
  }).where(and(eq(requisitions.id, id), eq(requisitions.session_cipher, sessionCipher)));
}

// The connection stays EXCHANGING until its accounts are mapped, so removal cannot interleave between the two steps.
export async function saveBankSession(id: string, ciphertext: string, validUntil: string | null) {
  const db = await database();

  const saved = await db.update(requisitions).set({
    session_cipher: ciphertext,
    valid_until: validUntil,
    error: null
  }).where(and(eq(requisitions.id, id), eq(requisitions.status, "EXCHANGING"))).returning({
    id: requisitions.id
  });

  return saved.length === 1;
}

export async function expireConnection(id: string) {
  const db = await database();

  await db.update(requisitions).set({
    status: "EXPIRED"
  }).where(eq(requisitions.id, id));
}

/** Expires a connection whose session the provider reports as ended; that session needs no revocation, so its ID is deleted. */
export async function expireEndedSession(id: string) {
  const db = await database();

  await db.update(requisitions).set({
    status: "EXPIRED",
    session_cipher: null
  }).where(eq(requisitions.id, id));
}

export async function recordEmptyConnection(id: string) {
  const db = await database();

  await db.update(requisitions).set({
    error: "No accounts were authorized. Link the accounts in the provider control panel first, then reconnect."
  }).where(and(eq(requisitions.id, id), ne(requisitions.status, "REMOVED")));
}

export async function recordConnectionFailure(id: string, error: string) {
  const db = await database();

  await db.update(requisitions).set({
    status: "ERROR",
    error
  }).where(and(eq(requisitions.id, id), ne(requisitions.status, "REMOVED")));
}

/** Reads the removal preconditions without changing a connection while the user waits for provider revocation. */
export async function prepareConnectionRemoval(id: string, exchangeCutoff: Temporal.Instant) {
  const db = await database();

  const scope = and(eq(requisitions.id, id), ne(requisitions.status, "REMOVED"));
  const connection = await db.select().from(requisitions).where(scope).get();

  if (!connection) {
    return {
      outcome: "missing" as const
    };
  }

  const exchanging = connection.status === "EXCHANGING" && connection.used_at !== null && Temporal.Instant.compare(Temporal.Instant.from(connection.used_at), exchangeCutoff) > 0;

  if (exchanging) {
    return {
      outcome: "authorizing" as const
    };
  }

  return {
    outcome: "ready" as const,
    sessionCipher: connection.session_cipher
  };
}

/** A callback's one-shot cleanup failed: keep the credential and make the explicit removal action discoverable. */
export async function recordRevocationFailure(id: string) {
  const db = await database();

  await db.update(requisitions).set({
    error: "The bank authorization could not be revoked. Remove this connection to retry."
  }).where(and(eq(requisitions.id, id), ne(requisitions.status, "REMOVED")));
}

// Accounts become manual accounts only after confirmed provider revocation, keeping their history and bank identifiers for a later connection; a given archive time also archives those whose balance is 0.
export async function removeConnection(id: string, exchangeCutoff: Temporal.Instant, expectedSessionCipher: string | null, archivedAt: string | null = null): Promise<ConnectionRemoval> {
  const db = await database();

  return db.transaction(async tx => {
    const scope = and(eq(requisitions.id, id), ne(requisitions.status, "REMOVED"));
    const connection = await tx.select({
      status: requisitions.status,
      used_at: requisitions.used_at,
      session_cipher: requisitions.session_cipher
    }).from(requisitions).where(scope).get();

    if (!connection) {
      return {
        outcome: "missing"
      };
    }

    const exchanging = connection.status === "EXCHANGING" && connection.used_at !== null && Temporal.Instant.compare(Temporal.Instant.from(connection.used_at), exchangeCutoff) > 0;

    if (exchanging) {
      return {
        outcome: "authorizing"
      };
    }

    const expectedSession = expectedSessionCipher === null ? isNull(requisitions.session_cipher) : eq(requisitions.session_cipher, expectedSessionCipher);
    // A callback may finish after preflight. Reserve removal only for the exact session that was checked or revoked, before detaching accounts.
    const removed = await tx.update(requisitions).set({
      status: "REMOVED",
      session_cipher: null,
      valid_until: null,
      error: null
    }).where(and(scope, eq(requisitions.status, connection.status), expectedSession)).returning({
      id: requisitions.id
    });

    if (!removed.length) {
      throw new HttpError(409, "The bank connection changed during removal. Try again.");
    }

    // The balance is the sum of the visible bookings, 0 without any.
    const zeroBalance = sql`COALESCE((SELECT SUM(t.amount_minor) FROM ${existingTransactionsAs("t")} WHERE t.account_id=${accounts.id} AND t.suppressed_at IS NULL),0)=0`;
    const detached = await tx.update(accounts).set({
      provider: "manual",
      provider_uid: null,
      requisition_id: null,
      sync_error: null,
      ...(archivedAt ? {
        archived_at: sql`CASE WHEN ${zeroBalance} THEN COALESCE(${accounts.archived_at},${archivedAt}) ELSE ${accounts.archived_at} END`
      } : {})
    }).where(eq(accounts.requisition_id, id)).returning({
      name: accounts.name,
      archived_at: accounts.archived_at
    });

    return {
      outcome: "removed",
      retainedAccounts: detached.length,
      notArchived: archivedAt ? detached.filter(account => account.archived_at === null).map(account => account.name) : []
    };
  });
}
