/**
 * Espejo de tests/unit/test_audio_transcribe.py — subsistema de audio/ASR.
 *
 * Secciones espejadas: validadores, proveedores (unit) y fail-closed sin
 * credenciales (honestidad del proveedor, incluida la resolución por entorno).
 * Las secciones 3-7 del original (API HTTP via FastAPI, RBAC por request,
 * render_app/CORS) prueban la capa api/security y se espejan con los módulos
 * que las implementan; aquí se cubre el núcleo audio/ completo.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  ASRNotConfiguredError,
  ASRTimeoutError,
  AudioFormatNotSupportedError,
  AudioPayloadTooLargeError,
  AudioValidationError,
} from "../../src/albra_seed/audio/exceptions.ts";
import {
  MockASRProvider,
  RestASRProvider,
  get_default_asr_provider,
} from "../../src/albra_seed/audio/provider.ts";
import { detect_audio_format, validate_audio_bytes } from "../../src/albra_seed/audio/validators.ts";

/** Prefijo de cabecera + relleno de ceros (equivale a bytes + b"\x00" * n). */
function audio_bytes(prefix: number[], pad = 20): Uint8Array {
  return Uint8Array.from([...prefix, ...new Array<number>(pad).fill(0)]);
}

// Cabeceras válidas de ejemplo para los distintos contenedores de audio
const OGG_HEADER = audio_bytes(
  [0x4f, 0x67, 0x67, 0x53, 0x00, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
  30,
);
const WAV_HEADER = audio_bytes([
  0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x41, 0x56, 0x45, 0x66, 0x6d, 0x74, 0x20,
  0x10, 0x00, 0x00, 0x00,
]);
const MP3_ID3_HEADER = audio_bytes([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
const MP3_SYNC_HEADER = audio_bytes([0xff, 0xfb, 0x90, 0x64]);
const FLAC_HEADER = audio_bytes([0x66, 0x4c, 0x61, 0x43, 0x00, 0x00, 0x00, 0x22]);
const WEBM_HEADER = audio_bytes([0x1a, 0x45, 0xdf, 0xa3, 0x01, 0x00, 0x00, 0x00]);

function text_bytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

// =====================================================================
// 1. Tests de validadores
// =====================================================================

describe("1. Validadores de audio", () => {
  it("detect_audio_format reconoce las firmas mágicas", () => {
    expect(detect_audio_format(OGG_HEADER)).toBe("ogg");
    expect(detect_audio_format(WAV_HEADER)).toBe("wav");
    expect(detect_audio_format(MP3_ID3_HEADER)).toBe("mp3");
    expect(detect_audio_format(MP3_SYNC_HEADER)).toBe("mp3");
    expect(detect_audio_format(FLAC_HEADER)).toBe("flac");
    expect(detect_audio_format(WEBM_HEADER)).toBe("webm");
    expect(detect_audio_format(text_bytes("TEXT_NOT_AUDIO"))).toBeNull();
    expect(detect_audio_format(new Uint8Array(0))).toBeNull();
  });

  it("validate_audio_bytes acepta ogg y wav con su MIME", () => {
    let [fmt, mime] = validate_audio_bytes(OGG_HEADER, "voice_note.ogg");
    expect(fmt).toBe("ogg");
    expect(mime).toBe("audio/ogg");

    [fmt, mime] = validate_audio_bytes(WAV_HEADER, "sample.wav");
    expect(fmt).toBe("wav");
    expect(mime).toBe("audio/wav");
  });

  it("validate_audio_bytes rechaza archivos vacíos", () => {
    expect(() => validate_audio_bytes(new Uint8Array(0), "empty.ogg")).toThrow(AudioValidationError);
    expect(() => validate_audio_bytes(new Uint8Array(0), "empty.ogg")).toThrow("Audio file is empty");
  });

  it("validate_audio_bytes rechaza formatos no soportados", () => {
    const fake = text_bytes("This is just a text file renamed to audio.ogg");
    expect(() => validate_audio_bytes(fake, "fake.ogg")).toThrow(AudioFormatNotSupportedError);
    expect(() => validate_audio_bytes(fake, "fake.ogg")).toThrow("Unsupported or unrecognized");
  });

  it("validate_audio_bytes rechaza tamaños excesivos", () => {
    const big = Uint8Array.from([...OGG_HEADER, ...new Array<number>(1000).fill(0)]);
    expect(() => validate_audio_bytes(big, "large.ogg", 50)).toThrow(AudioPayloadTooLargeError);
    expect(() => validate_audio_bytes(big, "large.ogg", 50)).toThrow("exceeds the maximum allowed limit");
  });
});

// =====================================================================
// 2. Tests unitarios de proveedores
// =====================================================================

describe("2. Proveedores ASR (unit)", () => {
  it("MockASRProvider transcribe de forma determinista", async () => {
    const provider = new MockASRProvider({
      transcription_text: "Hola mundo",
      language: "es",
      duration: 3.0,
    });
    const res = await provider.transcribe(OGG_HEADER, "test.ogg", "audio/ogg", "es");
    expect(res.text).toBe("Hola mundo");
    expect(res.language).toBe("es");
    expect(res.duration).toBe(3.0);
    expect(res.provider).toBe("mock");
    expect(res.latency_ms).toBeGreaterThan(0);
  });

  it("MockASRProvider propaga el error configurado", async () => {
    const provider = new MockASRProvider({ error_to_raise: new ASRTimeoutError("Simulated timeout") });
    await expect(provider.transcribe(OGG_HEADER, "test.ogg", "audio/ogg")).rejects.toThrow(ASRTimeoutError);
    await expect(provider.transcribe(OGG_HEADER, "test.ogg", "audio/ogg")).rejects.toThrow("Simulated timeout");
  });

  it("RestASRProvider resuelve la URL del endpoint", () => {
    const p1 = new RestASRProvider({ base_url: "https://api.openai.com/v1", api_key: "test-key" });
    expect(p1.endpoint_url).toBe("https://api.openai.com/v1/audio/transcriptions");

    const p2 = new RestASRProvider({
      base_url: "https://api.openai.com/v1/audio/transcriptions",
      api_key: "test-key",
    });
    expect(p2.endpoint_url).toBe("https://api.openai.com/v1/audio/transcriptions");
  });
});

// =====================================================================
// 3. Fail-closed sin credenciales (honestidad del proveedor)
//    Sin credenciales y con endpoint remoto, el proveedor NUNCA simula
//    éxito: lanza ASRNotConfiguredError y la resolución por entorno
//    cae a null.
// =====================================================================

describe("3. Fail-closed sin credenciales", () => {
  const ENV_KEYS = [
    "ASR_PROVIDER",
    "ASR_API_KEY",
    "ASR_BASE_URL",
    "ASR_MODEL",
    "OPENAI_API_KEY",
    "OPENAI_BASE_URL",
  ];
  let saved_env: Record<string, string | undefined> = {};

  beforeEach(() => {
    saved_env = {};
    for (const key of ENV_KEYS) {
      saved_env[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (saved_env[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = saved_env[key];
      }
    }
  });

  it("RestASRProvider sin API key y endpoint remoto lanza ASRNotConfiguredError", async () => {
    const provider = new RestASRProvider({ base_url: "https://api.openai.com/v1" });
    await expect(provider.transcribe(OGG_HEADER, "audio.ogg", "audio/ogg")).rejects.toThrow(
      ASRNotConfiguredError,
    );
    await expect(provider.transcribe(OGG_HEADER)).rejects.toThrow(
      "ASR API key is missing and target endpoint is not local.",
    );
  });

  it("RestASRProvider exime de API key sólo en endpoints locales", async () => {
    const local = new RestASRProvider({ base_url: "http://127.0.0.1:9999/v1" });
    // health() no hace red: el endpoint local está habilitado sin credencial.
    const health = await local.health();
    expect(health.implementation_status).toBe("EXTERNAL_DEPENDENCY");
  });

  it("health() es honesto: NOT_CONFIGURED sin credenciales, MOCK para el mock", async () => {
    const unconfigured = new RestASRProvider({ base_url: "https://api.openai.com/v1" });
    const unconfigured_health = await unconfigured.health();
    expect(unconfigured_health.healthy).toBe(false);
    expect(unconfigured_health.implementation_status).toBe("NOT_CONFIGURED");

    const configured = new RestASRProvider({ base_url: "https://api.openai.com/v1", api_key: "test-key" });
    const configured_health = await configured.health();
    expect(configured_health.implementation_status).toBe("EXTERNAL_DEPENDENCY");

    const mock_health = await new MockASRProvider().health();
    expect(mock_health.healthy).toBe(true);
    expect(mock_health.implementation_status).toBe("MOCK");
  });

  it("get_default_asr_provider resuelve por entorno y cae a null (fail-closed)", () => {
    expect(get_default_asr_provider()).toBeNull();

    process.env.ASR_PROVIDER = "mock";
    expect(get_default_asr_provider()?.name).toBe("mock");

    process.env.ASR_PROVIDER = "none";
    expect(get_default_asr_provider()).toBeNull();

    delete process.env.ASR_PROVIDER;
    process.env.ASR_API_KEY = "test-key";
    const provider = get_default_asr_provider();
    expect(provider).toBeInstanceOf(RestASRProvider);
    expect(provider?.name).toBe("rest");
  });
});
