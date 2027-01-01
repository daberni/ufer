import { respond } from "@/server/http/respond";
import { readJson } from "@/server/http/request-body";
import { linkTradeSettlement, unlinkTradeSettlement } from "@/features/securities/server/trade-settlement-service";

export const runtime = "nodejs";

export const dynamic = "force-dynamic";

type Context = {
  params: Promise<{
    id: string
  }>;
};

export async function PUT(request: Request, context: Context) {
  return respond(request, async () => {
    const { id } = await context.params;

    return linkTradeSettlement(id, await readJson(request));
  }, {
    access: "session"
  });
}

export async function DELETE(request: Request, context: Context) {
  return respond(request, async () => unlinkTradeSettlement((await context.params).id), {
    access: "session"
  });
}
