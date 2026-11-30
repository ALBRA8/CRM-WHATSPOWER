import { index, integer, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { contact, organization } from "@/lib/db/schema";

/**
 * Adaptación de EJEMPLO «cotizaciones» (PARTE A.4, D-037): la referencia
 * ejecutable de CONTEXTO CRM/09_KNOWLEDGE/GUIA_EXTENSION.md.
 *
 * Reglas de la guía §1.1 que este archivo demuestra:
 *  - tablas en la carpeta del módulo, NUNCA en src/lib/db/schema.ts;
 *  - prefijo `adapt_cotizacion__` (adapt_<modulo>__<tabla>);
 *  - organization_id NOT NULL + FK a organization (importada del núcleo para
 *    la referencia — no se duplica su definición);
 *  - índice org-first y unicidad compuesta por organización;
 *  - la FK a contact también viene del núcleo: la cotización de una org apunta
 *    a UN contacto de LA MISMA org (cascade: sin contacto no hay cotización).
 */

export const ESTADOS_COTIZACION = ["borrador", "enviada", "aceptada", "rechazada"] as const;
export type EstadoCotizacion = (typeof ESTADOS_COTIZACION)[number];

export const cotizacion = pgTable(
  "adapt_cotizacion__cotizacion",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    /** Número de la cotización, visible para el cliente. Único POR organización. */
    numero: text("numero").notNull(),
    contactId: text("contact_id")
      .notNull()
      .references(() => contact.id, { onDelete: "cascade" }),
    titulo: text("titulo").notNull(),
    /** Monto en CENTAVOS enteros (misma convención que lead.amountCents). */
    montoCents: integer("monto_cents"),
    /** Moneda del monto; la del negocio si no se dice otra cosa. */
    moneda: text("moneda"),
    /** borrador | enviada | aceptada | rechazada (máquina simple, §servicio). */
    estado: text("estado", { enum: ESTADOS_COTIZACION }).notNull().default("borrador"),
    notas: text("notas"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("adapt_cotizacion__org_numero_uq").on(t.organizationId, t.numero),
    index("adapt_cotizacion__org_idx").on(t.organizationId),
    index("adapt_cotizacion__org_contacto_idx").on(t.organizationId, t.contactId),
  ]
);
