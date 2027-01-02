import { isNull } from "drizzle-orm";
import { transactions } from "@/server/database/schema";

/** Condition on `transactions` for bookings a person has not deleted. A deleted imported booking stays stored only so that later imports skip its row; it is also suppressed, so queries for shown bookings need no second condition. */
export const notDeleted = isNull(transactions.deleted_at);
