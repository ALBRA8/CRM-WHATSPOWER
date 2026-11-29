/**
 * Pendiente 10 — versiones EXACTAS de las dependencias GPL confinadas.
 *
 * El pin vive aquí (y no copiado en install.mjs ni en doctor.mjs) para que
 * «fijar» sea una sola decisión: cambiar la versión aquí y correr
 * `node services/qr-bridge/install.mjs` descarga EXACTAMENTE esa; el doctor
 * compara lo instalado en vendor/ contra este pin y avisa si difiere.
 *
 * Cómo actualizar (documentado en README.md §Actualizar Baileys):
 *  1. Lee el changelog del upstream y THIRD_PARTY_NOTICES.md (la licencia y el
 *     confinamiento no cambian por una versión nueva).
 *  2. Cambia BAILEYS_VERSION aquí a una versión EXACTA (sin ^ ni ~).
 *  3. node services/qr-bridge/install.mjs  (borra y reinstala vendor/)
 *  4. node services/qr-bridge/doctor.mjs   (verifica pin, instalación y puente)
 *  5. Prueba el escaneo de QR real antes de desplegar: una versión nueva de
 *     Baileys puede romper el protocolo aunque compile.
 */
export const BAILEYS_VERSION = "7.0.0-rc14";
export const QRCODE_VERSION = "1.5.4";

export const VERSIONES = {
  baileys: `@whiskeysockets/baileys@${BAILEYS_VERSION}`,
  qrcode: `qrcode@${QRCODE_VERSION}`,
};
