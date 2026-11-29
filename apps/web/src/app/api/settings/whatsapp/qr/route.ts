import { apiError, withAuth } from "@/lib/api";
import { canConfigure } from "@/lib/auth/roles";
import {
  conectarPuente,
  desconectarPuente,
  estadoPuente,
  puenteQrConfig,
} from "@/server/channels/whatsapp/qr/bridge";
import {
  deleteQrConnection,
  getQrConnectionByOrg,
  markQrReconnectRequired,
} from "@/server/channels/whatsapp/qr/credentials";
import { sincronizarConexionQrDesdeEstado } from "@/server/channels/whatsapp/qr/ingest";

export const dynamic = "force-dynamic";

/**
 * 080 — La conexión por QR en Ajustes → WhatsApp.
 *
 * Solo existe si la instancia configuró el puente (`WA_QR_BRIDGE_URL` +
 * `WA_QR_BRIDGE_SECRET`); sin ellas, 404 y la UI no la menciona — el mismo
 * trato que Embedded Signup (066) da a sus variables de Meta.
 *
 * El estado que la UI pinta es el del puente (waiting_qr con su imagen, etc.)
 * combinado con la fila local: la fila es lo que habilita el envío, el puente
 * es la verdad de la sesión.
 */

export const GET = withAuth(async (session) => {
  const cfg = puenteQrConfig();
  if (!cfg) return apiError(404, "not_found", "La conexión por QR no está disponible");

  const fila = await getQrConnectionByOrg(session.organizationId);
  const vivo = await estadoPuente(cfg, session.organizationId);

  // El puente dice que la sesión dejó de servir (se cerró en el teléfono,
  // sesión expirada): la fila lo refleja para que el envío no lo intente.
  if (fila && vivo.ok && vivo.data.state === "disconnected") {
    await markQrReconnectRequired(session.organizationId);
    return Response.json({
      connection: {
        phone: fila.phone,
        pushName: fila.pushName,
        status: "reconnect_required",
      },
      puente: vivo.data,
    });
  }

  // La sesión quedó vinculada (alguien escaneó): guardar/renovar la fila.
  if (vivo.ok && vivo.data.state === "connected" && vivo.data.phone) {
    await sincronizarConexionQrDesdeEstado(session.organizationId, vivo.data);
    const renovada = await getQrConnectionByOrg(session.organizationId);
    return Response.json({
      connection: renovada
        ? {
            phone: renovada.phone,
            pushName: renovada.pushName,
            status: renovada.status,
          }
        : null,
      puente: vivo.data,
    });
  }

  return Response.json({
    connection: fila
      ? { phone: fila.phone, pushName: fila.pushName, status: fila.status }
      : null,
    puente: vivo.ok
      ? vivo.data
      : {
          state: "disconnected",
          phone: null,
          pushName: null,
          qr: null,
          lastError: vivo.message,
        },
  });
});

export const POST = withAuth(async (session) => {
  const cfg = puenteQrConfig();
  if (!cfg) return apiError(404, "not_found", "La conexión por QR no está disponible");
  if (!canConfigure(session.role)) {
    return apiError(
      403,
      "forbidden",
      "Solo quien administra la cuenta puede conectar WhatsApp"
    );
  }

  const res = await conectarPuente(cfg, session.organizationId);
  if (!res.ok) return apiError(502, "bridge_error", res.message);

  // Si el puente ya estaba conectado (sesión guardada), la fila se renueva.
  if (res.data.state === "connected" && res.data.phone) {
    await sincronizarConexionQrDesdeEstado(session.organizationId, res.data);
  }
  return Response.json({ ok: true, puente: res.data });
});

/**
 * Soltar la conexión QR: primero cierra la sesión en el puente (logout +
 * borrado de sus credenciales), después borra la fila local. Idempotente:
 * sin fila, se pide el logout igual (la sesión puede quedar huérfana tras
 * una restauración de base).
 */
export const DELETE = withAuth(async (session) => {
  const cfg = puenteQrConfig();
  if (!cfg) return apiError(404, "not_found", "La conexión por QR no está disponible");
  if (!canConfigure(session.role)) {
    return apiError(
      403,
      "forbidden",
      "Solo quien administra la cuenta puede desconectar WhatsApp"
    );
  }

  const res = await desconectarPuente(cfg, session.organizationId);
  if (!res.ok) return apiError(502, "bridge_error", res.message);
  await deleteQrConnection(session.organizationId);
  return Response.json({ ok: true });
});
