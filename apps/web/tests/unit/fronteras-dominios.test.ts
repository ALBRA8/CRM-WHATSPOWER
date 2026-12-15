/**
 * fronteras-dominios.test.ts — Vigía de fronteras entre los 14 dominios (S4.3).
 *
 * Congela el grafo REAL de dependencias entre dominios de `src/server` para que
 * cualquier acoplamiento nuevo sea una decisión consciente (hay que editar este
 * archivo a propósito). Verifica:
 *  1. Los 14 dominios de ARQUITECTURA_MAESTRA_CRM.md §7 + Platform existen.
 *  2. Los 4 dominios stub (audit, billing, campaigns, automation) contienen
 *     solo su README — sin código, sin declararse implementados.
 *  3. El grafo de imports entre dominios es EXACTAMENTE el congelado (sin
 *     aristas nuevas ni desaparecidas sin revisión).
 *  4. No hay ciclos de archivo NUEVOS: los 2 conocidos (1 ciclo real de valores
 *     heredado de VOCERO en conversations/inbox y 1 benigno de solo-tipos en
 *     integrations/mcp) son los únicos permitidos y están documentados.
 *  5. Las 13 rutas bot congeladas en packages/contracts existen como archivos
 *     de ruta en apps/web (el contrato versionado se respeta).
 *  6. Los servicios satélite consumen @whatspower/contracts (no duplican contratos).
 *  7. El conteo de rutas API del núcleo sigue siendo el congelado (157 tras B1).
 *
 * PORTABILIDAD (pendiente 3): este vigía corre igual en Windows que en Linux.
 * Todo lo que sale de `join`/`relative` se normaliza a «/» antes de comparar
 * (en Windows `relative` devuelve «\» y las aserciones de rutas no pegaban),
 * la resolución de imports relativos usa `dirname` (el recorte con regex
 * `/[^/]+$` no partía la ruta con separador «\»: TODOS los imports relativos
 * se perdían y el grafo salía cojo), y `walk` ordena por nombre para que el
 * DFS de ciclos sea DETERMINISTA: el número de ciclos congelados (1 en
 * RUNTIME, 2 en FUENTE) no depende del orden en que readdir entregue los
 * ficheros (NTFS y ext4 no ordenan igual).
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";

const WEB_ROOT = join(import.meta.dirname, "..", "..");
const REPO_ROOT = join(WEB_ROOT, "..", "..");
const SERVER = join(WEB_ROOT, "src", "server");
const CONTRACTS_SRC = join(REPO_ROOT, "packages", "contracts", "src");

const DOMINIOS_MAESTRA = [
  "identity", "organizations", "crm", "conversations", "channels", "agents",
  "knowledge", "automation", "scheduling", "campaigns", "attribution",
  "billing", "integrations", "audit",
] as const;
const PLATFORM = "platform";
const STUBS = ["audit", "billing", "campaigns", "automation"] as const;

const EXTS = ["", ".ts", ".tsx", "/index.ts", "/index.tsx"];

function walk(dir: string, out: string[] = []): string[] {
  // Orden determinista: el DFS de ciclos y el grafo no deben depender del
  // orden de readdir (NTFS entrega ordenado, ext4 no).
  for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(e.name)) out.push(p);
  }
  return out;
}

/** `a/b/c` SIEMPRE con «/», venga de `join`/`relative` con «\» (Windows) o «/». */
function rel(p: string): string {
  return relative(SERVER, p).split(sep).join("/");
}

function resolveImport(spec: string, fromFile: string): string | null {
  let target: string;
  if (spec.startsWith("@/")) target = join(WEB_ROOT, "src", spec.slice(2));
  else if (spec.startsWith(".")) target = join(dirname(fromFile), spec);
  else return null;
  for (const ext of EXTS) {
    const cand = target + ext;
    if (existsSync(cand) && statSync(cand).isFile()) return cand;
  }
  return null;
}

/** imports (estáticos o dinámicos) de un archivo; devuelve {spec, typeOnly}. */
const RE_IMPORT =
  /(?:import|export)\s+(type\s+)?[\s\S]*?from\s*['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\)|export\s+\*\s+from\s*['"]([^'"]+)['"]/g;

function importsDe(archivo: string): { spec: string; typeOnly: boolean }[] {
  const src = readFileSync(archivo, "utf8");
  const out: { spec: string; typeOnly: boolean }[] = [];
  let m: RegExpExecArray | null;
  while ((m = RE_IMPORT.exec(src)) !== null) {
    const spec = m[2] || m[3] || m[4];
    if (spec) out.push({ spec, typeOnly: Boolean(m[1]) });
  }
  return out;
}

// ---------------------------------------------------------------------------
// 1 y 2 — dominios presentes y stubs honestos
// ---------------------------------------------------------------------------
describe("fronteras: los 14 dominios + Platform", () => {
  it("existen exactamente los 15 directorios de la arquitectura maestra", () => {
    const dirs = readdirSync(SERVER).filter((d) =>
      statSync(join(SERVER, d)).isDirectory()
    ).sort();
    expect(dirs).toEqual([...DOMINIOS_MAESTRA, PLATFORM].sort());
  });

  it("los 4 dominios stub contienen solo su README (sin código, sin declararse implementados)", () => {
    for (const stub of STUBS) {
      const contenido = readdirSync(join(SERVER, stub)).sort();
      expect(contenido, `stub ${stub}`).toEqual(["README.md"]);
      const readme = readFileSync(join(SERVER, stub, "README.md"), "utf8");
      expect(readme).toMatch(/Sin código|todavía|stub|Stub|pendiente/i);
    }
  });
});

// ---------------------------------------------------------------------------
// 3 — grafo de dependencias entre dominios congelado
// ---------------------------------------------------------------------------
const archivosPorDominio: Record<string, string[]> = {};
for (const d of [...DOMINIOS_MAESTRA, PLATFORM]) {
  archivosPorDominio[d] = walk(join(SERVER, d));
}
const dominioDe = new Map<string, string>();
for (const [d, files] of Object.entries(archivosPorDominio))
  for (const f of files) dominioDe.set(f, d);

function grafoEntreDominios() {
  const edges = new Map<string, Set<string>>();
  const ciclosValor: string[][] = []; // ciclos del grafo RUNTIME (sin aristas de solo-tipos)
  const ciclosFuente: string[][] = []; // ciclos del grafo FUENTE (incluye aristas de tipo)
  const grafoRuntime = new Map<string, Set<string>>();
  const grafoFuente = new Map<string, Set<string>>();
  for (const [dom, files] of Object.entries(archivosPorDominio)) {
    for (const f of files) {
      for (const { spec, typeOnly } of importsDe(f)) {
        const resuelto = resolveImport(spec, f);
        if (!resuelto) continue;
        const destino = dominioDe.get(resuelto);
        if (destino && destino !== dom) {
          const key = `${dom}->${destino}`;
          if (!edges.has(key)) edges.set(key, new Set());
          edges.get(key)!.add(f);
        }
        if (dominioDe.has(resuelto)) {
          if (!grafoFuente.has(f)) grafoFuente.set(f, new Set());
          grafoFuente.get(f)!.add(resuelto);
          if (!typeOnly) {
            if (!grafoRuntime.has(f)) grafoRuntime.set(f, new Set());
            grafoRuntime.get(f)!.add(resuelto);
          }
        }
      }
    }
  }
  const buscarCiclos = (grafo: Map<string, Set<string>>) => {
    const BLANCO = 0, GRIS = 1, NEGRO = 2;
    const color = new Map([...dominioDe.keys()].map((f) => [f, BLANCO]));
    const pila: string[] = [];
    const ciclos: string[][] = [];
    const dfs = (u: string) => {
      color.set(u, GRIS);
      pila.push(u);
      for (const v of grafo.get(u) ?? []) {
        if (color.get(v) === GRIS) {
          ciclos.push(pila.slice(pila.indexOf(v)).concat(v));
        } else if (color.get(v) === BLANCO) dfs(v);
      }
      pila.pop();
      color.set(u, NEGRO);
    };
    for (const f of dominioDe.keys()) if (color.get(f) === BLANCO) dfs(f);
    return ciclos;
  };
  ciclosValor.push(...buscarCiclos(grafoRuntime));
  ciclosFuente.push(...buscarCiclos(grafoFuente));
  return { edges, ciclosValor, ciclosFuente };
}

/** Grafo congelado el día de S4.3 (2026-11-27) tras la reorganización S4.2.
 *  Clave: "origen->destino", valor: nº de archivos importadores.
 *  Todo cambio aquí es una decisión de frontera consciente: actualizar esta
 *  tabla a propósito y documentarla en CONTEXTO CRM/01_DECISIONS. */
const GRAFO_CONGELADO: Record<string, number> = {
  "agents->channels": 4,
  "agents->conversations": 6,
  "agents->crm": 1,
  // D-035 (PENDIENTES.md §1): la resolución de organización es del dominio
  // organizations; agents/bot/auth.ts la consume (reexport + modo dinámico).
  "agents->organizations": 3,
  "agents->platform": 6,
  "agents->scheduling": 1,
  "attribution->channels": 2,
  "attribution->conversations": 2,
  // 080 — el puente QR vive en channels y su ingesta reutiliza la tubería de
  // conversations (ingest/status/quotes/identity/reacciones/ediciones): es
  // la dirección YA documentada (channels->conversations) con un importador más.
  // 081 — Telegram añade el suyo (channels/telegram/ingest.ts reutiliza
  // identity/partes/remote-media): misma dirección permitida, un importador más.
  // 082 (VOCERO 2.14) — account-events.ts importa type WebhookValue de
  // conversations/inbox/webhook para procesar account_update.
  "channels->conversations": 12,
  // 080 — la ingesta QR normaliza el anuncio de origen con attribution (016),
  // como ya lo hace la ingesta oficial de WhatsApp. Nueva arista consciente.
  "channels->attribution": 1,
  "channels->platform": 1,
  // D-044 — el envío PROACTIVO (plantilla) pregunta por la supresión al dueño
  // único de la capacidad (crm/consentimiento, ADR-001 §1): el canal pregunta,
  // no decide. Arista consciente y en una sola dirección.
  "channels->crm": 1,
  "conversations->agents": 2,
  "conversations->attribution": 1,
  "conversations->channels": 10,
  // D-047 — el hilo de la Bandeja pregunta si el contacto pidió «no contactar»
  // para AVISAR (no para bloquear): segunda arista consciente, en la misma
  // dirección que ya existía. El CRM sigue siendo el dueño único de la baja.
  "conversations->crm": 2,
  "conversations->platform": 6,
  "crm->agents": 1,
  "crm->attribution": 2,
  "crm->conversations": 2,
  "crm->platform": 5,
  "identity->conversations": 1,
  // D-035 (PENDIENTES.md §1): handler.ts y puerta.ts dejan de clavar la
  // organización a la instancia desde agents y la resuelven con la estrategia
  // intercambiable del dominio organizations.
  "integrations->organizations": 2,
  "knowledge->agents": 1,
  "knowledge->platform": 3,
  "organizations->agents": 1,
  // D-035: la estrategia dinámica lee la membresía de la sesión desde identity.
  "organizations->identity": 1,
  "organizations->platform": 1,
  "organizations->scheduling": 1,
  "platform->agents": 2,
  "platform->attribution": 1,
  "platform->channels": 3,
  // F5: la segunda arista es /api/health observando el estado del backplane
  // SSE (server/conversations/events/backplane.ts) — decisión consciente de
  // observabilidad, read-only, documentada en ENTREGA_F5.md.
  "platform->conversations": 2,
  "platform->crm": 1,
  "platform->integrations": 1,
  // D-035: el doctor informa la estrategia de resolución activa.
  "platform->organizations": 2,
  "platform->scheduling": 3,
  "scheduling->conversations": 1,
  "scheduling->crm": 1,
  "scheduling->platform": 3,
};

describe("fronteras: grafo de dependencias entre dominios", () => {
  const { edges } = grafoEntreDominios();

  it("no hay aristas nuevas entre dominios (grafo congelado)", () => {
    const actuales: Record<string, number> = {};
    for (const [k, v] of edges) actuales[k] = v.size;
    for (const [k, n] of Object.entries(GRAFO_CONGELADO)) {
      expect(actuales[k], `arista ${k} sigue existiendo`).toBe(n);
    }
    const nuevas = Object.keys(actuales).filter((k) => !(k in GRAFO_CONGELADO));
    expect(nuevas, `nuevas aristas sin revisión: ${nuevas.join(", ")}`).toEqual([]);
  });

  it("los pares bidireccionales heredados son exactamente los 12 documentados", () => {
    const pares = new Set<string>();
    for (const k of edges.keys()) {
      const [a, b] = k.split("->");
      if (edges.has(`${b}->${a}`)) pares.add([a, b].sort().join("|"));
    }
    expect([...pares].sort()).toEqual(
      [
        "agents|conversations", "agents|crm", "agents|organizations", "agents|platform",
        // 080 — channels entra a attribution por la ingesta QR (anuncio de origen)
        "attribution|channels", "attribution|conversations", "channels|conversations", "channels|platform",
        "conversations|crm", "conversations|platform", "crm|platform",
        "organizations|platform", "platform|scheduling",
      ].sort()
    );
  });
});

// ---------------------------------------------------------------------------
// 4 — ciclos a nivel de archivo congelados (heredados, documentados)
// ---------------------------------------------------------------------------
describe("fronteras: ciclos de import entre archivos", () => {
  const { ciclosValor, ciclosFuente } = grafoEntreDominios();

  it("en RUNTIME (imports reales) el único ciclo es el heredado de VOCERO en conversations/inbox (documentado, pendiente de refactor futuro)", () => {
    expect(ciclosValor.length).toBe(1);
    const ciclo = ciclosValor[0] ?? [];
    const rutas = ciclo.map((f) => rel(f)).join(" -> ");
    expect(rutas).toContain("conversations/inbox");
    // la cadena exacta conocida: ingest -> reacciones -> send -> ingest
    expect(rutas).toContain("ingest.ts");
    expect(rutas).toContain("reacciones.ts");
    expect(rutas).toContain("send.ts");
  });

  it("en FUENTE existe además un ciclo benigno de solo-tipos en integrations/mcp (se borra en runtime)", () => {
    expect(ciclosFuente.length).toBe(2);
    const extra = ciclosFuente.find((c) => c.length > 0 && !rel(c[0] ?? "").startsWith("conversations/inbox"));
    expect(extra && rel(extra[0] ?? "")).toContain("integrations/mcp");
  });
});

// ---------------------------------------------------------------------------
// 5 — las 13 rutas bot del contrato versionado existen en el núcleo
// ---------------------------------------------------------------------------
function rutasBotDelContrato(): { method: string; path: string }[] {
  const src = readFileSync(join(CONTRACTS_SRC, "bot-api.ts"), "utf8");
  const inicio = src.indexOf("export const BOT_API_V1_ROUTES");
  const fin = src.indexOf("] as const", inicio);
  expect(inicio, "BOT_API_V1_ROUTES presente en el contrato").toBeGreaterThan(-1);
  const bloque = src.slice(inicio, fin);
  const out: { method: string; path: string }[] = [];
  const re = /\{\s*method:\s*"([A-Z]+)",\s*path:\s*"([^"]+)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(bloque)) !== null) {
    const metodo = m[1];
    const ruta = m[2];
    if (metodo && ruta) out.push({ method: metodo, path: ruta });
  }
  return out;
}

function rutaExiste(pathContrato: string): boolean {
  // /api/bot/llm/{ruta} -> src/app/api/bot/llm/[...ruta]/route.ts
  // /api/bot/media/{id} -> src/app/api/bot/media/[mediaId]/route.ts
  const PARAMS: Record<string, string> = { "{ruta}": "[...ruta]", "{id}": "[mediaId]", "{mediaId}": "[mediaId]" };
  const partes = pathContrato.replace(/^\//, "").split("/").map((p) => PARAMS[p] ?? p);
  const archivo = join(WEB_ROOT, "src", "app", ...partes, "route.ts");
  return existsSync(archivo);
}

describe("fronteras: contratos versionados respetados", () => {
  it("las 13 rutas bot congeladas en packages/contracts existen como route.ts en apps/web", () => {
    const rutas = rutasBotDelContrato();
    expect(rutas.length).toBe(13);
    for (const r of rutas) {
      expect(rutaExiste(r.path), `ruta bot ${r.method} ${r.path} existe en el núcleo`).toBe(true);
    }
  });

  it("los servicios satélite consumen @whatspower/contracts (no duplican contratos)", () => {
    // ADR-001 (D-038): los esqueletos services/flows y services/campaigns se
    // cancelan — el motor de flujos vive en el producto 2A (WHATSPOWER) y el
    // de campañas en el 2B (WHATSPOWER-ULTRA); el contrato compartido sigue en
    // packages/contracts y el puente probado es services/agent-gateway.
    for (const svc of ["agent-gateway"]) {
      const pkg = JSON.parse(readFileSync(join(REPO_ROOT, "services", svc, "package.json"), "utf8"));
      expect(pkg.dependencies?.["@whatspower/contracts"], `${svc} depende de contracts`).toBe("workspace:*");
    }
  });

  it("el núcleo conserva exactamente 151 rutas API", () => {
    const contar = (dir: string): number => {
      let n = 0;
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name);
        if (e.isDirectory()) n += contar(p);
        else if (e.name === "route.ts") n += 1;
      }
      return n;
    };
    // 143 → 145 (080, conectar por QR): GET/POST/DELETE /api/settings/whatsapp/qr
    // (la tarjeta de la segunda modalidad) y POST /api/webhooks/wa-qr (el
    // webhook privado del puente). Ambas responden 404 mudo sin las variables
    // del puente, así que la superficie real de una instancia sin QR no cambia.
    // 145 → 149 (A.3, D-036 — campos personalizados por organización):
    // GET/POST /api/settings/custom-fields, PATCH/DELETE /api/settings/
    // custom-fields/[id], GET/PUT /api/contacts/[id]/custom-fields y
    // GET/PUT /api/pipeline/leads/[id]/custom-fields. Capacidad de base
    // (siempre presente), catálogo y valores por organización.
    // 149 → 151 (A.4, D-037 — adaptación de EJEMPLO «cotizaciones»): la ÚNICA
    // línea del núcleo que una adaptación puede tocar (GUIA_EXTENSION.md §0):
    // GET/POST /api/adaptaciones/cotizaciones y GET/PATCH/DELETE
    // /api/adaptaciones/cotizaciones/[id], ambas 404 mudo sin
    // MODULO_COTIZACIONES. Su migración NO va aquí: journal propio en
    // migraciones-adaptaciones/cotizaciones/ (runner adaptacion-migrate.mjs).
    // 151 → 157 (B1, D-039/D-040 — superficie del dueño único de
    // consentimiento/supresión/candados, ADR-001 §1):
    // GET/POST /api/bot/consentimiento, POST/DELETE /api/bot/supresion,
    // GET/POST/DELETE /api/bot/lock y sus equivalentes de API v1
    // GET/POST /api/v1/consentimiento, POST/DELETE /api/v1/supresion,
    // GET/POST/DELETE /api/v1/lock. Es la superficie que 2A/2B consumen
    // desde la Fase B2 vía CrmPort (aprobación separada).
    // 157 → 161 (081 — canal de Telegram, tras bandera):
    // POST /api/webhooks/telegram/[token], GET/PUT/DELETE /api/settings/telegram
    // y el mock de la Bot API para el e2e (api/dev/telegram-mock/bot/[token]/[method]
    // + api/dev/telegram-mock/outbox, 404 mudo sin WA_MOCK_ENABLED).
    // 161 → 162 (081 VOCERO 2.13 — App de Meta desde Ajustes):
    // PUT/DELETE /api/settings/whatsapp/embedded/app.
    expect(contar(join(WEB_ROOT, "src", "app", "api"))).toBe(162);
  });
});
