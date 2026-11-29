import { getDb, schema } from "@/lib/db";
import { newId } from "@/lib/db/ids";
import { scoped } from "@/lib/db/tenant";

/**
 * 080 — La fila de la conexión QR de la organización (`qr_connection`).
 *
 * La sesión cifrada vive en el puente; aquí solo queda lo que la bandeja y
 * el wizard muestran: el número, su nombre de perfil y el estado.
 */

export type QrConnection = {
  id: string;
  organizationId: string;
  phone: string;
  pushName: string | null;
  status: "connected" | "reconnect_required";
};

type Row = typeof schema.qrConnection.$inferSelect;

function toConnection(row: Row): QrConnection {
  return {
    id: row.id,
    organizationId: row.organizationId,
    phone: row.phone,
    pushName: row.pushName,
    status: row.status,
  };
}

export async function getQrConnectionByOrg(
  organizationId: string
): Promise<QrConnection | null> {
  const db = getDb();
  const rows = await db
    .select()
    .from(schema.qrConnection)
    .where(scoped(schema.qrConnection.organizationId, organizationId))
    .limit(1);
  return rows[0] ? toConnection(rows[0]) : null;
}

/** Guarda (o renueva) la conexión QR al quedar vinculada la sesión. */
export async function saveQrConnection(input: {
  organizationId: string;
  phone: string;
  pushName?: string | null;
}): Promise<void> {
  const db = getDb();
  await db
    .insert(schema.qrConnection)
    .values({
      id: newId("qrConnection"),
      organizationId: input.organizationId,
      phone: input.phone,
      pushName: input.pushName ?? null,
      status: "connected",
    })
    .onConflictDoUpdate({
      target: [schema.qrConnection.organizationId],
      set: {
        phone: input.phone,
        pushName: input.pushName ?? null,
        status: "connected",
        updatedAt: new Date(),
      },
    });
}

/** El puente reportó que la sesión dejó de servir (expiró, se cerró, etc.). */
export async function markQrReconnectRequired(
  organizationId: string
): Promise<void> {
  const db = getDb();
  await db
    .update(schema.qrConnection)
    .set({ status: "reconnect_required", updatedAt: new Date() })
    .where(scoped(schema.qrConnection.organizationId, organizationId));
}

/**
 * Suelta la conexión QR. El puente ya cerró su sesión (lo hace la ruta antes
 * de llamar aquí). No toca conversaciones, contactos ni leads: son de la
 * organización, no de la conexión. Idempotente: sin fila, no hay nada.
 */
export async function deleteQrConnection(organizationId: string): Promise<void> {
  const db = getDb();
  await db
    .delete(schema.qrConnection)
    .where(scoped(schema.qrConnection.organizationId, organizationId));
}
