import { mockGuard } from "@/lib/dev-guard";
import {
  botDelMock,
  registrarEnvio,
  registrarWebhook,
  webhookRegistrado,
} from "@/server/platform/dev/telegram-mock-state";

/**
 * 081 — Imitación de la Bot API de Telegram (patrón wa-mock). El cliente real
 * apunta aquí con `TELEGRAM_BOT_API_BASE_URL=<app>/api/dev/telegram-mock` y el
 * código de producción no sabe que habla con un mock.
 *
 * Responde el contrato de la Bot API: `{ ok: true, result }` siempre. Los
 * envíos quedan en el outbox (ver `/api/dev/telegram-mock/outbox`) para que
 * el e2e afirme que la respuesta del CRM SALIÓ por Telegram.
 */
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ bot: string; method: string }> };

export async function POST(req: Request, { params }: Params) {
  const guard = mockGuard();
  if (guard) return guard;

  const { method } = await params;
  // El mock no valida el secreto del token: la prueba usa tokens de la forma
  // <bot_id>:<secreto> y el camino de producción es el mismo.
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;

  if (method === "getMe") {
    const bot = botDelMock();
    return Response.json({ ok: true, result: { id: bot.id, is_bot: true, username: bot.username } });
  }

  if (method === "setWebhook") {
    const url = typeof body.url === "string" ? body.url : "";
    const secret = typeof body.secret_token === "string" ? body.secret_token : "";
    registrarWebhook(url, secret);
    return Response.json({ ok: true, result: true });
  }

  if (method === "deleteWebhook") {
    registrarWebhook("", "");
    return Response.json({ ok: true, result: true });
  }

  if (method === "sendMessage" || method === "sendPhoto" || method === "sendDocument") {
    const chatId = String(body.chat_id ?? "");
    if (!chatId) {
      return Response.json(
        { ok: false, error_code: 400, description: "Bad Request: chat_id vacío" },
        { status: 400 }
      );
    }
    const messageId = registrarEnvio({
      method,
      chatId,
      text: typeof body.text === "string" ? body.text : null,
      photo: typeof body.photo === "string" ? body.photo : null,
      document: typeof body.document === "string" ? body.document : null,
    });
    return Response.json({ ok: true, result: { message_id: messageId } });
  }

  return Response.json(
    { ok: false, error_code: 404, description: `Not Found: método ${method}` },
    { status: 404 }
  );
}

/** Inspección rápida del alta del webhook (para depurar el e2e). */
export async function GET(_req: Request, { params }: Params) {
  const guard = mockGuard();
  if (guard) return guard;
  await params;
  return Response.json({ ok: true, result: { webhook: webhookRegistrado() } });
}
