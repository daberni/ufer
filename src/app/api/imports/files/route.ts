import { respond } from "@/server/http/respond";
import { readFileImports } from "@/features/imports/server/import-undo-service";

export const runtime = "nodejs";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return respond(request, () => readFileImports(), {
    access: "session"
  });
}
