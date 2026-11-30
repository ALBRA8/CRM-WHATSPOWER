import { notFound, redirect } from "next/navigation";
import { getSessionOrNull } from "@/lib/auth/session";
import { ListaCotizaciones } from "@/components/adaptaciones/cotizaciones/lista-cotizaciones";
import { listar } from "@/lib/adaptaciones/cotizaciones/servicio";
import { habilitado } from "@/lib/adaptaciones/cotizaciones/bandera";

export const dynamic = "force-dynamic";

/**
 * Adaptación de EJEMPLO «cotizaciones» (A.4, D-037) — la pantalla del módulo,
 * siguiendo la guía §1.4: ruta propia bajo (app)/adaptaciones/, bandera que
 * hace la pantalla inexistente (404) cuando el módulo está apagado y sesión
 * resuelta como en las pantallas del núcleo. Sin tocar lib/nav.ts: accesible
 * por URL /adaptaciones/cotizaciones (la guía deja la entrada de la barra
 * lateral como integración OPCIONAL de una línea guardada por bandera).
 */
export default async function CotizacionesPage() {
  if (!habilitado()) notFound();
  const session = await getSessionOrNull();
  if (!session) redirect("/login");
  const filas = await listar(session.organizationId);
  return <ListaCotizaciones cotizaciones={filas.map((c) => ({
    numero: c.numero,
    titulo: c.titulo,
    estado: c.estado,
    montoCents: c.montoCents,
    moneda: c.moneda,
  }))} />;
}
