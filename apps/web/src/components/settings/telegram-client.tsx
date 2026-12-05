"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Copy, Info } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

/**
 * 081 — Conexión del canal de Telegram.
 *
 * Una sola pieza: el token del bot, que BotFather entrega una vez. El CRM lo
 * prueba contra la Bot API (`getMe`), lo guarda cifrado y da de alta el
 * webhook él mismo (`setWebhook` con su secreto): no hay nada que pegar a
 * mano en un panel de terceros. Misma regla que los demás canales: la
 * pantalla solo existe si el canal está encendido con `CHANNELS` (ADR-001).
 */

type Connection = {
  botId: string;
  username: string | null;
  status: "connected" | "reconnect_required";
  tokenLast4: string;
  webhookUrl: string;
};

export function TelegramClient() {
  const [connection, setConnection] = useState<Connection | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [token, setToken] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [confirmando, setConfirmando] = useState(false);
  const refetch = useCallback(async () => {
    const c = await fetch("/api/settings/telegram")
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
    if (c) setConnection(c.connection);
    setLoaded(true);
  }, []);

  useEffect(() => {
    void refetch();
  }, [refetch]);

  async function save() {
    setSaving(true);
    setError(null);
    setSaved(null);
    const res = await fetch("/api/settings/telegram", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: token.trim() }),
    }).catch(() => null);
    setSaving(false);
    if (!res?.ok) {
      const data = (await res?.json().catch(() => null)) as {
        error?: { message?: string };
      } | null;
      setError(data?.error?.message ?? "No se pudo conectar el bot");
      return;
    }
    const data = (await res.json()) as { username?: string | null };
    setToken("");
    setSaved(data.username ? `Bot conectado: @${data.username}` : "Bot conectado");
    void refetch();
  }

  async function desconectar() {
    setSaving(true);
    setError(null);
    const res = await fetch("/api/settings/telegram", { method: "DELETE" }).catch(() => null);
    setSaving(false);
    setConfirmando(false);
    if (!res?.ok) {
      setError("No se pudo desconectar el bot");
      return;
    }
    setSaved("Bot desconectado");
    void refetch();
  }

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // sin portapapeles (contexto no seguro): el texto sigue visible
    }
  }

  if (!loaded) return <p className="text-sm text-muted-foreground">Cargando…</p>;

  const tokenValido = /^\d{4,}:[A-Za-z0-9_-]{20,}$/.test(token.trim());

  return (
    <div className="max-w-3xl space-y-6">
      {connection?.status === "reconnect_required" && (
        <div className="flex items-start gap-2 rounded-lg border border-danger-soft bg-danger-tint p-4 text-sm">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
          <div>
            <p className="font-medium text-danger-text">
              El token del bot dejó de servir (rotado o revocado).
            </p>
            <p className="text-danger-text opacity-80">
              Los envíos por Telegram están pausados. Pega uno nuevo abajo para
              reconectar — rotar el token no hace falta apagar nada.
            </p>
          </div>
        </div>
      )}

      {connection?.status === "connected" && (
        <div className="flex items-center gap-3 rounded-lg border border-success-soft bg-success-tint p-4">
          <CheckCircle2 className="h-5 w-5 text-success" />
          <div className="flex-1 text-sm">
            <p className="font-medium text-success-text">
              Conectado{connection.username ? `: @${connection.username}` : ""}
            </p>
            <p className="text-success-text opacity-80">
              Bot {connection.botId} · token que termina en ····{connection.tokenLast4}
            </p>
          </div>
          <Badge variant="success">Telegram activo</Badge>
        </div>
      )}

      <Card>
        <CardHeader>
          <CardTitle>
            {connection ? "Reconectar el bot" : "Conectar Telegram"}
          </CardTitle>
          <CardDescription>
            Los mensajes que la gente le escribe a tu bot entran a la misma
            bandeja que WhatsApp, con su distintivo de canal. Crea el bot con{" "}
            <span className="font-semibold">@BotFather</span> y pega aquí el
            token que te entrega.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <ul className="list-disc space-y-1 pl-5 text-xs text-text-2">
            <li>
              El webhook lo da de alta el CRM al guardar: no hay nada que
              configurar a mano en Telegram.
            </li>
            <li>
              Recibe solo chats privados. Un bot no puede escribirle primero a
              quien no le escribió: toda conversación empieza con un mensaje
              del cliente.
            </li>
            <li>
              Si rotas el token en BotFather, pega el nuevo aquí: la URL del
              webhook se renueva y los mensajes no se interrumpen.
            </li>
          </ul>

          <div className="space-y-1.5">
            <Label htmlFor="tg-token">Token del bot</Label>
            <Input
              id="tg-token"
              type="password"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder="123456789:AA…"
              autoComplete="off"
            />
          </div>

          {error && <p className="text-sm text-destructive">{error}</p>}
          {saved && <p className="text-sm text-success-text">{saved} ✓</p>}

          <div className="flex flex-wrap items-center gap-2">
            <Button disabled={saving || !tokenValido} onClick={() => void save()}>
              {saving ? "Probando…" : "Probar y guardar"}
            </Button>
            {connection && (
              <Button
                variant="outline"
                disabled={saving}
                onClick={() => setConfirmando(true)}
              >
                Desconectar
              </Button>
            )}
          </div>

          {confirmando && (
            <div className="rounded-lg border border-danger-soft bg-danger-tint p-3 text-sm">
              <p className="font-medium text-danger-text">
                ¿Desconectar el bot? Telegram deja de entregar mensajes de
                inmediato y se borra el token guardado.
              </p>
              <div className="mt-2 flex gap-2">
                <Button variant="destructive" size="sm" onClick={() => void desconectar()}>
                  Sí, desconectar
                </Button>
                <Button variant="outline" size="sm" onClick={() => setConfirmando(false)}>
                  Cancelar
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {connection?.webhookUrl && (
        <Card>
          <CardHeader>
            <CardTitle>Webhook de Telegram</CardTitle>
            <CardDescription>
              El CRM lo registró en la Bot API con su secreto
              (`X-Telegram-Bot-Api-Secret-Token`). Queda a la vista por si hay
              que revisarlo con soporte; no hay que pegarlo en ningún panel.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="space-y-1.5">
              <Label>URL de callback</Label>
              <div className="flex gap-2">
                <Input readOnly value={connection.webhookUrl} className="font-mono text-xs" />
                <Button
                  variant="outline"
                  size="icon"
                  aria-label="Copiar la URL"
                  onClick={() => void copy(connection.webhookUrl)}
                >
                  {copied ? <CheckCircle2 className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                </Button>
              </div>
            </div>
            <p className="flex items-start gap-2 text-xs text-text-2">
              <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              Cada entrega se verifica dos veces: por el segmento secreto de la
              URL y por el header que devuelve Telegram. Un canal apagado
              (`CHANNELS` sin `telegram`) no tiene webhook: responde 404.
            </p>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
