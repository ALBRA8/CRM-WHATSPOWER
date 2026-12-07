import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import {
  armarEvento,
  construirEventoOlvido,
  envolverEvento,
  firmarContrato,
  firmarCuerpo,
  EVENTO_TURNO,
  TIPO_OLVIDO,
  CABECERA_CONTRATO_FIRMA,
  CABECERA_CONTRATO_ORG,
  CABECERA_CONTRATO_TIMESTAMP,
  CABECERA_EVENTO,
  CABECERA_FIRMA,
  CABECERA_ORG,
} from "@/server/agents/brains/contract";
import { leerConfigDespacho, urlSaludCerebro } from "@/server/agents/brains/config";
import { entregar } from "@/server/agents/brains/deliver";
import { levantarCerebroFalso } from "../../scripts/lib/cerebro-falso.mjs";
import {
  EVENTO_TURNO as ESPEJO_EVENTO_TURNO,
  TIPO_OLVIDO as ESPEJO_TIPO_OLVIDO,
  CABECERA_CONTRATO_FIRMA as ESPEJO_FIRMA,
  CABECERA_CONTRATO_TIMESTAMP as ESPEJO_TIMESTAMP,
  CABECERA_CONTRATO_ORG as ESPEJO_ORG,
  CABECERA_FIRMA as ESPEJO_FIRMA_AVISO,
  CABECERA_EVENTO as ESPEJO_EVENTO_AVISO,
  CABECERA_ORG as ESPEJO_ORG_AVISO,
  VENTANA_TIMESTAMP_SEGUNDOS,
  MIN_LLAVE,
  firmarContrato as espejoFirmarContrato,
  firmarCuerpoAviso,
  verificarTurno,
  firmaAvisoValida,
  leerSecretosDespacho,
} from "../../scripts/lib/contrato-despacho.mjs";

/**
 * Centinela del arnés E2E — el cerebro falso (`scripts/lib/cerebro-falso.mjs`)
 * y su espejo del contrato (`scripts/lib/contrato-despacho.mjs`) contra el
 * contrato REAL del despacho (`src/server/agents/brains/contract.ts`, que
 * ejecuta `entregar()` en producción).
 *
 * El arnés se quedó atrás una vez: d609e06 cambió el despacho al CONTRATO
 * ESTÁNDAR (§2 Bearer + X-Signature sobre cuerpo + X-Timestamp, §4 cuerpo
 * envuelto) y `cerebro-falso.mjs` siguió verificando el esquema anterior
 * (sha256= con BOT_API_KEY), así que todo el arnés E2E quedó sordo. Esta
 * prueba existe para que eso no pueda volver a pasar sin que rompa el CI:
 * si el contrato cambia y el espejo no, falla aquí.
 *
 * El espejo vive en `scripts/lib/` porque los guiones corren con `node` plano
 * y el módulo del contrato (TS con alias `@/` y congelado) no se puede
 * importar desde ahí; la igualdad la garantiza ESTA prueba, no la piedad.
 */

const SECRETO = "hmac-del-contrato-e2e-0001";
const BEARER = "agent-key-del-contrato-0001";
const BOT_KEY = "bot-key-de-prueba-0000001";

/** Lo que el cerebro falso registra por cada POST que recibe (módulo .mjs sin tipos). */
type TipoRecibido = {
  firmaOk?: boolean;
  cabeceras?: {
    bearerOk?: boolean | null;
    firma?: string | null;
    timestamp?: string | null;
    org?: string | null;
    evento?: string | null;
    tipo?: string | null;
  };
  evento?: {
    event?: string;
    event_id?: string;
    turn?: { text?: string; media?: string[]; sinceLastReplyMs?: number };
    messageIds?: string[];
    organization?: { id?: string };
    capabilities?: unknown;
    [k: string]: unknown;
  } | null;
};

function evento() {
  return armarEvento({
    dispatchId: "dsp_centinela000000001",
    organization: { id: "org_centinela", slug: "mi-negocio" },
    conversation: {
      id: "cv_centinela",
      channel: "whatsapp",
      aiEnabled: true,
      windowOpen: true,
      windowExpiresAt: new Date("2026-10-09T05:10:11.000Z"),
    },
    contact: { id: "ct_centinela", displayName: "Ana Centinela", identity: "5215512345678" },
    messages: [
      {
        id: "msg_1",
        createdAt: new Date("2026-10-08T05:10:03.000Z"),
        type: "text",
        text: "hola, ¿tienen el modelo azul?",
        media: null,
      },
    ],
    firstMessageAt: new Date("2026-10-08T05:10:03.000Z"),
    lastMessageAt: new Date("2026-10-08T05:10:11.000Z"),
  });
}

describe("las constantes del espejo SON las del contrato", () => {
  it("los nombres de cabecera, el evento y el aviso, byte a byte", () => {
    expect(ESPEJO_EVENTO_TURNO).toBe(EVENTO_TURNO);
    expect(ESPEJO_TIPO_OLVIDO).toBe(TIPO_OLVIDO);
    expect(ESPEJO_FIRMA).toBe(CABECERA_CONTRATO_FIRMA);
    expect(ESPEJO_TIMESTAMP).toBe(CABECERA_CONTRATO_TIMESTAMP);
    expect(ESPEJO_ORG).toBe(CABECERA_CONTRATO_ORG);
    expect(ESPEJO_FIRMA_AVISO).toBe(CABECERA_FIRMA);
    expect(ESPEJO_EVENTO_AVISO).toBe(CABECERA_EVENTO);
    expect(ESPEJO_ORG_AVISO).toBe(CABECERA_ORG);
  });

  it("la ventana del X-Timestamp es la del contrato (±300 s) y la llave mínima también", () => {
    expect(VENTANA_TIMESTAMP_SEGUNDOS).toBe(300);
    expect(MIN_LLAVE).toBe(16);
  });
});

describe("la fórmula de firma del espejo es la del contrato", () => {
  const casos: [string, string, string][] = [
    ['{"event":"conversation.turn.received"}', SECRETO, "1760000000"],
    ["", SECRETO, "0"],
    ["cuerpo con ñ y saltos\nde línea", SECRETO, "1760000001"],
    ['{"x":1}', "otro-secreto-del-contrato", "1760000002"],
  ];

  it.each(casos)("firma igual que firmarContrato (%s)", (cuerpo, secreto, ts) => {
    expect(espejoFirmarContrato(cuerpo, secreto, ts)).toBe(firmarContrato(cuerpo, secreto, ts));
  });

  it("sin prefijo, como la verifica el puente", () => {
    expect(espejoFirmarContrato("{}", SECRETO, "1760000000")).not.toContain("sha256=");
  });

  it("el aviso (esquema anterior) firma como firmarCuerpo: con prefijo sha256=", () => {
    const cuerpo = JSON.stringify(construirEventoOlvido({
      eventId: "evt_1",
      organization: { id: "org_centinela", slug: "mi-negocio" },
      conversation: { id: "cv_centinela", channel: "whatsapp" },
      contact: { id: "ct_centinela", identity: "5215512345678" },
      deletedAt: new Date("2026-10-08T05:10:03.000Z"),
    }));
    expect(firmarCuerpoAviso(cuerpo, SECRETO)).toBe(firmarCuerpo(cuerpo, SECRETO));
    expect(firmaAvisoValida(SECRETO, cuerpo, firmarCuerpo(cuerpo, SECRETO))).toBe(true);
    expect(firmaAvisoValida(SECRETO, cuerpo + " ", firmarCuerpo(cuerpo, SECRETO))).toBe(false);
    expect(firmaAvisoValida(`${SECRETO}x`, cuerpo, firmarCuerpo(cuerpo, SECRETO))).toBe(false);
  });
});

describe("la lectura de secretos del espejo decide lo mismo que leerConfigDespacho", () => {
  const URL_OK = "http://127.0.0.1:3005/crm/dispatch";
  const activo = (env: Record<string, string | undefined>) =>
    leerConfigDespacho({ BRAIN_DISPATCH_URL: URL_OK, ...env }).active;
  const espejoOk = (env: Record<string, string | undefined>) => leerSecretosDespacho(env).ok;

  it.each([
    ["ambos válidos", { AGENT_API_KEY: BEARER, ALBRA_CRM_HMAC_SECRET: SECRETO }],
    ["bearer corto", { AGENT_API_KEY: "corto", ALBRA_CRM_HMAC_SECRET: SECRETO }],
    ["secreto corto", { AGENT_API_KEY: BEARER, ALBRA_CRM_HMAC_SECRET: "corto" }],
    ["ambos ausentes", {}],
    ["exactamente 16", { AGENT_API_KEY: "a".repeat(16), ALBRA_CRM_HMAC_SECRET: "b".repeat(16) }],
  ])("%s → la misma decisión", (_nombre, env) => {
    expect(espejoOk(env)).toBe(activo(env));
  });

  it("si faltan, nombra las variables exactas que faltan", () => {
    expect(leerSecretosDespacho({}).faltan).toEqual(["AGENT_API_KEY", "ALBRA_CRM_HMAC_SECRET"]);
    // Una llave de 1 carácter también cuenta como ausente (mínimo 16).
    expect(leerSecretosDespacho({ AGENT_API_KEY: "x" }).faltan).toEqual([
      "AGENT_API_KEY",
      "ALBRA_CRM_HMAC_SECRET",
    ]);
    expect(
      leerSecretosDespacho({ AGENT_API_KEY: BEARER, ALBRA_CRM_HMAC_SECRET: "x" }).faltan
    ).toEqual(["ALBRA_CRM_HMAC_SECRET"]);
  });
});

describe("verificarTurno — la regla §2 completa, en tiempo constante", () => {
  const cuerpo = JSON.stringify(envolverEvento(evento()));
  const ts = "1760000000";
  const base = {
    crudo: cuerpo,
    secreto: SECRETO,
    timestamp: ts,
    authorization: `Bearer ${BEARER}`,
    bearerEsperado: BEARER,
    orgRecibida: "org_centinela",
    orgEsperada: "org_centinela",
    ahoraMs: Number(ts) * 1000,
  };

  it("acepta el turno con el contrato completo", () => {
    expect(verificarTurno({ ...base, firma: firmarContrato(cuerpo, SECRETO, ts) }).ok).toBe(true);
  });

  it("rechaza firma ausente, con prefijo, de otro secreto o de otro cuerpo", () => {
    expect(verificarTurno({ ...base, firma: null }).ok).toBe(false);
    expect(verificarTurno({ ...base, firma: `sha256=${firmarContrato(cuerpo, SECRETO, ts)}` }).ok).toBe(false);
    expect(verificarTurno({ ...base, firma: firmarContrato(cuerpo, `${SECRETO}x`, ts) }).ok).toBe(false);
    expect(verificarTurno({ ...base, firma: firmarContrato(cuerpo + " ", SECRETO, ts) }).ok).toBe(false);
  });

  it("rechaza timestamp mal formado y fuera de la ventana (±300 s)", () => {
    const firma = firmarContrato(cuerpo, SECRETO, ts);
    expect(verificarTurno({ ...base, timestamp: "no-es-numero", firma }).ok).toBe(false);
    const viejo = String(Number(ts) - VENTANA_TIMESTAMP_SEGUNDOS - 1);
    expect(verificarTurno({ ...base, timestamp: viejo, firma: firmarContrato(cuerpo, SECRETO, viejo) }).ok).toBe(false);
    const nuevo = String(Number(ts) + VENTANA_TIMESTAMP_SEGUNDOS + 1);
    expect(verificarTurno({ ...base, timestamp: nuevo, firma: firmarContrato(cuerpo, SECRETO, nuevo) }).ok).toBe(false);
    // Y en el borde exacto sí vale.
    const borde = String(Number(ts) + VENTANA_TIMESTAMP_SEGUNDOS);
    expect(verificarTurno({ ...base, timestamp: borde, firma: firmarContrato(cuerpo, SECRETO, borde) }).ok).toBe(true);
  });

  it("rechaza un Bearer que no es el del contrato y el eco de organización falso", () => {
    const firma = firmarContrato(cuerpo, SECRETO, ts);
    expect(verificarTurno({ ...base, authorization: `Bearer ${BOT_KEY}`, firma }).ok).toBe(false);
    expect(verificarTurno({ ...base, orgRecibida: "otra-org", firma }).ok).toBe(false);
    expect(verificarTurno({ ...base, orgRecibida: null, firma }).ok).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Ciclo completo: lo que `entregar()` manda, el cerebro falso lo acepta.
// ---------------------------------------------------------------------------

/** Un puerto libre a partir de 3361 (el arnés corre fuera de este proceso). */
function puertoLibre(desde: number): number {
  return desde + Math.floor(Math.random() * 40);
}

/** Un servidor mínimo que captura lo que el cerebro falso le manda al CRM. */
async function servidorDeCaptura() {
  const capturados: { ruta: string | undefined; cuerpo: Record<string, unknown> }[] = [];
  const srv = createServer((req, res) => {
    let cuerpo = "";
    req.on("data", (c: Buffer) => (cuerpo += c.toString("utf8")));
    req.on("end", () => {
      capturados.push({ ruta: req.url, cuerpo: JSON.parse(cuerpo || "{}") });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ status: "ok" }));
    });
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const { port } = srv.address() as AddressInfo;
  return { srv, capturados, base: `http://127.0.0.1:${port}` };
}

describe("ciclo completo — el despacho REAL (entregar) y el cerebro falso, mismo contrato", () => {
  it("el POST de entregar() entra con contrato válido y el cuerpo ES el envoltorio §4", async () => {
    const { base, capturados, srv } = await servidorDeCaptura();
    const cerebro = await levantarCerebroFalso({
      base,
      botKey: BOT_KEY,
      agentKey: BEARER,
      hmacSecret: SECRETO,
      url: new URL(`http://127.0.0.1:${puertoLibre(3361)}/whatspower/dispatch`),
      pensarPorElCrm: false,
    });
    try {
      const r = await entregar(evento(), {
        url: cerebro.url.toString(),
        secret: SECRETO,
        bearer: BEARER,
      });
      expect(r).toEqual({ ok: true });

      const [recibido] = cerebro.estado.recibidos as TipoRecibido[];
      expect(recibido?.firmaOk).toBe(true);
      // La forma del cuerpo: lo que entregar() serializó es EXACTAMENTE el
      // envoltorio del contrato que el cerebro entiende (§4). El único campo
      // que no se puede congelar es sinceLastReplyMs (lo pone el reloj).
      const esperado = envolverEvento(evento());
      const { sinceLastReplyMs, ...turnRecibido } = recibido?.evento?.turn ?? {};
      expect({ ...recibido?.evento, turn: turnRecibido }).toEqual({
        ...esperado,
        turn: (({ sinceLastReplyMs: _omitida, ...resto }) => resto)(esperado.turn),
      });
      expect(Number.isFinite(sinceLastReplyMs)).toBe(true);
      expect(recibido?.evento?.event_id).toBe("dsp_centinela000000001");
      expect(recibido?.evento?.turn?.text).toBe("hola, ¿tienen el modelo azul?");
      // Las cabeceras del contrato, grabadas tal cual.
      expect(recibido?.cabeceras?.bearerOk).toBe(true);
      expect(recibido?.cabeceras?.org).toBe("org_centinela");
      expect(recibido?.cabeceras?.evento).toBeNull();
      expect(Number(recibido?.cabeceras?.timestamp)).toBeGreaterThan(0);
      expect(String(recibido?.cabeceras?.firma)).not.toContain("sha256=");

      // El cerebro CONTESTÓ por /api/bot/* con su eco (y sin dispatchId: no se
      // pidió conDispatchId).
      await cerebro.esperar();
      const respuesta = capturados.find((c) => c.ruta === "/api/bot/messages");
      expect(respuesta).toBeDefined();
      expect(String(respuesta?.cuerpo.text)).toContain("hola, ¿tienen el modelo azul?");
      expect(respuesta?.cuerpo.dispatchId).toBeUndefined();
    } finally {
      await cerebro.apagar();
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });

  it("con conDispatchId, responde con el event_id del contrato y dropIfSuperseded", async () => {
    const { base, capturados, srv } = await servidorDeCaptura();
    const cerebro = await levantarCerebroFalso({
      base,
      botKey: BOT_KEY,
      agentKey: BEARER,
      hmacSecret: SECRETO,
      url: new URL(`http://127.0.0.1:${puertoLibre(3401)}/whatspower/dispatch`),
      pensarPorElCrm: false,
    });
    cerebro.estado.conDispatchId = true;
    try {
      const r = await entregar(evento(), {
        url: cerebro.url.toString(),
        secret: SECRETO,
        bearer: BEARER,
      });
      expect(r).toEqual({ ok: true });
      await cerebro.esperar();
      const respuesta = capturados.find((c) => c.ruta === "/api/bot/messages");
      expect(respuesta?.cuerpo.dispatchId).toBe("dsp_centinela000000001");
      expect(respuesta?.cuerpo.dropIfSuperseded).toBe(true);
    } finally {
      await cerebro.apagar();
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });

  it("cada divergencia detona: cuerpo alterado, Bearer ajeno, timestamp viejo, org falsa", async () => {
    const { base, srv } = await servidorDeCaptura();
    const cerebro = await levantarCerebroFalso({
      base,
      botKey: BOT_KEY,
      agentKey: BEARER,
      hmacSecret: SECRETO,
      url: new URL(`http://127.0.0.1:${puertoLibre(3441)}/whatspower/dispatch`),
      pensarPorElCrm: false,
      responder: "ninguna",
    });
    const destino = { url: cerebro.url.toString(), secret: SECRETO, bearer: BEARER };
    /** Envía el despacho de entregar() tras tocar lo que sale por la red. */
    const conIntermediario = (
      tocar: (init: RequestInit) => void
    ): Promise<Awaited<ReturnType<typeof entregar>>> => {
      const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
        const copia: RequestInit = { ...init };
        tocar(copia);
        return fetch(url, copia);
      }) as typeof fetch;
      return entregar(evento(), destino, { fetchImpl });
    };

    try {
      // El cuerpo firmado llega ALTERADO: el receptor no puede reproducir la firma.
      const alterado = await conIntermediario((init) => {
        init.body = `${String(init.body)} `;
      });
      expect(alterado).toMatchObject({ ok: false, reintentable: false });
      expect((cerebro.estado.recibidos.at(-1) as TipoRecibido | undefined)?.firmaOk).toBe(false);

      // El Bearer no es el del contrato (la llave del bot, el cableado viejo).
      const conBotKey = await conIntermediario((init) => {
        const h = init.headers as Record<string, string>;
        h["authorization"] = `Bearer ${BOT_KEY}`;
      });
      expect(conBotKey).toMatchObject({ ok: false, reintentable: false });
      expect((cerebro.estado.recibidos.at(-1) as TipoRecibido | undefined)?.cabeceras?.bearerOk).toBe(false);

      // Timestamp re-firmado PERO fuera de la ventana: solo la ventana falla.
      const viejo = await conIntermediario((init) => {
        const h = init.headers as Record<string, string>;
        const ts = String(Math.floor(Date.now() / 1000) - VENTANA_TIMESTAMP_SEGUNDOS - 1);
        h[CABECERA_CONTRATO_TIMESTAMP] = ts;
        h[CABECERA_CONTRATO_FIRMA] = firmarContrato(String(init.body), SECRETO, ts);
      });
      expect(viejo).toMatchObject({ ok: false, reintentable: false });

      // El eco de organización no es el id de la organización del cuerpo.
      const orgFalsa = await conIntermediario((init) => {
        (init.headers as Record<string, string>)[CABECERA_CONTRATO_ORG] = "org_otra";
      });
      expect(orgFalsa).toMatchObject({ ok: false, reintentable: false });
    } finally {
      await cerebro.apagar();
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });

  it("el cuerpo del esquema ANTERIOR (el evento interno, firmado bien) → 422, como el puente", async () => {
    const { base, srv } = await servidorDeCaptura();
    const cerebro = await levantarCerebroFalso({
      base,
      botKey: BOT_KEY,
      agentKey: BEARER,
      hmacSecret: SECRETO,
      url: new URL(`http://127.0.0.1:${puertoLibre(3481)}/whatspower/dispatch`),
      responder: "ninguna",
    });
    try {
      // Firmado CORRECTAMENTE con el contrato §2, pero el cuerpo es el evento
      // interno (no el envoltorio §4): el receptor lo rechaza con 422.
      const cuerpo = JSON.stringify(evento());
      const ts = String(Math.floor(Date.now() / 1000));
      const res = await fetch(cerebro.url.toString(), {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${BEARER}`,
          [CABECERA_CONTRATO_FIRMA]: firmarContrato(cuerpo, SECRETO, ts),
          [CABECERA_CONTRATO_TIMESTAMP]: ts,
          [CABECERA_CONTRATO_ORG]: "org_centinela",
        },
        body: cuerpo,
      });
      expect(res.status).toBe(422);
      // Un cuerpo que no es ni turno ni aviso no entra por NINGUNA puerta de
      // autenticación (firmaOk false) y el cerebro lo rechaza sin contestar.
      const recibido = cerebro.estado.recibidos.at(-1) as TipoRecibido | undefined;
      expect(recibido?.firmaOk).toBe(false);
      expect(recibido?.evento?.event).toBeUndefined();
    } finally {
      await cerebro.apagar();
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });

  it("el cableado VIEJO (sha256= con BOT_API_KEY) ya no abre la puerta", async () => {
    const { base, srv } = await servidorDeCaptura();
    const cerebro = await levantarCerebroFalso({
      base,
      botKey: BOT_KEY,
      agentKey: BEARER,
      hmacSecret: SECRETO,
      url: new URL(`http://127.0.0.1:${puertoLibre(3521)}/whatspower/dispatch`),
      responder: "ninguna",
    });
    try {
      const cuerpo = JSON.stringify(envolverEvento(evento()));
      const res = await fetch(cerebro.url.toString(), {
        method: "POST",
        headers: {
          "content-type": "application/json",
          [CABECERA_FIRMA]: firmarCuerpo(cuerpo, BOT_KEY),
        },
        body: cuerpo,
      });
      expect(res.status).toBe(401);
      const recibido = cerebro.estado.recibidos.at(-1) as TipoRecibido | undefined;
      expect(recibido?.firmaOk).toBe(false);
      // El cableado viejo ni siquiera llevaba el Bearer del contrato.
      expect(recibido?.cabeceras?.bearerOk).toBe(false);
    } finally {
      await cerebro.apagar();
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });

  it("el aviso conversation.deleted sigue entrando con su esquema (026), y con otro secreto no", async () => {
    const { base, srv } = await servidorDeCaptura();
    const cerebro = await levantarCerebroFalso({
      base,
      botKey: BOT_KEY,
      agentKey: BEARER,
      hmacSecret: SECRETO,
      url: new URL(`http://127.0.0.1:${puertoLibre(3561)}/whatspower/dispatch`),
      responder: "ninguna",
    });
    const aviso = construirEventoOlvido({
      eventId: "evt_centinela1",
      organization: { id: "org_centinela", slug: "mi-negocio" },
      conversation: { id: "cv_centinela", channel: "whatsapp" },
      contact: { id: "ct_centinela", identity: "5215512345678" },
      deletedAt: new Date("2026-10-08T05:10:03.000Z"),
    });
    const enviar = async (secreto: string) =>
      fetch(cerebro.url.toString(), {
        method: "POST",
        headers: {
          "content-type": "application/json",
          [CABECERA_FIRMA]: firmarCuerpo(JSON.stringify(aviso), secreto),
          [CABECERA_EVENTO]: aviso.type,
          [CABECERA_ORG]: aviso.organization.slug ?? aviso.organization.id,
        },
        body: JSON.stringify(aviso),
      });

    try {
      const bien = await enviar(SECRETO);
      expect(bien.status).toBe(200);
      const olvidos = cerebro.olvidos("cv_centinela") as TipoRecibido[];
      const recibido = olvidos[0];
      expect(recibido?.firmaOk).toBe(true);
      expect(recibido?.cabeceras?.evento).toBe(TIPO_OLVIDO);
      expect(recibido?.cabeceras?.org).toBe("mi-negocio");

      const mal = await enviar(BOT_KEY);
      expect(mal.status).toBe(401);
      expect((cerebro.olvidos("cv_centinela") as TipoRecibido[]).at(-1)?.firmaOk).toBe(false);
    } finally {
      await cerebro.apagar();
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });

  it("el health que pregunta el CRM (urlSaludCerebro → /api/v1/health) responde 200", async () => {
    const cerebro = await levantarCerebroFalso({
      base: "http://127.0.0.1:9",
      botKey: BOT_KEY,
      agentKey: BEARER,
      hmacSecret: SECRETO,
      url: new URL(`http://127.0.0.1:${puertoLibre(3601)}/whatspower/dispatch`),
      responder: "ninguna",
    });
    try {
      // El CRM pregunta al mismo origen del despacho (config.urlSaludCerebro).
      const salud = await fetch(
        urlSaludCerebro({
          BRAIN_DISPATCH_URL: cerebro.url.toString(),
          AGENT_API_KEY: BEARER,
          ALBRA_CRM_HMAC_SECRET: SECRETO,
        })!
      );
      expect(salud.status).toBe(200);
      const cuerpo = (await salud.json()) as { status?: string };
      expect(cuerpo.status).toBe("ok");
      // El /health clásico sigue ahí (BRAIN_HEALTH_URL explícita).
      const clasico = await fetch(new URL("/health", cerebro.url.toString()));
      expect(clasico.status).toBe(200);
    } finally {
      await cerebro.apagar();
    }
  });
});
