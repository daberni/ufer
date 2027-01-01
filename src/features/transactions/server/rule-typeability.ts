import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { transactions } from "@/server/database/schema";
import { notSplit } from "./split-repository";

/** A booking whose type rules may set: neither a person nor a link decided it. Split bookings keep their type; rules never set it. */
export const ruleTypeable = and(eq(transactions.type_source, "auto"), isNull(transactions.transfer_id), notSplit);

// Releasing a link may delete or retype its counterpart, so a link whose counterpart sits on an archived account stays frozen with it.
const counterpartOnArchivedAccount = sql`EXISTS (SELECT 1 FROM transactions other JOIN accounts other_account ON other_account.id=other.account_id WHERE other.transfer_id=${transactions.transfer_id} AND other.id<>${transactions.id} AND other_account.archived_at IS NOT NULL)`;

/** A transfer a rule typed and pairing linked automatically, whose link applying the rules may end: neither a person's type nor link, no split and no counterpart on an archived account. */
export const ruleLinkedTransfer = and(eq(transactions.type_source, "auto"), eq(transactions.transfer_source, "auto"), isNotNull(transactions.transfer_id), isNotNull(transactions.type_rule_id), notSplit, sql`NOT ${counterpartOnArchivedAccount}`);
