import { mockGuard } from "@/lib/dev-guard";
import { outbox, resetMock } from "@/server/platform/dev/telegram-mock-state";

/**
 * 081 — El outbox del mock de Telegram: los envíos que el CRM mandó por la
 * Bot API (en orden). DELETE limpia entre corridas del arnés.
 */
export const dynamic = "force-dynamic";

export async function GET() {
  const guard = mockGuard();
  if (guard) return guard;
  return Response.json({ outbox: outbox() });
}

export async function DELETE() {
  const guard = mockGuard();
  if (guard) return guard;
  resetMock();
  return Response.json({ ok: true });
}
