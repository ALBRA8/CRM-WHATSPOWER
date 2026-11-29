import { consumirFirma, puenteQrConfig } from "@/server/channels/whatsapp/qr/bridge";
import { recibirEvento } from "@/server/channels/webhooks/recibir";

/**
 * 080 — Webhook privado del puente QR (`services/qr-bridge`).
 *
 * El puente entrega cada evento de la sesión (mensajes entrantes, acuses,
 * echos del teléfono) en el mismo objeto `value` que manda Meta, con el
 * `orgId` de la sesión en el cuerpo. La autenticación es la firma HMAC del
 * contrato del puente:
 *
 *   X-Timestamp:  unix (segundos)
 *   X-Signature:  HMAC-SHA256(cuerpo + timestamp, WA_QR_BRIDGE_SECRET)
 *
 * con ventana de ±300 s. Sin la variable o con la firma inválida: 404/401 sin
 * efectos — igual que la ruta de Meta con su verify token.
 *
 * Después de validar entra por el mismo camino que Meta (047): el evento se
 * guarda ANTES de responder 200 y se procesa fuera de la ruta; si falla, el
 * barrido lo reintenta.
 */
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const cfg = puenteQrConfig();
  // La superficie entera responde 404 cuando la instancia no tiene el puente.
  if (!cfg) return new Response(null, { status: 404 });

  const rawBody = await req.text();
  if (!consumirFirma(rawBody, req.headers.get("x-timestamp"), req.headers.get("x-signature"), cfg.secret)) {
    return new Response(null, { status: 401 });
  }

  let payload: unknown;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    // cuerpo ilegible: se responde 200 para que el puente no martille
    return Response.json({ received: true });
  }

  return recibirEvento("whatsapp_qr", payload, rawBody, "wa-qr");
}
