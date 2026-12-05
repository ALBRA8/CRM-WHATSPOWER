import { notFound } from "next/navigation";
import { TelegramClient } from "@/components/settings/telegram-client";
import { isChannelEnabled } from "@/server/channels/enabled";

export const dynamic = "force-dynamic";

export default function TelegramSettingsPage() {
  // Sin el canal encendido esta pantalla no existe en esta instancia (ADR-001).
  if (!isChannelEnabled("telegram")) notFound();
  return <TelegramClient />;
}
