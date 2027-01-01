import { HttpError } from "@/lib/errors";
import { syncLease, withLease } from "@/server/jobs/lease";
import { listFileImports, undoImport } from "./import-undo-repository";

export function readFileImports() {
  return listFileImports();
}

/** Undoes a file import under the lease imports and syncs hold, since both decide on the bookings it deletes. */
export async function undoFileImport(id: string) {
  const undone = await withLease(syncLease, "A sync or import is running. Undo the import after it has finished.", () => undoImport(id));

  if (!undone) {
    throw new HttpError(404, "Import not found.");
  }

  return undone;
}
