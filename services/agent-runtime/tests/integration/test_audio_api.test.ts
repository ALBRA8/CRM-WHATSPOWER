/**
 * Tests de integración del endpoint de audio — espejo de la capa API de
 * `api/routes/audio.py` sobre servidor real (start_api_server + fetch).
 *
 * Cobertura: 401 sin/inválido token, 403 sin permiso (y exención local
 * execution:run), 422 multipart inválido, 400 con bytes inválidos/vacíos
 * (mapeo confirmado del Python: AudioValidationError y
 * AudioFormatNotSupportedError → 400), 413 oversized (Content-Length
 * temprano y post-extracción de la parte file), mapeo de errores del
 * proveedor ASR (502/503/504/500) y transcripción OK con MockASRProvider.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { cleanup_runtime, make_runtime } from "../helpers.ts";
import { start_api_server } from "../../src/albra_seed/api/server.ts";
import { RequestContext } from "../../src/albra_seed/api/context.ts";
import { register_audio_routes } from "../../src/albra_seed/api/routes/audio.ts";
import {
  ASRAuthError,
  ASRNotConfiguredError,
  ASRRemoteError,
  ASRTimeoutError,
} from "../../src/albra_seed/audio/exceptions.ts";
import { MockASRProvider } from "../../src/albra_seed/audio/provider.ts";
import { DevTokenAuthenticator } from "../../src/albra_seed/security/auth.ts";
import type { Runtime } from "../../src/albra_seed/runtime/runtime.ts";

const TOKEN = "audio-token-XYZ";
const DEFAULT_BOUNDARY = "albra-test-boundary";
const TRANSCRIBE_PATH = "/api/v1/audio/transcribe";

interface AudioTestServer {
  base_url: string;
  stop: () => Promise<void>;
}

/**
 * Arranca el servidor real con las rutas de audio registradas vía el hook
 * `register_routes` (server.ts aún no construye el RequestContext: el test
 * lo construye y lo cierra sobre el hook, que es como lo montará el refactor).
 */
async function start_audio_server(runtime: Runtime): Promise<AudioTestServer> {
  const ctx = new RequestContext(runtime);
  const listening = await start_api_server(runtime, {
    install_dev_rules: true,
    port: 0, // puerto efímero (no pisar api_port del config)
    host: "127.0.0.1",
    register_routes: (router) => register_audio_routes(router, ctx),
  });
  return { base_url: `http://127.0.0.1:${listening.port}`, stop: listening.stop };
}

interface MultipartPart {
  name: string;
  filename?: string;
  content_type?: string;
  data: Uint8Array | string;
}

/** Construye un cuerpo multipart/form-data byte a byte (sin dependencias). */
function multipart_body(parts: MultipartPart[], boundary = DEFAULT_BOUNDARY): Uint8Array {
  const chunks: Buffer[] = [];
  for (const part of parts) {
    let disposition = `form-data; name="${part.name}"`;
    if (part.filename !== undefined) disposition += `; filename="${part.filename}"`;
    chunks.push(Buffer.from(`--${boundary}\r\n`, "utf8"));
    chunks.push(Buffer.from(`Content-Disposition: ${disposition}\r\n`, "utf8"));
    if (part.content_type !== undefined) {
      chunks.push(Buffer.from(`Content-Type: ${part.content_type}\r\n`, "utf8"));
    }
    chunks.push(Buffer.from("\r\n", "utf8"));
    chunks.push(typeof part.data === "string" ? Buffer.from(part.data, "utf8") : Buffer.from(part.data));
    chunks.push(Buffer.from("\r\n", "utf8"));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`, "utf8"));
  return Uint8Array.from(Buffer.concat(chunks));
}

/** Audio válido: firma OggS + relleno de ceros hasta `total` bytes. */
function ogg_bytes(total: number): Uint8Array {
  return Uint8Array.from(Buffer.concat([Buffer.from("OggS", "utf8"), Buffer.alloc(Math.max(total - 4, 0))]));
}

/** Cuerpo multipart válido por defecto (nota OGG + language). */
function valid_transcribe_body(): Uint8Array {
  return multipart_body([
    { name: "language", data: "es" },
    { name: "file", filename: "nota.ogg", content_type: "audio/ogg", data: ogg_bytes(64) },
  ]);
}

interface ApiResponse {
  status: number;
  json: any;
  headers: Headers;
}

/** POST multipart al endpoint con bearer opcional (token: omitido → sin header). */
async function post_multipart(
  base_url: string,
  body: Uint8Array,
  opts?: { token?: string | null; boundary?: string; content_type?: string },
): Promise<ApiResponse> {
  const headers: Record<string, string> = {
    "content-type":
      opts?.content_type ?? `multipart/form-data; boundary=${opts?.boundary ?? DEFAULT_BOUNDARY}`,
  };
  if (opts?.token) headers["authorization"] = `Bearer ${opts.token}`;
  const response = await fetch(`${base_url}${TRANSCRIBE_PATH}`, { method: "POST", headers, body });
  const text = await response.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  return { status: response.status, json, headers: response.headers };
}

/** Guarda/restaura claves de entorno tocadas por los tests. */
function save_env(keys: readonly string[]): Record<string, string | undefined> {
  const saved: Record<string, string | undefined> = {};
  for (const key of keys) saved[key] = process.env[key];
  return saved;
}

function restore_env(saved: Record<string, string | undefined>): void {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

const ASR_ENV_KEYS = [
  "ASR_MAX_FILE_BYTES",
  "ASR_PROVIDER",
  "ASR_API_KEY",
  "ASR_BASE_URL",
  "ASR_MODEL",
  "OPENAI_API_KEY",
  "OPENAI_BASE_URL",
] as const;

// =====================================================================
// Suite principal: runtime admin + MockASRProvider registrado
// =====================================================================

let runtime: Runtime;
let server: AudioTestServer;

beforeAll(async () => {
  runtime = await make_runtime({ dev_token: TOKEN });
  runtime.register("asr_provider", new MockASRProvider({ transcription_text: "nota de voz simulada" }));
  server = await start_audio_server(runtime);
});

afterAll(async () => {
  await server.stop();
  cleanup_runtime(runtime);
});

describe("Autenticación del endpoint de audio", () => {
  it("401 sin token Bearer", async () => {
    const { status, json } = await post_multipart(server.base_url, valid_transcribe_body());
    expect(status).toBe(401);
    expect(json["error"]["code"]).toBe("unauthorized");
  });

  it("401 con token inválido", async () => {
    const { status, json } = await post_multipart(server.base_url, valid_transcribe_body(), {
      token: "token-incorrecto",
    });
    expect(status).toBe(401);
    expect(json["error"]["code"]).toBe("invalid_token");
  });
});

describe("Autorización: 403 y exención local execution:run", () => {
  it("403 para rol reviewer (sin audio:transcribe ni execution:run)", async () => {
    const reviewer_runtime = await make_runtime({ dev_token: "rev-token" });
    reviewer_runtime.register(
      "authenticator",
      new DevTokenAuthenticator("rev-token", { roles: ["reviewer"], subject: "rev" }),
    );
    reviewer_runtime.register("asr_provider", new MockASRProvider({}));
    const reviewer_server = await start_audio_server(reviewer_runtime);
    try {
      const { status, json } = await post_multipart(reviewer_server.base_url, valid_transcribe_body(), {
        token: "rev-token",
      });
      expect(status).toBe(403);
      expect(json["error"]["code"]).toBe("unauthorized_scope");
      expect(json["error"]["message"]).toBe("audio:transcribe permission denied");
    } finally {
      await reviewer_server.stop();
      cleanup_runtime(reviewer_runtime);
    }
  });

  it("exención local: rol agent (execution:run) también puede transcribir", async () => {
    const agent_runtime = await make_runtime({ dev_token: "agent-token" });
    agent_runtime.register(
      "authenticator",
      new DevTokenAuthenticator("agent-token", { roles: ["agent"], subject: "agente" }),
    );
    agent_runtime.register("asr_provider", new MockASRProvider({ transcription_text: "vía exención" }));
    const agent_server = await start_audio_server(agent_runtime);
    try {
      const { status, json } = await post_multipart(agent_server.base_url, valid_transcribe_body(), {
        token: "agent-token",
      });
      expect(status).toBe(200);
      expect(json["text"]).toBe("vía exención");
    } finally {
      await agent_server.stop();
      cleanup_runtime(agent_runtime);
    }
  });
});

describe("Estructura del multipart", () => {
  it("422 con content-type no multipart", async () => {
    const response = await fetch(`${server.base_url}${TRANSCRIBE_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
      body: "{}",
    });
    expect(response.status).toBe(422);
    const json = (await response.json()) as { error: { code: string } };
    expect(json.error.code).toBe("validation_error");
  });

  it("422 multipart sin campo file", async () => {
    const body = multipart_body([{ name: "language", data: "es" }]);
    const { status, json } = await post_multipart(server.base_url, body, { token: TOKEN });
    expect(status).toBe(422);
    expect(json["error"]["code"]).toBe("validation_error");
  });
});

describe("Validación de bytes (mapeo de errores del Python)", () => {
  it("400 con bytes que no son audio (formato no reconocido)", async () => {
    const body = multipart_body([
      { name: "file", filename: "falso.ogg", content_type: "audio/ogg", data: "esto no es audio" },
    ]);
    const { status, json } = await post_multipart(server.base_url, body, { token: TOKEN });
    expect(status).toBe(400);
    expect(json["error"]["code"]).toBe("audio_format_not_supported");
    expect(json["error"]["message"]).toContain("Unsupported or unrecognized audio format");
  });

  it("400 con archivo vacío (0 bytes)", async () => {
    const body = multipart_body([
      { name: "file", filename: "vacio.ogg", content_type: "audio/ogg", data: new Uint8Array(0) },
    ]);
    const { status, json } = await post_multipart(server.base_url, body, { token: TOKEN });
    expect(status).toBe(400);
    expect(json["error"]["code"]).toBe("audio_validation_error");
    expect(json["error"]["message"]).toContain("Audio file is empty");
  });
});

describe("Límite de tamaño (ASR_MAX_FILE_BYTES)", () => {
  it("413 cuando la parte file excede el máximo (post-extracción)", async () => {
    const saved = save_env(["ASR_MAX_FILE_BYTES"]);
    process.env["ASR_MAX_FILE_BYTES"] = "1024";
    try {
      const body = multipart_body([
        { name: "file", filename: "grande.ogg", content_type: "audio/ogg", data: ogg_bytes(2048) },
      ]);
      const { status, json } = await post_multipart(server.base_url, body, { token: TOKEN });
      expect(status).toBe(413);
      expect(json["error"]["code"]).toBe("audio_payload_too_large");
      expect(json["error"]["message"]).toContain("exceeds the maximum allowed limit of 1024 bytes");
    } finally {
      restore_env(saved);
    }
  });

  it("413 temprano por Content-Length antes de leer el cuerpo", async () => {
    const saved = save_env(["ASR_MAX_FILE_BYTES"]);
    process.env["ASR_MAX_FILE_BYTES"] = "512";
    try {
      const body = multipart_body([
        { name: "file", filename: "enorme.ogg", content_type: "audio/ogg", data: ogg_bytes(200_000) },
      ]);
      const { status, json } = await post_multipart(server.base_url, body, { token: TOKEN });
      expect(status).toBe(413);
      expect(json["error"]["code"]).toBe("audio_payload_too_large");
      expect(json["error"]["message"]).toContain("exceeds the maximum allowed limit of 512 bytes");
    } finally {
      restore_env(saved);
    }
  });
});

describe("Transcripción OK con MockASRProvider", () => {
  it("devuelve el shape completo del TranscriptionResponse", async () => {
    const audio = ogg_bytes(64);
    const body = multipart_body([
      { name: "language", data: "es" },
      { name: "prompt", data: "contexto opcional" },
      { name: "file", filename: "nota.ogg", content_type: "audio/ogg", data: audio },
    ]);
    const { status, json } = await post_multipart(server.base_url, body, { token: TOKEN });
    expect(status).toBe(200);
    expect(json["text"]).toBe("nota de voz simulada");
    expect(json["language"]).toBe("es");
    expect(json["format"]).toBe("ogg");
    expect(json["provider"]).toBe("mock");
    expect(json["model"]).toBe("mock-asr-v1");
    expect(json["confidence"]).toBe(0.95);
    expect(json["duration"]).toBe(2.5);
    expect(typeof json["latency_ms"]).toBe("number");
    expect(json["metadata"]["bytes_received"]).toBe(audio.length);
    expect(json["metadata"]["filename"]).toBe("nota.ogg");
  });

  it("filename por defecto audio.<formato> cuando la parte no trae filename", async () => {
    const body = multipart_body([
      { name: "file", content_type: "audio/ogg", data: ogg_bytes(32) },
    ]);
    const { status, json } = await post_multipart(server.base_url, body, { token: TOKEN });
    expect(status).toBe(200);
    expect(json["metadata"]["filename"]).toBe("audio.ogg");
  });
});

// =====================================================================
// Mapeo de errores del proveedor ASR (orden de los except del Python)
// =====================================================================

describe("Mapeo de errores del proveedor ASR", () => {
  let error_runtime: Runtime;
  let error_server: AudioTestServer;

  beforeAll(async () => {
    error_runtime = await make_runtime({ dev_token: TOKEN });
    error_server = await start_audio_server(error_runtime);
  });

  afterAll(async () => {
    await error_server.stop();
    cleanup_runtime(error_runtime);
  });

  const cases: Array<{ title: string; error: Error; status: number; code: string; message?: string }> = [
    {
      title: "ASRTimeoutError → 504 asr_timeout_error",
      error: new ASRTimeoutError("timeout simulado del ASR"),
      status: 504,
      code: "asr_timeout_error",
    },
    {
      title: "ASRAuthError → 502 con detalle saneado",
      error: new ASRAuthError("detalle interno sensible"),
      status: 502,
      code: "asr_auth_error",
      message: "Remote ASR provider authentication failed.",
    },
    {
      title: "ASRRemoteError → 502 asr_remote_error",
      error: new ASRRemoteError("remoto roto"),
      status: 502,
      code: "asr_remote_error",
    },
    {
      title: "ASRNotConfiguredError → 503 asr_not_configured",
      error: new ASRNotConfiguredError("sin configurar"),
      status: 503,
      code: "asr_not_configured",
    },
  ];

  for (const test_case of cases) {
    it(test_case.title, async () => {
      error_runtime.register("asr_provider", new MockASRProvider({ error_to_raise: test_case.error }));
      const { status, json } = await post_multipart(error_server.base_url, valid_transcribe_body(), {
        token: TOKEN,
      });
      expect(status).toBe(test_case.status);
      expect(json["error"]["code"]).toBe(test_case.code);
      expect(json["error"]["message"]).toBe(test_case.message ?? test_case.error.message);
    });
  }

  it("error genérico del proveedor → 500 con el tipo redactado", async () => {
    error_runtime.register(
      "asr_provider",
      new MockASRProvider({ error_to_raise: new Error("boom") }),
    );
    const { status, json } = await post_multipart(error_server.base_url, valid_transcribe_body(), {
      token: TOKEN,
    });
    expect(status).toBe(500);
    expect(json["error"]["code"]).toBe("internal_error");
    expect(json["error"]["message"]).toBe("Transcription processing error: Error");
  });
});

// =====================================================================
// Fail-closed de configuración
// =====================================================================

describe("Fail-closed sin proveedor ASR", () => {
  it("503 asr_not_configured sin componente registrado ni entorno ASR", async () => {
    const saved = save_env(ASR_ENV_KEYS);
    for (const key of ASR_ENV_KEYS) delete process.env[key];
    try {
      const bare_runtime = await make_runtime({ dev_token: TOKEN });
      const bare_server = await start_audio_server(bare_runtime);
      try {
        const { status, json } = await post_multipart(bare_server.base_url, valid_transcribe_body(), {
          token: TOKEN,
        });
        expect(status).toBe(503);
        expect(json["error"]["code"]).toBe("asr_not_configured");
        expect(json["error"]["message"]).toContain("ASR provider is not configured");
      } finally {
        await bare_server.stop();
        cleanup_runtime(bare_runtime);
      }
    } finally {
      restore_env(saved);
    }
  });
});
