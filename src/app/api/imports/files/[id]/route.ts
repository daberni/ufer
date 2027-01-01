import { respond } from "@/server/http/respond";
import { undoFileImport } from "@/features/imports/server/import-undo-service";

export const runtime = "nodejs";

export const dynamic = "force-dynamic";

export const maxDuration = 300;

type Context = {
  params: Promise<{
    id: string;
  }>;
};

export async function DELETE(request: Request, context: Context) {
  return respond(request, async () => undoFileImport((await context.params).id), {
    access: "session"
  });
}
