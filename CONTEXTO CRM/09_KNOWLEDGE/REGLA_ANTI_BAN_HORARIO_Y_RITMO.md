# Regla anti-ban: ventana horaria y ritmo de envío de 2B

**Estado:** VIGENTE · **Última verificación:** 2026-12-05 (corrida real en el PC)

## 1. Qué es

**2B no despacha campañas fuera de una ventana horaria.** Si el worker llega a
un ítem y la hora local está fuera de la ventana:

- la campaña pasa a **`PAUSED_OFF_HOURS`**,
- el ítem se queda en **`PENDING`** (no se marca error, no se salta, no se envía),
- el chequeo JIT contra el CRM (consentimiento, bajas, candados) **no se ejecuta**.

Cuando la ventana vuelve a abrir, la campaña retoma sola
(`PAUSED_OFF_HOURS → RUNNING`). No es un fallo: es una pausa.

## 2. Dónde vive

| Archivo (repo WHATSPOWER-ULTRA) | Qué hace |
|---|---|
| `src/queue/throttler.ts` | define la ventana y el ritmo; `isWithinBusinessHours()` compara la hora local |
| `src/queue/broadcast-worker.ts` | aplica la regla: transición a `PAUSED_OFF_HOURS` con «Fuera de horario comercial permitido» |
| `src/queue/campaign-lifecycle.ts` | máquina de estados; `PAUSED_OFF_HOURS → RUNNING` es la única salida |

## 3. Valores por defecto

```ts
businessHoursStart: envNum('BUSINESS_HOURS_START', 8),
businessHoursEnd:   envNum('BUSINESS_HOURS_END', 18),   // EXCLUSIVA
timezone:           process.env.BUSINESS_HOURS_TZ || 'America/Bogota',
```

| Variable | Default | Significado |
|---|---|---|
| `BUSINESS_HOURS_START` | `8` | hora local desde la que se despacha |
| `BUSINESS_HOURS_END` | `18` | hora local hasta la que se despacha (**no incluida**) |
| `BUSINESS_HOURS_TZ` | `America/Bogota` | zona horaria de la ventana |

Ritmo (mismo throttler, también configurable):

| Variable | Default | Significado |
|---|---|---|
| `THROTTLE_MIN_INTERVAL_MS` | `15000` | espera mínima entre envíos de la misma organización |
| `THROTTLE_MAX_INTERVAL_MS` | `35000` | espera máxima entre envíos |
| `THROTTLE_BATCH_SIZE` | `25` | envíos por lote |
| `THROTTLE_COOLDOWN_MS` | `300000` | enfriamiento por lote (5 min) |

Están documentadas en `.env.example` de WHATSPOWER-ULTRA (PR #10 de ese repo).

## 4. Por qué existe

- **Evitar baneos de WhatsApp:** mandar campañas de madrugada es la conducta que
  más reportes y bloqueos genera.
- **Paridad con la competencia:** viene del commit inicial del 2B
  (`a85bcce`, «…Anti-Ban Throttler…»), hecho para igualar WhatsOn/WATI.
- El `2026-11-15` (`eba8a6e`, «opciones del throttler ajustables por entorno»)
  se hicieron configurables para poder tener ventanas distintas por despliegue.

**Decisión del propietario (2026-12-05):** la regla se mantiene tal cual en
producción, porque su fin es proteger el número. No se abre en producción.

## 5. Consecuencia práctica (y el error que provocó)

Fuera de la ventana **no se puede verificar el cableado CRM ↔ 2B**: el
consentimiento nunca se consulta porque el ítem no se procesa.

Medido el **2026-12-05 a las 02:00** en el PC:

```
cableado-1796453898242  → PAUSED_OFF_HOURS · ítem PENDING
cableado-1796453672725  → PAUSED_OFF_HOURS · ítem PENDING
ecosistema-smoke-…      → PAUSED_OFF_HOURS · ítem PENDING
smoke-1796415315910     → SKIPPED_NO_CONSENT   ← corrida de las 15:00
```

Síntomas que **parecían** defectos y no lo eran:

- `[ERROR] La campaña de prueba en 2B NO quedó resuelta por el CRM: PENDING`
  (arranque) → ahora es `[AVISO] … NO CONCLUYENTE` + la ventana configurada.
- `la campaña no cicló con los pasos /step en 12 intentos` (smoke) → ahora dice
  `PAUSED_OFF_HOURS` con el motivo.
- «el worker no tickea» → el worker tickea; no tenía nada que procesar.

## 6. Cómo verificarlo bien

1. Ejecutar el arranque y el smoke **dentro de la ventana** (por defecto
   08:00–18:00 de Bogotá, de lunes a domingo: la regla no distingue días).
2. Señales esperadas dentro de la ventana: arranque con `[OK]` en la comprobación
   de campaña; smoke con `SENT=0 · SKIPPED=1 · SKIPPED_NO_CONSENT`.
3. Fuera de la ventana: el arranque da `[AVISO] NO CONCLUYENTE` y el smoke falla
   con el motivo del horario. **No es un fallo del producto ni del cableado.**

## 7. Cómo cambiarla (si algún día hace falta)

- Para correr una verificación de madrugada **solo en el entorno de prueba**:
  `BUSINESS_HOURS_START=0` y `BUSINESS_HOURS_END=24` en ese entorno. Ojo con el
  borde: a las 00:xx `toLocaleTimeString` puede devolver `24` y `24 < 24` es
  falso, así que `0/24` falla justo a medianoche.
- Para un horario más amplio en producción: subir `BUSINESS_HOURS_END`, sabiendo
  que el riesgo de baneo y de quejas crece con la noche.
- La regla **no** distingue fines de semana ni festivos: es hora y ya.
