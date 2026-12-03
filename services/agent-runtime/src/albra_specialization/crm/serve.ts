/**
 * Ejecutable fino del puente de dispatch (equivalente a render_app.py del
 * lado del puente). Toda la lógica vive en serve_main.ts.
 */

import { start_crm_bridge_serve } from "./serve_main.ts";

start_crm_bridge_serve().catch((error) => {
  console.error("[albra-crm-bridge] fallo fatal:", error);
  process.exit(1);
});
