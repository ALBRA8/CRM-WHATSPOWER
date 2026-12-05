/**
 * ecosistema-smoke-red-seguridad.test.ts — La red de seguridad del smoke del
 * ecosistema (scripts/ecosistema-smoke.mjs):
 *
 *   RS-1  Con un error A MITAD DE EJECUCIÓN, la restauración corre igual
 *         (try/finally) y la credencial de IA queda EXACTAMENTE como estaba,
 *         junto con el interruptor del agente y sin credencial de humo.
 *   RS-2  Si la org NO tenía credencial de IA, la de humo se ELIMINA (no queda
 *         nada apuntando al LLM falso).
 *   RS-3  La red de seguridad es IDEMPOTENTE: el finally y las señales
 *         (SIGINT/SIGTERM) pueden llamarla sin duplicar efectos.
 *   RS-4  La limpieza BORRA los datos etiquetados del smoke (contactos por id
 *         y teléfono, red de seguridad por nombre, etapas SMOKE_*) SIN tocar
 *         los de las demás organizaciones.
 *   RS-5  El guard de instancia de prueba: solo pasa con BD *_test / *_dev o
 *         con la bandera explícita --instancia-de-prueba.
 *   RS-6  borrarCampana2B elimina la campaña de humo (y sus ítems/enlaces) del
 *         SQLite de 2B sin explotar si el archivo no existe.
 */
import { describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ETIQUETA_HUMO,
  aplicarMutacionesHumo,
  borrarCampana2B,
  capturarEstadoOriginal,
  comprobarInstanciaDePrueba,
  crearRedDeSeguridad,
  limpiarDatosHumo,
  nombreBaseDe,
  restaurarEstadoHumo,
} from "../../../../scripts/ecosistema-smoke.mjs";

const ORG = "org_smoke_prueba";
const CLAVE = Buffer.alloc(32, 7).toString("base64"); // ENCRYPTION_KEY de prueba (32 bytes)

/** node:sqlite por require (builtin experimental que el empaquetador de
 * vitest/vite aún no sabe resolver como builtin). */
const DatabaseSync = createRequire(import.meta.url)("node:sqlite").DatabaseSync;

/** El sql FALSO con estado: interpreta las consultas que el smoke emite y
 * mantiene las filas EN MEMORIA (suficiente para probar la lógica de
 * capturar → mutar → restaurar; el SQL real se verifica corriendo el smoke). */
function crearSqlFalso() {
  const consultas: Array<{ texto: string; params: unknown[] }> = [];
  const aiCred: Record<string, unknown>[] = [];
  const metaCred: Record<string, unknown>[] = [];
  const perfiles: Record<string, unknown>[] = [];
  const contactos: Record<string, unknown>[] = [];
  const etapas: Record<string, unknown>[] = [];

  const ejecutar = (strings: TemplateStringsArray, ...params: unknown[]) => {
    const texto = strings.join("«?»").replace(/\s+/g, " ").trim();
    consultas.push({ texto, params });
    const filas = (rows: unknown[], count?: number) => Object.assign(rows.map((r) => ({ ...(r as Record<string, unknown>) })), { count: count ?? rows.length });

    if (texto.startsWith("SELECT * FROM ai_credentials")) {
      return Promise.resolve(filas(aiCred.filter((r) => r.organization_id === params[0])));
    }
    if (texto.startsWith("SELECT enabled FROM agent_profile")) {
      return Promise.resolve(filas(perfiles.filter((r) => r.organization_id === params[0])));
    }
    if (texto.startsWith("SELECT phone_number_id FROM meta_credentials")) {
      return Promise.resolve(filas(metaCred.filter((r) => r.organization_id === params[0])));
    }
    if (texto.startsWith("INSERT INTO ai_credentials")) {
      // Los literales ('openai_compatible', 'smoke-model', 'active', now()) NO son placeholders:
      // params = [id, orgId, base_url, token_cipher, token_iv, token_tag, token_last4]
      const [id, orgId, baseUrl, cipher, iv, tag, last4] = params as string[];
      const existente = aiCred.find((r) => r.organization_id === orgId);
      const fila = { id, organization_id: orgId, provider: "openai_compatible", base_url: baseUrl, model: "smoke-model", token_cipher: cipher, token_iv: iv, token_tag: tag, token_last4: last4, status: "active", status_reason: null };
      if (existente) Object.assign(existente, fila);
      else aiCred.push(fila);
      return Promise.resolve(filas([]));
    }
    if (texto.startsWith("UPDATE ai_credentials SET")) {
      // provider, base_url, model, token_cipher, token_iv, token_tag, token_last4, status, status_reason, updated_at, WHERE id
      const [provider, baseUrl, model, cipher, iv, tag, last4, status, statusReason, updatedAt, id] = params as (string | null)[];
      const fila = aiCred.find((r) => r.id === id);
      if (!fila) throw new Error(`restauración: no existe la credencial ${id}`);
      Object.assign(fila, { provider, base_url: baseUrl, model, token_cipher: cipher, token_iv: iv, token_tag: tag, token_last4: last4, status, status_reason: statusReason, updated_at: updatedAt });
      return Promise.resolve(filas([]));
    }
    if (texto.startsWith("DELETE FROM ai_credentials")) {
      const id = params[0] as string;
      const idx = aiCred.findIndex((r) => r.id === id);
      if (idx >= 0) aiCred.splice(idx, 1);
      return Promise.resolve(filas([], idx >= 0 ? 1 : 0));
    }
    if (texto.startsWith("INSERT INTO meta_credentials")) {
      // params = [id, orgId, phone_number_id, token_cipher, token_iv, token_tag] ('SMOKE_WABA' y 'connected' son literales)
      const [id, orgId, phoneNumberId, cipher, iv, tag] = params as string[];
      metaCred.push({ id, organization_id: orgId, waba_id: "SMOKE_WABA", phone_number_id: phoneNumberId, display_phone_number: "5215599990000", token_cipher: cipher, token_iv: iv, token_tag: tag, status: "connected" });
      return Promise.resolve(filas([]));
    }
    if (texto.startsWith("DELETE FROM meta_credentials")) {
      if (texto.includes("LIKE")) {
        // Higiene al arrancar: restos de humo de una corrida interrumpida
        // (SMOKE_WABA / smoke_pn_%) — jamás toca conexiones reales.
        const orgId = params[0] as string;
        const antes = metaCred.length;
        for (let i = metaCred.length - 1; i >= 0; i--) {
          const m = metaCred[i] as Record<string, unknown>;
          if (m.organization_id === orgId && (m.waba_id === "SMOKE_WABA" || String(m.phone_number_id).startsWith("smoke_pn_"))) metaCred.splice(i, 1);
        }
        return Promise.resolve(filas([], antes - metaCred.length));
      }
      const pn = params[0] as string;
      // Borrado acotado del humo: WHERE organization_id = ? AND phone_number_id = ?
      const orgId = texto.includes("phone_number_id =") && params.length > 1 ? (params[1] as string) : pn;
      const idx = metaCred.findIndex((r) => r.phone_number_id === orgId);
      if (idx >= 0) metaCred.splice(idx, 1);
      return Promise.resolve(filas([], idx >= 0 ? 1 : 0));
    }
    if (texto.startsWith("UPDATE agent_profile SET")) {
      const [enabled, orgId] = params as boolean[];
      const fila = perfiles.find((r) => r.organization_id === orgId);
      if (fila) fila.enabled = enabled;
      else perfiles.push({ organization_id: orgId, enabled });
      return Promise.resolve(filas([]));
    }
    if (texto.startsWith("SELECT id FROM pipeline_stage")) {
      const orgId = params[0] as string;
      if (texto.includes("ANY(")) {
        // Objetivos: por id capturado O por nombre SMOKE_* (T5).
        const ids = (params[1] as string[]) ?? [];
        const objetivos = etapas.filter((s) => s.organization_id === orgId && (ids.includes(String(s.id)) || String(s.name).startsWith("SMOKE_")));
        return Promise.resolve(filas(objetivos.map((s) => ({ id: s.id }))));
      }
      // Refugio para los leads antes de borrar las etapas de humo.
      const refugio = etapas.find((s) => s.organization_id === orgId && !String(s.name).startsWith("SMOKE_"));
      return Promise.resolve(filas(refugio ? [{ id: refugio.id }] : []));
    }
    if (texto.startsWith("UPDATE lead SET")) {
      // Suelta el lead de la etapa de humo; aquí basta con registrarlo.
      return Promise.resolve(filas([]));
    }
    if (texto.startsWith("DELETE FROM contact") && texto.includes("ANY")) {
      const [orgId, ids, telefonos] = params as [string, string[], string[]];
      const antes = contactos.length;
      for (let i = contactos.length - 1; i >= 0; i--) {
        const c = contactos[i] as Record<string, unknown>;
        if (c.organization_id !== orgId) continue;
        if ((ids as string[]).includes(String(c.id)) || (telefonos as string[]).includes(String(c.identity))) contactos.splice(i, 1);
      }
      return Promise.resolve(filas([], antes - contactos.length));
    }
    if (texto.startsWith("DELETE FROM contact") && texto.includes("LIKE")) {
      const [orgId, patron] = params as [string, string];
      const antes = contactos.length;
      for (let i = contactos.length - 1; i >= 0; i--) {
        const c = contactos[i] as Record<string, unknown>;
        if (c.organization_id === orgId && String(c.name).includes(patron.replace(/%/g, "").replace("(", "").replace(")", ""))) contactos.splice(i, 1);
      }
      return Promise.resolve(filas([], antes - contactos.length));
    }
    if (texto.startsWith("DELETE FROM pipeline_stage")) {
      const ids = (params[0] as string[]) ?? [];
      const antes = etapas.length;
      for (let i = etapas.length - 1; i >= 0; i--) {
        const fila = etapas[i];
        if (fila && ids.includes(String(fila.id))) etapas.splice(i, 1);
      }
      return Promise.resolve(filas([], antes - etapas.length));
    }
    throw new Error(`sqlFalso: consulta no soportada: ${texto.slice(0, 120)}`);
  };
  const sql = ejecutar as unknown as ((...a: unknown[]) => Promise<unknown>) & {
    consultas: typeof consultas;
    aiCred: typeof aiCred;
    metaCred: typeof metaCred;
    perfiles: typeof perfiles;
    contactos: typeof contactos;
    etapas: typeof etapas;
  };
  sql.consultas = consultas;
  sql.aiCred = aiCred;
  sql.metaCred = metaCred;
  sql.perfiles = perfiles;
  sql.contactos = contactos;
  sql.etapas = etapas;
  return sql;
}

/** La credencial REAL del usuario antes del smoke. */
const CREDENCIAL_REAL = {
  id: "aicred_real_del_usuario",
  organization_id: ORG,
  provider: "openai_compatible",
  base_url: "https://api.openai.com/v1",
  model: "gpt-4o-mini",
  token_cipher: "CIFRADO_REAL_DEL_USUARIO",
  token_iv: "IV_REAL",
  token_tag: "TAG_REAL",
  token_last4: "9z8y",
  status: "active",
  status_reason: null,
};

describe("ecosistema:smoke — la red de seguridad (restauración ante cualquier fallo)", () => {
  it("RS-1: un error A MITAD de la ejecución deja la credencial de IA, el interruptor y la credencial de humo EXACTAMENTE como estaban", async () => {
    const sql = crearSqlFalso();
    sql.aiCred.push({ ...CREDENCIAL_REAL });
    sql.perfiles.push({ organization_id: ORG, enabled: false });

    const estadoOriginal = await capturarEstadoOriginal(sql, ORG);
    expect(estadoOriginal.credencialIa?.base_url).toBe("https://api.openai.com/v1");
    expect(estadoOriginal.interruptorAgente).toBe(false);

    let mutaciones: { aiCredentialId: string; phoneNumberId: string } | null = null;
    const errorAMitad = new Error("explosión a mitad del smoke (paso 3, por ejemplo)");
    let capturado: unknown = null;
    try {
      // Igual que main(): mutar y luego ejecutar pasos que pueden reventar.
      mutaciones = await aplicarMutacionesHumo(sql, ORG, estadoOriginal, { llmBaseUrl: "http://127.0.0.1:llm-falso", token: "sk-smoke-abcd1234", encryptionKey: CLAVE });
      const pasoQueReventa = async () => {
        throw errorAMitad;
      };
      await pasoQueReventa();
    } catch (err) {
      capturado = err;
    } finally {
      const red = crearRedDeSeguridad({ sql, orgId: ORG, estadoOriginal, mutaciones, inventario: {}, llm: { cerrar: async () => {} } });
      await red.restaurar("error a mitad (prueba)");
    }
    expect(capturado).toBe(errorAMitad);

    // La credencial de IA quedó COMO ESTABA (byte a byte en lo que importa):
    expect(sql.aiCred).toHaveLength(1);
    const cred = sql.aiCred[0] as Record<string, unknown>;
    expect(cred.base_url).toBe("https://api.openai.com/v1");
    expect(cred.model).toBe("gpt-4o-mini");
    expect(cred.token_cipher).toBe("CIFRADO_REAL_DEL_USUARIO");
    expect(cred.token_iv).toBe("IV_REAL");
    expect(cred.token_tag).toBe("TAG_REAL");
    expect(cred.token_last4).toBe("9z8y");
    expect(cred.status).toBe("active");
    // El interruptor del agente quedó como estaba (apagado):
    expect((sql.perfiles[0] as Record<string, unknown>).enabled).toBe(false);
    // La credencial de WhatsApp de humo desapareció:
    expect(sql.metaCred).toHaveLength(0);
  });

  it("RS-2: si la org NO tenía credencial de IA, la de humo se ELIMINA al restaurar", async () => {
    const sql = crearSqlFalso();
    sql.perfiles.push({ organization_id: ORG, enabled: true });

    const estadoOriginal = await capturarEstadoOriginal(sql, ORG);
    expect(estadoOriginal.credencialIa).toBeNull();
    const mutaciones = await aplicarMutacionesHumo(sql, ORG, estadoOriginal, { llmBaseUrl: "http://127.0.0.1:llm-falso", token: "sk-smoke-abcd1234", encryptionKey: CLAVE });
    expect(sql.aiCred).toHaveLength(1); // la de humo existe mientras corre

    await restaurarEstadoHumo(sql, ORG, estadoOriginal, mutaciones);
    expect(sql.aiCred).toHaveLength(0); // y NO queda rastro del LLM falso
    expect((sql.perfiles[0] as Record<string, unknown>).enabled).toBe(true); // estaba encendido → sigue encendido
    expect(sql.metaCred).toHaveLength(0);
  });

  it("RS-3: la red de seguridad es IDEMPOTENTE (el finally y SIGINT/SIGTERM no duplican efectos)", async () => {
    const sql = crearSqlFalso();
    sql.aiCred.push({ ...CREDENCIAL_REAL });
    sql.perfiles.push({ organization_id: ORG, enabled: false });
    const estadoOriginal = await capturarEstadoOriginal(sql, ORG);
    const mutaciones = await aplicarMutacionesHumo(sql, ORG, estadoOriginal, { llmBaseUrl: "http://127.0.0.1:llm-falso", token: "sk-smoke-abcd1234", encryptionKey: CLAVE });

    let cierres = 0;
    const red = crearRedDeSeguridad({ sql, orgId: ORG, estadoOriginal, mutaciones, inventario: {}, llm: { cerrar: async () => { cierres++; } } });
    const primera = await red.restaurar("fin del smoke");
    const segunda = await red.restaurar("SIGINT");
    const tercera = await red.restaurar("SIGTERM");
    expect(segunda).toBe(primera); // la primera llamada gana; las demás reciben el MISMO resultado
    expect(tercera).toBe(primera);
    expect(cierres).toBe(1); // el LLM falso se cierra UNA sola vez

    const deletesCredHumo = sql.consultas.filter((c) => c.texto.startsWith("DELETE FROM meta_credentials") && c.texto.includes("phone_number_id =") && c.texto.includes("organization_id")).length;
    const updatesCred = sql.consultas.filter((c) => c.texto.startsWith("UPDATE ai_credentials")).length;
    expect(deletesCredHumo).toBe(1); // un solo DELETE acotado de la credencial de humo
    expect(updatesCred).toBe(1); // un solo UPDATE de la credencial de IA
    expect(primera.errores).toEqual([]);
  });

  it("RS-4: la limpieza borra contactos (por id y teléfono), etapas SMOKE_* y respeta a las DEMÁS organizaciones", async () => {
    const sql = crearSqlFalso();
    sql.contactos.push(
      { id: "ct_smoke_1", organization_id: ORG, identity: "521559111111", name: `Humo de Prueba (${ETIQUETA_HUMO})` },
      { id: "ct_otro_org", organization_id: ORG, identity: "521559999999", name: "Cliente Real" },
      { id: "ct_otra_org", organization_id: "org_otra", identity: "521559888888", name: `Humo de Prueba (${ETIQUETA_HUMO})` },
    );
    sql.etapas.push(
      { id: "stg_smoke_a", organization_id: ORG, name: "SMOKE_INICIO" },
      { id: "stg_smoke_b", organization_id: ORG, name: "SMOKE_AVANZAR" },
      { id: "stg_real", organization_id: ORG, name: "Nuevo" },
      { id: "stg_otra_org", organization_id: "org_otra", name: "SMOKE_INICIO" },
    );
    const inventario = { contactos: new Set(["ct_smoke_1"]), telefonos: new Set(["521559111111"]), etapas: new Set(["stg_smoke_a", "stg_smoke_b"]), campana2B: null };

    const limpieza = await limpiarDatosHumo(sql, ORG, inventario);
    expect(limpieza.errores).toEqual([]);
    // Del smoke: fuera (id capturado). El cliente real de la MISMA org: quieto.
    // Otra organización: jamás tocada.
    expect(sql.contactos.map((c) => c.id)).toEqual(["ct_otro_org", "ct_otra_org"]);
    // Etapas SMOKE_* de la org: fuera. La etapa real: quieto. Otra org: quieta.
    expect(sql.etapas.map((s) => s.id)).toEqual(["stg_real", "stg_otra_org"]);
    expect(limpieza.borrados.join(" ")).toContain("contacto");
    expect(limpieza.borrados.join(" ")).toContain("etapa");

    // T5 — regresión de los dos fallos REALES que destapó la corrida en el PC:
    //  a) el borrado de contactos usaba la columna `identity` (no existe: es
    //     `wa_identity`), la sentencia fallaba y no borraba NADA;
    //  b) las etapas se borraban sin soltar antes a los leads, y la FK
    //     `lead_stage_id_pipeline_stage_id_fk` lo impedía.
    const borradoContactos = sql.consultas.find((q) => q.texto.startsWith("DELETE FROM contact") && q.texto.includes("ANY"));
    expect(borradoContactos?.texto).toContain("wa_identity");
    // `\bidentity` no casa dentro de `wa_identity` (precedido por «_»): solo
    // detectaría la columna equivocada suelta.
    expect(borradoContactos?.texto).not.toMatch(/\bidentity\s*=/);
    const iUpdateLead = sql.consultas.findIndex((q) => q.texto.startsWith("UPDATE lead SET"));
    const iBorraEtapas = sql.consultas.findIndex((q) => q.texto.startsWith("DELETE FROM pipeline_stage"));
    expect(iUpdateLead).toBeGreaterThanOrEqual(0);
    expect(iBorraEtapas).toBeGreaterThan(iUpdateLead);

    // Red de seguridad por NOMBRE: un contacto etiquetado que no se capturó.
    sql.contactos.push({ id: "ct_smoke_tardio", organization_id: ORG, identity: "521559777777", name: `Humo de Prueba (${ETIQUETA_HUMO})` });
    const inventarioVacio = { contactos: new Set<string>(), telefonos: new Set<string>(), etapas: new Set<string>(), campana2B: null };
    const segunda = await limpiarDatosHumo(sql, ORG, inventarioVacio);
    expect(segunda.errores).toEqual([]);
    expect(sql.contactos.map((c) => c.id)).toEqual(["ct_otro_org", "ct_otra_org"]);
  });

  it("RS-5: el guard se niega si la BD no parece de prueba (_test/_dev) y pasa con la bandera explícita", () => {
    expect(nombreBaseDe("postgres://usuario:clave@127.0.0.1:5433/whatspower_test?schema=public")).toBe("whatspower_test");
    expect(nombreBaseDe("postgresql://usuario:clave@127.0.0.1:5433/whatspower_dev")).toBe("whatspower_dev");
    expect(nombreBaseDe(null)).toBeNull();

    expect(comprobarInstanciaDePrueba({ databaseUrl: "postgres://u:p@h:5433/whatspower_test" }).ok).toBe(true);
    expect(comprobarInstanciaDePrueba({ databaseUrl: "postgres://u:p@h:5433/whatspower_dev" }).ok).toBe(true);

    const rechazo = comprobarInstanciaDePrueba({ databaseUrl: "postgres://u:p@h:5433/whatspower" });
    expect(rechazo.ok).toBe(false);
    expect(rechazo.motivo).toContain("--instancia-de-prueba");

    const conBandera = comprobarInstanciaDePrueba({ databaseUrl: "postgres://u:p@h:5433/whatspower", banderaExplicita: true });
    expect(conBandera.ok).toBe(true);
    expect(conBandera.motivo).toContain("bajo tu responsabilidad");
  });

  it("RS-7: si la instancia YA tiene conexión (real) se REUTILIZA su phone_number_id y la restauración NO la toca", async () => {
    const sql = crearSqlFalso();
    sql.perfiles.push({ organization_id: ORG, enabled: false });
    sql.metaCred.push({ id: "cred_real", organization_id: ORG, waba_id: "WABA_REAL", phone_number_id: "PN_REAL_0001", status: "connected" });

    const estadoOriginal = await capturarEstadoOriginal(sql, ORG);
    const mutaciones = await aplicarMutacionesHumo(sql, ORG, estadoOriginal, { llmBaseUrl: "http://127.0.0.1:llm-falso", token: "sk-smoke-abcd1234", encryptionKey: CLAVE });
    expect(mutaciones.phoneNumberId).toBe("PN_REAL_0001"); // reutilizada
    expect(mutaciones.credencialHumoCreada).toBe(false); // no se creó ninguna
    expect(sql.metaCred).toHaveLength(1); // la fila real, intacta

    await restaurarEstadoHumo(sql, ORG, estadoOriginal, mutaciones);
    expect(sql.metaCred).toHaveLength(1); // la conexión REAL sigue ahí
    expect((sql.metaCred[0] as Record<string, unknown>).phone_number_id).toBe("PN_REAL_0001");
  });

  it("RS-6: borrarCampana2B elimina la campaña de humo con sus ítems/enlaces y no explota sin archivo", async () => {
    const dir = mkdtempSync(join(tmpdir(), "smoke-2b-"));
    const dbPath = join(dir, "broadcast.db");
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE campaigns (id TEXT PRIMARY KEY, organization_id TEXT, status TEXT);
      CREATE TABLE campaign_items (id TEXT PRIMARY KEY, campaign_id TEXT, status TEXT);
      CREATE TABLE tracked_links (code TEXT PRIMARY KEY, campaign_id TEXT, target_url TEXT NOT NULL);
      CREATE TABLE tracked_link_clicks (id TEXT PRIMARY KEY, code TEXT NOT NULL);
      CREATE TABLE realtime_leads (id TEXT PRIMARY KEY, campaign_id TEXT);
      CREATE TABLE contact_fatigue (phone TEXT PRIMARY KEY, last_campaign_id TEXT NOT NULL);
    `);
    db.prepare("INSERT INTO campaigns VALUES (?, ?, ?)").run("cmp_humo", ORG, "COMPLETED");
    db.prepare("INSERT INTO campaigns VALUES (?, ?, ?)").run("cmp_ajena", "org_otra", "RUNNING");
    db.prepare("INSERT INTO campaign_items VALUES (?, ?, ?)").run("it_1", "cmp_humo", "SKIPPED_NO_CONSENT");
    db.prepare("INSERT INTO campaign_items VALUES (?, ?, ?)").run("it_ajeno", "cmp_ajena", "PENDING");
    db.prepare("INSERT INTO tracked_links VALUES (?, ?, ?)").run("tl_1", "cmp_humo", "https://ejemplo.test/x");
    db.prepare("INSERT INTO tracked_link_clicks VALUES (?, ?)").run("click_1", "tl_1");
    db.prepare("INSERT INTO realtime_leads VALUES (?, ?)").run("rl_1", "cmp_humo");
    db.prepare("INSERT INTO contact_fatigue VALUES (?, ?)").run("3215550009", "cmp_humo");
    db.close();

    const resultado = await borrarCampana2B({ dbPath, campaignId: "cmp_humo" });
    expect(resultado.ok).toBe(true);
    const check = new DatabaseSync(dbPath);
    const cuenta = (t: string, w = "") => check.prepare(`SELECT count(*) AS n FROM ${t} ${w}`).get() as { n: number };
    expect(cuenta("campaigns").n).toBe(1); // queda la ajena
    expect(cuenta("campaigns", "WHERE id = 'cmp_ajena'").n).toBe(1);
    expect(cuenta("campaign_items", "WHERE campaign_id = 'cmp_humo'").n).toBe(0);
    expect(cuenta("campaign_items", "WHERE campaign_id = 'cmp_ajena'").n).toBe(1);
    expect(cuenta("tracked_links", "WHERE campaign_id = 'cmp_humo'").n).toBe(0);
    expect(cuenta("tracked_link_clicks").n).toBe(0);
    expect(cuenta("realtime_leads", "WHERE campaign_id = 'cmp_humo'").n).toBe(0);
    // `contact_fatigue.last_campaign_id` es NOT NULL en el esquema real: la fila
    // de la campana de humo se BORRA, no se deja con NULL.
    expect(cuenta("contact_fatigue").n).toBe(0);
    check.close();

    const sinArchivo = await borrarCampana2B({ dbPath: join(dir, "no-existe.db"), campaignId: "cmp_humo" });
    expect(sinArchivo.ok).toBe(false);
    const sinCampana = await borrarCampana2B({ dbPath, campaignId: null });
    expect(sinCampana.ok).toBe(false);
  });
});
