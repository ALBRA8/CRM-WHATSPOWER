/**
 * Adaptación «cotizaciones» (A.4, D-037) — la lista mínima de la pantalla.
 * Server component a propósito: la sesión ya está resuelta por la página y el
 * módulo no necesita interacción para demostrar la guía. Sin componentes del
 * núcleo: vive en la carpeta de la adaptación (guía §1.4).
 */
export function ListaCotizaciones({
  cotizaciones,
}: {
  cotizaciones: {
    numero: string;
    titulo: string;
    estado: string;
    montoCents: number | null;
    moneda: string | null;
  }[];
}) {
  return (
    <main className="mx-auto max-w-3xl p-6">
      <h1 className="text-xl font-semibold">Cotizaciones</h1>
      <p className="text-muted-foreground mt-1 text-sm">
        Módulo de adaptación de ejemplo (A.4): vive íntegro en
        <code className="mx-1 rounded bg-muted px-1">src/lib/adaptaciones/cotizaciones</code>
        sin tocar el núcleo — la referencia ejecutable de la guía de extensión.
      </p>
      {cotizaciones.length === 0 ? (
        <p className="mt-6 text-sm">Todavía no hay cotizaciones en esta organización.</p>
      ) : (
        <ul className="mt-6 divide-y rounded-lg border">
          {cotizaciones.map((c) => (
            <li key={c.numero} className="flex items-center justify-between gap-4 p-3 text-sm">
              <span className="font-mono">{c.numero}</span>
              <span className="flex-1 truncate">{c.titulo}</span>
              <span className="rounded-full bg-muted px-2 py-0.5 text-xs">{c.estado}</span>
              <span className="tabular-nums">
                {c.montoCents === null
                  ? "—"
                  : `${((c.montoCents ?? 0) / 100).toLocaleString("es-MX", {
                      style: "currency",
                      currency: c.moneda ?? "MXN",
                    })}`}
              </span>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
