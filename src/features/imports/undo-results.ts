/** Why undoing an import keeps a booking it created: a person linked or split it, a trade uses it, it belongs to a bank connection, or its account or linked account is archived. */
export const keptReasons = ["linked", "split", "trade", "bank", "archived"] as const;

export type KeptReason = typeof keptReasons[number];

/** Bookings undoing keeps, by reason; reasons without bookings are left out. */
export type KeptBookings = Partial<Record<KeptReason, number>>;

/** A file import with the bookings it created that still exist. */
export type FileImport = {
  id: string;
  file_name: string;
  imported_at: string;
  accounts: string[];
  /** Bookings undoing deletes. */
  removable: number;
  kept: KeptBookings;
};

export type UndoneImport = {
  removed: number;
  kept: KeptBookings;
};
