import { z } from "zod";

/**
 * Validación central del entorno.
 *
 * Lazy + memoizada: se evalúa en el primer uso en runtime, nunca al importar.
 * Durante `next build` no hay secretos (la imagen se construye sin ellos), así
 * que en esa fase se aceptan placeholders — los valores reales llegan al boot.
 */

export const envSchema = z.object({
  APP_BASE_URL: z.string().url(),
  DATABASE_URL: z.string().min(1),
  BETTER_AUTH_SECRET: z.string().min(16),
  ENCRYPTION_KEY: z
    .string()
    .refine((v) => Buffer.from(v, "base64").length === 32, {
      message:
        "ENCRYPTION_KEY debe ser 32 bytes en base64 (genera con: openssl rand -base64 32)",
    }),
  META_WEBHOOK_VERIFY_TOKEN: z.string().min(8),
  META_APP_SECRET: z.string().optional(),
  META_GRAPH_API_VERSION: z.string().default("v25.0"),
  META_GRAPH_BASE_URL: z.string().url().default("https://graph.facebook.com"),
  OPENROUTER_API_TOKEN: z.string().optional(),
  OPENROUTER_BASE_URL: z.string().url().default("https://openrouter.ai/api"),
  OPENROUTER_MODEL: z.string().optional(),
  OPENROUTER_JUDGE_MODEL: z.string().optional(),
  // 014/017: canales encendidos, separados por coma. WhatsApp siempre esta on.
  // Ej.: CHANNELS=whatsapp,instagram,messenger. Sin ella, la instancia es solo
  // WhatsApp y las superficies de los demas canales responden 404.
  CHANNELS: z.string().optional(),
  // 015: motor de agenda. Apagado por defecto — sin el, toda la superficie de
  // agenda responde 404 y la UI no la menciona. Ej.: AGENDA=on
  AGENDA: z.string().optional(),
  // 200: dias del "regreso" tras la ultima cita realizada (src/lib/vertical.ts).
  // Vacio = los del giro. Se lee de process.env directo (regresoDias), igual
  // que AGENDA: aqui vive su documentacion. Ej.: REGRESO_DIAS=0 para probar.
  REGRESO_DIAS: z.string().optional(),
  // Kora: quién escoge al barbero (src/lib/vertical.ts). Vacío = el cliente;
  // «automatica» = el sistema, sin decir «con …» (negocio de una persona).
  AGENDA_SELECCION: z.string().optional(),
  // Kora: que pagina puede leer los servicios y las horas libres sin llave
  // (GET /api/publico/agenda). Vacio = apagada (404). Varias, con coma.
  // Ej.: PAGINA_RESERVAS_ORIGEN=https://reservas.minegocio.com
  PAGINA_RESERVAS_ORIGEN: z.string().optional(),
  // Kora: la pagina GUARDA la cita con un enlace personal que Kora manda por
  // WhatsApp (src/server/agenda/enlaces.ts). Vacio = apagado: la pagina solo
  // consulta y todo sigue por el chat. Ej.: PAGINA_GUARDA_CITA=on
  PAGINA_GUARDA_CITA: z.string().optional(),
  // Kora: a quien avisar por WhatsApp de las citas que entran por la pagina
  // (numero con codigo de pais). Vacio = a nadie.
  PAGINA_AVISO_WA: z.string().optional(),
  // Kora: aceptar al cliente «ahorita» si el barbero esta libre, mover las
  // horas de hoy segun se desocupa, y que el dueño apunte a quien entra sin
  // cita (src/server/agenda/ahorita.ts, llegadas.ts). Vacio = solo horas en
  // punto. Ej.: AGENDA_AHORITA=on
  AGENDA_AHORITA: z.string().optional(),
  // 016: atribucion de anuncios y reporte a la Conversions API de Meta.
  // Apagada por defecto: sin ella no se captura de que anuncio vino una
  // conversacion, no se le reporta nada a Meta y la superficie da 404.
  // Ej.: ATRIBUCION=on
  ATRIBUCION: z.string().optional(),
  // 015: bases de los conectores. Solo se sobreescriben para apuntar a los
  // mocks en el self-test; en producción se usan las reales.
  ZOOM_BASE_URL: z.string().url().default("https://api.zoom.us/v2"),
  ZOOM_OAUTH_BASE_URL: z.string().url().default("https://zoom.us"),
  GOOGLE_CAL_BASE_URL: z
    .string()
    .url()
    .default("https://www.googleapis.com/calendar/v3"),
  GOOGLE_OAUTH_BASE_URL: z.string().url().default("https://oauth2.googleapis.com"),
  ALLOW_SIGNUP: z.string().optional(),
  AGENT_COALESCE_MS: z.coerce.number().int().min(0).default(6000),
  WA_MOCK_ENABLED: z.string().optional(),
  // API key de un cerebro externo que conduzca la conversación por /api/bot/*.
  // Sin ella, toda esa superficie responde 401.
  BOT_API_KEY: z.string().optional(),
  // «Quién responde a tus clientes»: el /health del cerebro externo (Nea),
  // consultado desde el servidor. Ej.: http://nea:8000/health (alias de la
  // red de Coolify). Sin ella, la tarjeta del Agente no pregunta a nadie.
  // No se valida aquí a propósito: es opcional y solo de diagnóstico, y con
  // `.url()` un valor mal escrito tumbaba el CRM entero (el entorno no
  // validaba y todo respondía 503). La tarjeta la marca como problema de
  // configuración y lo demás sigue funcionando (server/bot/status.ts).
  BRAIN_HEALTH_URL: z.string().optional(),
  // 021: a dónde le despacha el CRM cada turno al cerebro externo. Ej.:
  // http://nea:8000/vocero/dispatch. Con ella y `BOT_API_KEY`, el agente
  // incluido deja de contestar: contesta el cerebro. Tampoco se valida aquí,
  // por lo mismo que la de arriba: mal escrita, el despacho queda inactivo y
  // la tarjeta lo dice (server/brains/config.ts).
  BRAIN_DISPATCH_URL: z.string().optional(),
  // Vertical — el webhook PÚBLICO del cerebro externo que va al frente: Nea
  // recibe de Meta y releva cada mensaje a este CRM. Con las dos variables,
  // guardar la conexión de WhatsApp registra en el número ESA dirección y no
  // la del CRM (que dejaría al agente sin recibir). Sin validar con `.url()`
  // por lo mismo que BRAIN_HEALTH_URL: un valor mal escrito no tumba el CRM.
  BRAIN_WEBHOOK_URL: z.string().optional(),
  BRAIN_WEBHOOK_VERIFY_TOKEN: z.string().optional(),
  // 008: volumen local de adjuntos (constitución II: sin S3/R2).
  MEDIA_DIR: z.string().default("./.dev-media"),
  NODE_ENV: z.string().default("development"),
});

export type Env = z.infer<typeof envSchema>;

const BUILD_PLACEHOLDERS: Record<string, string> = {
  APP_BASE_URL: "http://localhost:3000",
  DATABASE_URL: "postgresql://build:build@localhost:5432/build",
  BETTER_AUTH_SECRET: "placeholder-build-secret",
  ENCRYPTION_KEY: Buffer.alloc(32).toString("base64"),
  META_WEBHOOK_VERIFY_TOKEN: "placeholder-verify-token",
};

let cached: Env | null = null;

/**
 * Valida un entorno contra el esquema SIN lanzar ni cachear. Es lo que usa
 * `getEnv()` y también `pnpm doctor` (scripts/doctor.ts): un solo esquema y
 * una sola regla para los strings vacíos, que cuentan como ausentes porque
 * los compose/paneles suelen inyectar VAR="" para opcionales y eso debe
 * activar los defaults.
 */
export function safeParseEnv(source: Record<string, string | undefined>) {
  return envSchema.safeParse(stripEmpty(source));
}

export function getEnv(): Env {
  if (cached) return cached;
  const isBuild = process.env.NEXT_PHASE === "phase-production-build";
  const source = isBuild
    ? { ...BUILD_PLACEHOLDERS, ...stripEmpty(process.env) }
    : process.env;
  const parsed = safeParseEnv(source);
  if (!parsed.success) {
    const missing = parsed.error.issues
      .map((i) => `${i.path.join(".")}: ${i.message}`)
      .join("\n  ");
    throw new Error(
      `Variables de entorno inválidas o faltantes:\n  ${missing}\n` +
        "Revisa .env.example para la guía de cada variable."
    );
  }
  cached = parsed.data;
  return cached;
}

function stripEmpty(env: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (v !== undefined && v !== "") out[k] = v;
  }
  return out;
}

/** true si el entorno de pruebas interno (mocks) está habilitado y NO es producción. */
export function isMockEnabled(): boolean {
  return (
    process.env.WA_MOCK_ENABLED === "true" &&
    process.env.NODE_ENV !== "production"
  );
}

/**
 * true si el ENTORNO trae proveedor de IA (`OPENROUTER_API_TOKEN` presente y
 * no vacío). Es solo el respaldo: lo que decide si una organización tiene IA
 * es `isAiConfiguredFor()` en `lib/ai/provider.ts`, que mira primero lo
 * guardado en Ajustes → IA.
 */
export function isAiConfiguredByEnv(): boolean {
  const token = process.env.OPENROUTER_API_TOKEN;
  return typeof token === "string" && token.trim().length > 0;
}
