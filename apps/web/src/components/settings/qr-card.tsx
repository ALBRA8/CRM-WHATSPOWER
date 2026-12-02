"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, QrCode } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

/**
 * 080 — «Conectar por QR»: la segunda modalidad de configuración de WhatsApp.
 *
 * Es una opción de configuración, no un modo de prueba: deja el número
 * conectado de verdad (entra y sale mensajes en la bandeja, la IA contesta).
 * El transporte es el protocolo de WhatsApp Web vía el puente QR
 * (`services/qr-bridge`), confinado y opcional: si la instancia no lo tiene
 * encendido (GET 404) la tarjeta no se dibuja, igual que Embedded Signup.
 *
 * Estados que la tarjeta pinta:
 * - desconectado → botón «Conectar por QR» (genera el QR).
 * - waiting_qr  → la imagen del QR, que el puente renueva sola.
 * - connecting  → vinculado, esperando que la sesión quede lista.
 * - connected   → el número, con su badge y el botón de desconectar.
 * - la fila local en `reconnect_required` → aviso y botón de reconectar.
 */

const API = "/api/settings/whatsapp/qr";

type Puente = {
  state: "disconnected" | "waiting_qr" | "connecting" | "connected";
  phone: string | null;
  pushName: string | null;
  qr: string | null;
  lastError: string | null;
};

type Estado = {
  connection: { phone: string; pushName: string | null; status: string } | null;
  puente: Puente;
};

export function QrCard({ onCambio }: { onCambio?: () => void }) {
  const [estado, setEstado] = useState<Estado | null>(null);
  const [inicializado, setInicializado] = useState(false);
  const [oculta, setOculta] = useState(false);
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cambio = useRef(onCambio);
  cambio.current = onCambio;
  const seqRef = useRef(0);
  const enVueloRef = useRef(false);
  const montadoRef = useRef(true);

  useEffect(() => {
    montadoRef.current = true;
    return () => {
      montadoRef.current = false;
    };
  }, []);

  const recargar = useCallback(async (forzar = false) => {
    if (enVueloRef.current && !forzar) return;
    enVueloRef.current = true;
    const seq = ++seqRef.current;
    const res = await fetch(API, { cache: "no-store" }).catch(() => null);
    enVueloRef.current = false;
    if (!montadoRef.current || seq !== seqRef.current) return;

    setInicializado(true);
    if (!res) {
      setError("Sin conexión con el servidor.");
      return;
    }
    if (res.status === 404) {
      setOculta(true);
      return;
    }
    if (!res.ok) {
      const data = (await res.json().catch(() => null)) as {
        error?: { message?: string };
      } | null;
      setError(data?.error?.message ?? `Error del puente QR (${res.status}).`);
      return;
    }
    setOculta(false);
    setError(null);
    setEstado((await res.json()) as Estado);
  }, []);

  useEffect(() => {
    void recargar(true);
  }, [recargar]);

  // Mientras el QR vive (o la sesión se está armando), se pregunta al puente
  // cada 3 s: el QR se renueva solo y el escaneo pasa a connected sin que
  // nadie recargue.
  const vivo =
    estado?.puente.state === "waiting_qr" || estado?.puente.state === "connecting";
  useEffect(() => {
    if (!vivo) return;
    const t = setInterval(() => void recargar(false), 3000);
    return () => clearInterval(t);
  }, [vivo, recargar]);

  async function accion(metodo: "POST" | "DELETE") {
    if (cargando) return;
    setCargando(true);
    setError(null);
    const seq = ++seqRef.current;
    const res = await fetch(API, { method: metodo, cache: "no-store" }).catch(() => null);
    if (!montadoRef.current) return;
    setCargando(false);
    if (!res) return setError("Sin conexión con el servidor.");
    if (!res.ok) {
      const data = (await res.json().catch(() => null)) as {
        error?: { message?: string };
      } | null;
      const msg =
        res.status === 404
          ? "El puente QR no está configurado en esta instancia (WA_QR_BRIDGE_URL / WA_QR_BRIDGE_SECRET)."
          : (data?.error?.message ?? "No se pudo completar la operación.");
      return setError(msg);
    }
    if (seq !== seqRef.current) return;
    await recargar(true);
    cambio.current?.();
  }

  if (!inicializado || oculta) return null;

  const p = estado?.puente;
  const fila = estado?.connection ?? null;
  const conectado = p?.state === "connected" && !!p.phone;
  const vencida = fila?.status === "reconnect_required" && !conectado;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <QrCode className="h-4 w-4" />
          Conectar por QR
        </CardTitle>
        <CardDescription>
          Vincula el número escaneando un código con tu teléfono, como en
          WhatsApp Web. No necesita la app de Meta ni credenciales de la
          Cloud API. La conexión oficial de Meta tiene prioridad si también
          está conectada.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {conectado && (
          <div className="flex flex-wrap items-center gap-3 rounded-lg border border-success-soft bg-success-tint p-4">
            <CheckCircle2 className="h-5 w-5 text-success" />
            <div className="min-w-[12rem] flex-1 text-sm">
              <p className="font-medium text-success-text">
                Número conectado por QR: {p?.phone}
              </p>
              {p?.pushName && (
                <p className="text-success-text opacity-80">{p.pushName}</p>
              )}
            </div>
            <Badge variant="success">Conectado</Badge>
            <Button
              variant="outline"
              size="sm"
              disabled={cargando}
              onClick={() => void accion("DELETE")}
            >
              {cargando ? "Desconectando…" : "Desconectar"}
            </Button>
          </div>
        )}

        {vencida && (
          <div className="flex flex-wrap items-start gap-2 rounded-lg border border-warning-soft bg-warning-tint p-4 text-sm">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning-text" />
            <div className="min-w-[12rem] flex-1">
              <p className="font-medium text-warning-text">
                La sesión por QR de {fila?.phone} se desconectó.
              </p>
              <p className="text-warning-text opacity-80">
                Conecta de nuevo para seguir recibiendo y enviando mensajes.
              </p>
            </div>
            <Button
              variant="outline"
              size="sm"
              disabled={cargando}
              onClick={() => void accion("POST")}
            >
              {cargando ? "Generando…" : "Conectar de nuevo"}
            </Button>
          </div>
        )}

        {!conectado && !vencida && (
          <div className="space-y-3">
            <Button
              variant="outline"
              size="sm"
              disabled={cargando}
              onClick={() => void accion("POST")}
            >
              {cargando ? "Generando…" : "Conectar por QR"}
            </Button>

            {p?.state === "waiting_qr" && (
              <div className="space-y-3 rounded-lg border p-4">
                <p className="text-sm font-medium">
                  Escanea el código con tu teléfono:
                </p>
                <ol className="list-inside list-decimal space-y-1 text-sm text-muted-foreground">
                  <li>Abre WhatsApp en tu teléfono.</li>
                  <li>
                    Toca <span className="font-medium">Dispositivos vinculados</span>{" "}
                    → <span className="font-medium">Vincular un dispositivo</span>.
                  </li>
                  <li>Apunta la cámara al código.</li>
                </ol>
                {p.qr ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={p.qr}
                    alt="Código QR para conectar WhatsApp"
                    className="mx-auto h-64 w-64 rounded-lg border bg-white p-2"
                  />
                ) : (
                  <p className="text-sm text-muted-foreground">Generando el código…</p>
                )}
                <p className="text-xs text-muted-foreground">
                  El código se renueva solo: si caduca, aparece uno nuevo.
                </p>
              </div>
            )}

            {p?.state === "connecting" && (
              <p className="text-sm text-muted-foreground">
                QR vinculado: preparando la sesión…
              </p>
            )}

            {p?.lastError && (
              <p className="rounded-md border border-danger-soft bg-danger-tint p-3 text-xs text-danger-text">
                {p.lastError}
              </p>
            )}
          </div>
        )}

        {error && (
          <p className="rounded-md border border-danger-soft bg-danger-tint p-3 text-xs text-danger-text">
            {error}
          </p>
        )}

        <p className="text-xs text-muted-foreground">
          Este transporte no es oficial de Meta: no admite plantillas ni
          ubicaciones, y WhatsApp puede dejar de servirlo. Para cuentas de
          clientes en producción, usa la conexión con Meta.
        </p>
      </CardContent>
    </Card>
  );
}
