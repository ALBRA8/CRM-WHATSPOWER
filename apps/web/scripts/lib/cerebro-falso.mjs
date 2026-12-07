/**
 * El cerebro falso de los guiones E2E (036).
 *
 * Desde la 036 el CRM no trae agente: contesta el cerebro al que despacha
 * (`BRAIN_DISPATCH_URL`), y solo con el interruptor del Agente encendido, que
 * a su vez exige que el `/health` del cerebro conteste. Los guiones que
 * necesitan una respuesta levantan este servidor HTTP EN SU PROCESO, en el
 * host y puerto de `BRAIN_DISPATCH_URL`, y hace lo que hace AGENTE-GENERAL:
 *
 *   - `GET /health` y `GET /api/v1/health` → 200 `{status:"ok", mode, version,
 *     llm:"crm"}` (o 503, o nunca contesta: `estado.salud`). La segunda es la
 *     que pregunta el CRM (`urlSaludCerebro`, §3 del contrato).
 *   - `POST <ruta del despacho>` → verifica el CONTRATO ESTÁNDAR
 *     (CONTRATOS_INTEGRACION §2): `Authorization: Bearer AGENT_API_KEY`,
 *     `X-Signature: HMAC-SHA256(cuerpo + X-Timestamp, ALBRA_CRM_HMAC_SECRET)`
 *     con ventana de ±300 s y el eco exacto de `X-Org-Id` — como el puente de
 *     AGENTE-GENERAL. Sin contrato válido responde 401; un POST firmado cuyo
 *     cuerpo no sea del contrato (`conversation.turn.received`) ni un aviso,
 *     422. Con contrato válido acusa 200 (o 500, 422, tarde o nunca:
 *     `estado.modo`) y DESPUÉS contesta por `/api/bot/*`:
 *       · texto con «humano» o «asesor» → avisa al cliente por
 *         `/api/bot/messages` y traspasa con `POST /api/bot/handoff`
 *         (motivo `cliente`), como AGENTE-GENERAL;
 *       · lo demás → piensa por `POST /api/bot/llm/chat/completions` con
 *         `Authorization: Bearer` (el proxy del CRM; en pruebas contesta el
 *         ai-mock con «Respuesta de prueba sobre: <texto>») y manda eso por
 *         `/api/bot/messages`;
 *       · un caso del Laboratorio que termina en «sale» → calla (el candado de
 *         cierre de AGENTE-GENERAL).
 *       · 038 — texto con «califica» → lee el contexto por `conversationId`
 *         y mueve al lead a la primera de `lead.nextStages` con
 *         `POST /api/bot/stage` (o a la etapa que diga «califica a <etapa>»),
 *         y luego contesta como siempre.
 *     Los avisos `conversation.deleted` solo se acusan.
 *
 * 075 — Tres perillas más, por despacho, para la red de seguridad y el turno
 * superado (todas apagadas por defecto: los demás guiones no cambian):
 *   · `estado.conDispatchId` (o una función del evento): responde con
 *     `dispatchId` (el `event_id` del contrato) y `dropIfSuperseded: true`,
 *     como AGENTE-GENERAL en Cloud. Ante el 409 calla.
 *   · `estado.callar(evento)`: si devuelve true, acusa recibo y no contesta
 *     nada (el turno que se cuelga).
 *   · `estado.demora(evento)`: cuánto «piensa» ese despacho (ms); sin ella,
 *     `demoraMs`. Sirve para responder tarde.
 *
 * Todo lo recibido queda en `estado.recibidos` (con `firmaOk` según el esquema
 * del evento, cabeceras y la hora) y lo que contestó el CRM a cada respuesta,
 * en `estado.respuestas`. El cuerpo que llega es el ENVOLTORIO del contrato
 * (§4): `event`, `event_id`, `conversation`, `contact`, `organization`,
 * `messageIds`, `turn` y `capabilities` — no el evento interno del CRM.
 *
 * ---------------------------------------------------------------------------
 * Configuración local estándar de los guiones (036)
 * ---------------------------------------------------------------------------
 * La app (`pnpm dev`) y el guion leen el MISMO archivo de entorno:
 *
 *   APP_BASE_URL=http://localhost:3260        PORT=3260
 *   DATABASE_URL=postgresql://postgres:postgres@localhost:5433/whatspower_036_e2e
 *   WA_MOCK_ENABLED=true
 *   META_GRAPH_BASE_URL=http://localhost:3260/api/dev/wa-mock/graph
 *   OPENROUTER_BASE_URL=http://localhost:3260/api/dev/ai-mock
 *   OPENROUTER_API_TOKEN=<cualquiera>          OPENROUTER_MODEL=mock/agente
 *   ZERNIO_BASE_URL=http://localhost:3260/api/dev/zernio-mock
 *   ZOOM_BASE_URL=http://localhost:3260/api/dev/zoom-mock
 *   ZOOM_OAUTH_BASE_URL=http://localhost:3260/api/dev/zoom-mock
 *   CHANNELS=whatsapp,instagram,messenger,tiktok
 *   AGENT_COALESCE_MS=1500                     AGENDA=on
 *   AGENT_COALESCE_LARGO_MS=1500   (078: igual a la normal, así un «hola»
 *                                   espera lo mismo que lo demás)
 *   MEDIA_DIR=./.dev-media
 *   BOT_API_KEY=<16+ caracteres>              (la dirección contraria: /api/bot/*)
 *   BRAIN_DISPATCH_URL=http://127.0.0.1:3261/whatspower/dispatch
 *   AGENT_API_KEY=<16+ caracteres>            (Bearer del despacho, §2)
 *   ALBRA_CRM_HMAC_SECRET=<16+ caracteres>    (X-Signature del despacho, §2)
 *   (sin BRAIN_HEALTH_URL: el CRM pregunta al /api/v1/health del mismo origen)
 *   + BETTER_AUTH_SECRET, ENCRYPTION_KEY, META_WEBHOOK_VERIFY_TOKEN
 *
 *   node --env-file=.env.e2e-036 scripts/e2e-<guion>.mjs
 *
 * Los guiones dejan el interruptor del Agente APAGADO al terminar: con él
 * encendido y el cerebro falso ya cerrado, el siguiente guion vería cada
 * mensaje caer a un humano por error del cerebro.
 */
import { createServer } from "node:http";
import {
  EVENTO_TURNO,
  CABECERA_CONTRATO_FIRMA,
  CABECERA_CONTRATO_TIMESTAMP,
  CABECERA_CONTRATO_ORG,
  CABECERA_FIRMA,
  CABECERA_EVENTO,
  CABECERA_ORG,
  TIPO_OLVIDO,
  verificarTurno,
  firmaAvisoValida,
  leerSecretosDespacho,
} from "./contrato-despacho.mjs";

/** Lo que dice el `/health` de esta AGENTE-GENERAL de mentira. */
export const SALUD_FALSA = {
  status: "ok",
  db: "ok",
  version: "2.0.0-e2e",
  commit: "abc1234",
  commitVerified: true,
  mode: "estándar",
  llm: "crm",
  relay: { pendientes: 0, masViejoSegundos: null, ultimoErrorEn: null },
};

/** El acuse que manda antes de traspasar (AGENTE-GENERAL lo manda; Resultados lo cuenta). */
export const ACUSE_TRASPASO = "Claro, te comunico con una persona del equipo.";

/**
 * `BRAIN_DISPATCH_URL` como URL, validando que apunte a esta máquina: el
 * cerebro falso escucha aquí. Sale del proceso con un mensaje si no sirve.
 */
export function urlDelDespacho(env = process.env) {
  const raw = (env.BRAIN_DISPATCH_URL ?? "").trim();
  let url;
  try {
    url = new URL(raw);
  } catch {
    console.error(
      "Falta BRAIN_DISPATCH_URL. Arranca la app (y corre el guion) con algo como\n" +
        "  BRAIN_DISPATCH_URL=http://127.0.0.1:3261/whatspower/dispatch\n" +
        "Ver la configuración estándar en scripts/lib/cerebro-falso.mjs."
    );
    process.exit(1);
  }
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) {
    console.error(
      `BRAIN_DISPATCH_URL apunta a ${url.host}: el cerebro de prueba se levanta en esta máquina.`
    );
    process.exit(1);
  }
  // 078 — Sin esto, un «hola» del guion esperaría la espera larga (8 s por
  // defecto) y los guiones, que esperan AGENT_COALESCE_MS, irían a destiempo.
  if (env.AGENT_COALESCE_LARGO_MS === undefined) {
    console.error(
      "Falta AGENT_COALESCE_LARGO_MS en el entorno (de la app y del guion). En la\n" +
        "configuración estándar va igual a AGENT_COALESCE_MS, p. ej. AGENT_COALESCE_LARGO_MS=1500."
    );
    process.exit(1);
  }
  if ((env.BOT_API_KEY ?? "").length < 16) {
    console.error("BOT_API_KEY ausente o corta (<16): sin ella el cerebro no contesta por /api/bot/*.");
    process.exit(1);
  }
  // CONTRATOS_INTEGRACION §2 — los DOS secretos del despacho, la misma regla
  // fail-closed de leerConfigDespacho (config.ts): sin ellos el CRM no
  // despacha a ningún lado y el arnés no tiene nada que verificar.
  const secretos = leerSecretosDespacho(env);
  if (!secretos.ok) {
    console.error(
      "Faltan los secretos del contrato del despacho en el entorno (de la app y del guion):\n" +
        secretos.faltan.map((f) => `  - ${f} (mínimo 16 caracteres)`).join("\n") +
        "\nSon los dos que fija CONTRATOS_INTEGRACION §2: el Bearer y el secreto HMAC del despacho."
    );
    process.exit(1);
  }
  return url;
}

/**
 * Levanta el cerebro falso.
 *
 * @param {object} o
 * @param {string} o.base        origen del CRM (`APP_BASE_URL`)
 * @param {string} o.botKey      `BOT_API_KEY` — SOLO la dirección contraria
 *                               (lo que este cerebro manda por `/api/bot/*`)
 * @param {string} [o.agentKey]  `AGENT_API_KEY` — el Bearer del contrato que
 *                               este cerebro EXIGE (por omisión, el entorno)
 * @param {string} [o.hmacSecret] `ALBRA_CRM_HMAC_SECRET` — el secreto HMAC con
 *                               el que este cerebro VERIFICA (por omisión, el entorno)
 * @param {URL}   [o.url]        `BRAIN_DISPATCH_URL` (por defecto, la del entorno)
 * @param {"todas"|"prueba"|"ninguna"} [o.responder]
 *   a qué despachos contesta: a todos, solo a los del Laboratorio
 *   (`conversation.test`), o a ninguno (solo acusa y registra).
 * @param {boolean} [o.pensarPorElCrm]  pasa por `/api/bot/llm` (si no, eco fijo)
 * @param {number}  [o.demoraMs]        cuánto «piensa» antes de contestar
 * @param {boolean} [o.escuchar]        `false`: se crea apagado (`encender()`)
 */
export async function levantarCerebroFalso({
  base,
  botKey,
  agentKey = process.env.AGENT_API_KEY,
  hmacSecret = process.env.ALBRA_CRM_HMAC_SECRET,
  url = urlDelDespacho(),
  responder = "todas",
  pensarPorElCrm = true,
  demoraMs = 150,
  escuchar = true,
} = {}) {
  const estado = {
    /** El acuse del despacho: "ok" | "500" | "422" | "lento" | "colgado". */
    modo: "ok",
    lentoMs: 3000,
    /** El `/health`: "ok" | "503" | "colgada". */
    salud: "ok",
    responder,
    pensarPorElCrm,
    demoraMs,
    recibidos: [],
    /** Lo que contestó el CRM a lo que este cerebro mandó por `/api/bot/*`. */
    respuestas: [],
    /** Las llamadas al proxy `/api/bot/llm`. */
    llm: [],
    /** 038 — Lo que el contexto le dijo antes de mover la etapa. */
    contextos: [],
    saludPedidos: 0,
    /** 075 — boolean o `(evento) => boolean`. */
    conDispatchId: false,
    /** 075 — `(evento) => boolean`: acusa y no contesta. */
    callar: null,
    /** 075 — `(evento) => ms`: cuánto piensa ese despacho. */
    demora: null,
  };
  /** Respuestas en vuelo: `esperar()` las deja terminar antes de cerrar. */
  const enVuelo = new Set();

  const alCrm = async (ruta, cuerpo, convId, tipo) => {
    try {
      const r = await fetch(`${base}${ruta}`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": botKey },
        body: JSON.stringify(cuerpo),
      });
      const json = await r.json().catch(() => null);
      estado.respuestas.push({
        convId,
        tipo,
        ruta,
        status: r.status,
        json,
        texto: cuerpo.text ?? null,
        dispatchId: cuerpo.dispatchId ?? null,
      });
      return { status: r.status, json };
    } catch (err) {
      estado.respuestas.push({ convId, tipo, ruta, status: 0, error: String(err) });
      return { status: 0, json: null };
    }
  };

  async function pensar(texto) {
    const eco = `Respuesta de prueba a «${texto.slice(0, 40)}»`;
    if (!estado.pensarPorElCrm) return eco;
    try {
      const r = await fetch(`${base}/api/bot/llm/chat/completions`, {
        method: "POST",
        // Como el SDK de OpenAI de AGENTE-GENERAL: la llave como Bearer.
        headers: { "content-type": "application/json", authorization: `Bearer ${botKey}` },
        body: JSON.stringify({
          model: "mock/agente",
          messages: [
            { role: "system", content: "Eres el agente de prueba del arnés E2E." },
            { role: "user", content: texto },
          ],
        }),
      });
      const json = await r.json().catch(() => null);
      const contenido = json?.choices?.[0]?.message?.content;
      estado.llm.push({ status: r.status, ok: typeof contenido === "string" });
      return typeof contenido === "string" && contenido.trim() ? contenido : eco;
    } catch (err) {
      estado.llm.push({ status: 0, error: String(err) });
      return eco;
    }
  }

  /** 038 — Como la herramienta `move_stage` de AGENTE-GENERAL: el contexto dice a dónde. */
  async function moverEtapa(convId, texto) {
    let contexto = null;
    try {
      const r = await fetch(`${base}/api/bot/context?conversationId=${encodeURIComponent(convId)}`, {
        headers: { "x-api-key": botKey },
      });
      contexto = await r.json().catch(() => null);
    } catch {}
    const pedida = /califica a (.+)$/i.exec(texto)?.[1]?.trim();
    const etapa = pedida ?? contexto?.lead?.nextStages?.[0]?.name;
    estado.contextos.push({ convId, nextStages: contexto?.lead?.nextStages ?? null });
    if (!etapa) return;
    await alCrm("/api/bot/stage", { conversationId: convId, stage: etapa }, convId, "etapa");
  }

  /** 075 — Lo que AGENTE-GENERAL agrega a su respuesta si el CRM anuncia el turno superado.
   *  El id que viaja es el `event_id` del contrato (§4) — la clave de idempotencia
   *  que el 409 `dispatch_superado` caza. */
  function sobreDelTurno(evento) {
    const quiere =
      typeof estado.conDispatchId === "function" ? estado.conDispatchId(evento) : estado.conDispatchId;
    if (!quiere) return {};
    return { dispatchId: evento.event_id, dropIfSuperseded: true };
  }

  async function contestar(evento) {
    const convId = evento.conversation.id;
    if (typeof estado.callar === "function" && estado.callar(evento)) return;
    // §4 — el turno llega envuelto: el texto de la ráfaga va unido por saltos
    // de línea en `turn.text` y los adjuntos como ids en `turn.media`.
    const texto = evento.turn?.text ?? "";
    // Como AGENTE-GENERAL con el candado de cierre: ante el relleno final, calla.
    if (evento.conversation.test === true && texto === "sale") return;
    if (/humano|asesor/i.test(texto)) {
      await alCrm("/api/bot/messages", { conversationId: convId, text: ACUSE_TRASPASO }, convId, "acuse");
      await alCrm("/api/bot/handoff", { conversationId: convId, reason: "cliente" }, convId, "handoff");
      return;
    }
    if (/califica/i.test(texto)) await moverEtapa(convId, texto);
    const respuesta = await pensar(texto);
    await alCrm(
      "/api/bot/messages",
      { conversationId: convId, text: respuesta, ...sobreDelTurno(evento) },
      convId,
      "mensaje"
    );
  }

  const debeContestar = (evento) =>
    evento &&
    evento.event === EVENTO_TURNO &&
    typeof evento.turn?.text === "string" &&
    evento.conversation?.id &&
    (estado.responder === "todas" ||
      (estado.responder === "prueba" && evento.conversation.test === true));

  const server = createServer((req, res) => {
    const ruta = (req.url ?? "").split("?")[0];
    if (req.method === "GET" && (ruta === "/health" || ruta === "/api/v1/health")) {
      estado.saludPedidos++;
      if (estado.salud === "colgada") return; // nunca contesta
      const sana = estado.salud === "ok";
      res.writeHead(sana ? 200 : 503, { "content-type": "application/json" });
      return res.end(JSON.stringify(sana ? SALUD_FALSA : { ...SALUD_FALSA, status: "degradado" }));
    }
    if (req.method !== "POST" || ruta !== url.pathname) {
      res.writeHead(404);
      return res.end();
    }
    const trozos = [];
    req.on("data", (c) => trozos.push(c));
    req.on("end", () => {
      // El cuerpo CRUDO, antes de parsear: es sobre esto que se firma.
      const crudo = Buffer.concat(trozos).toString("utf8");
      let evento = null;
      try {
        evento = JSON.parse(crudo);
      } catch {}
      const modo = estado.modo;
      // El esquema depende del evento: los turnos viajan con el CONTRATO
      // ESTÁNDAR (§2); los avisos `conversation.deleted` con el esquema
      // anterior (HMAC del cuerpo crudo con prefijo `sha256=`).
      const esAviso = evento?.type === TIPO_OLVIDO;
      const esTurno = evento?.event === EVENTO_TURNO;
      const verificacion = esTurno
        ? verificarTurno({
            crudo,
            secreto: hmacSecret,
            firma: req.headers[CABECERA_CONTRATO_FIRMA],
            timestamp: req.headers[CABECERA_CONTRATO_TIMESTAMP],
            authorization: req.headers.authorization,
            bearerEsperado: agentKey,
            orgRecibida: req.headers[CABECERA_CONTRATO_ORG],
            orgEsperada: evento?.organization?.id,
          })
        : null;
      const firmaOk = esTurno
        ? (verificacion?.ok ?? false)
        : esAviso
          ? firmaAvisoValida(hmacSecret, crudo, req.headers[CABECERA_FIRMA])
          : false;
      estado.recibidos.push({
        at: Date.now(),
        modo,
        crudo,
        evento,
        firmaOk,
        cabeceras: {
          // §2 — el turno: Bearer (booleano: la llave NO se registra),
          // X-Signature, X-Timestamp y el eco de la organización (el id).
          bearerOk: esTurno ? req.headers.authorization === `Bearer ${agentKey}` : null,
          firma: req.headers[CABECERA_CONTRATO_FIRMA] ?? null,
          timestamp: req.headers[CABECERA_CONTRATO_TIMESTAMP] ?? null,
          // La organización del turno (X-Org-Id) o la del aviso
          // (X-WhatsPower-Organization).
          org: (esTurno ? req.headers[CABECERA_CONTRATO_ORG] : req.headers[CABECERA_ORG]) ?? null,
          // Solo avisos: X-WhatsPower-Event (los turnos no lo llevan).
          evento: req.headers[CABECERA_EVENTO] ?? null,
          tipo: req.headers["content-type"] ?? null,
        },
      });
      const acusar = (status, cuerpo) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(status < 300 ? { status: "ok" } : (cuerpo ?? { error: "simulado" })));
        if (status >= 300 || !debeContestar(evento)) return;
        const demora = typeof estado.demora === "function" ? estado.demora(evento) : estado.demoraMs;
        const p = new Promise((r) => setTimeout(r, demora ?? estado.demoraMs))
          .then(() => contestar(evento))
          .finally(() => enVuelo.delete(p));
        enVuelo.add(p);
      };
      if (modo === "colgado") return; // ni acusa: el CRM corta por tiempo
      // El contrato antes que la simulación: sin contrato válido no hay "modo"
      // — 401 como el puente ante un turno sin contrato, 422 ante un cuerpo
      // que no es ni turno ni aviso.
      if (esTurno && !verificacion?.ok) {
        return acusar(401, { error: "firma_invalida", motivo: verificacion?.motivo ?? "sin contrato" });
      }
      if (esAviso && !firmaOk) return acusar(401, { error: "firma_invalida" });
      if (!esTurno && !esAviso) return acusar(422, { error: "cuerpo_fuera_de_contrato" });
      if (modo === "500") return acusar(500);
      if (modo === "422") return acusar(422);
      if (modo === "lento") return setTimeout(() => acusar(200), estado.lentoMs);
      acusar(200);
    });
  });

  let escuchando = false;
  const encender = () =>
    escuchando
      ? Promise.resolve()
      : new Promise((resolve, reject) => {
          server.once("error", reject);
          server.listen(Number(url.port || 80), url.hostname.replace(/^\[|\]$/g, ""), () => {
            server.off("error", reject);
            escuchando = true;
            resolve();
          });
        });
  const apagar = () =>
    !escuchando
      ? Promise.resolve()
      : new Promise((resolve) => {
          escuchando = false;
          server.closeAllConnections();
          server.close(() => resolve());
        });

  if (escuchar) await encender();

  const turnos = (convId) =>
    estado.recibidos.filter((r) => !r.evento?.type && r.evento?.conversation?.id === convId);
  return {
    estado,
    url,
    /** Los turnos (despachos) de esa conversación. */
    de: turnos,
    turnos,
    /** Los avisos `conversation.deleted` de esa conversación. */
    olvidos: (convId) =>
      estado.recibidos.filter(
        (r) => r.evento?.type === "conversation.deleted" && r.evento?.conversation?.id === convId
      ),
    /** Lo que este cerebro mandó por `/api/bot/*` sobre esa conversación. */
    respuestasDe: (convId) => estado.respuestas.filter((r) => r.convId === convId),
    encender,
    apagar,
    escuchando: () => escuchando,
    /** Deja terminar las respuestas en vuelo. */
    esperar: () => Promise.allSettled([...enVuelo]),
  };
}

/**
 * Enciende el interruptor del Agente. El CRM le pregunta al `/health` del
 * cerebro y guarda la respuesta 15 s: si un guion anterior lo dejó «caído»
 * en esa caché, el primer intento da 409 `sin_cerebro` aunque el cerebro
 * falso ya esté sano. Se reintenta hasta `ms`.
 *
 * `api(ruta, opts)` es el atajo del guion (con su sesión).
 */
export async function encenderAgente(api, { ms = 25000 } = {}) {
  const fin = Date.now() + ms;
  for (;;) {
    const r = await api("/api/agent/profile", {
      method: "PUT",
      body: JSON.stringify({ enabled: true }),
    });
    if (r.res.ok || r.res.status !== 409 || Date.now() > fin) return r;
    await new Promise((s) => setTimeout(s, 1000));
  }
}

/** Apaga el interruptor (siempre se puede). */
export const apagarAgente = (api) =>
  api("/api/agent/profile", { method: "PUT", body: JSON.stringify({ enabled: false }) });
