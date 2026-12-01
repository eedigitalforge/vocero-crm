import { getDb, schema } from "@/lib/db";
import { scoped } from "@/lib/db/tenant";
import { estadoIaDe, mensajeDeEstado } from "@/lib/ai/provider";
import { agendaEnabled } from "@/server/agenda/flag";
import { isBotKeyConfigured } from "@/server/bot/auth";
import {
  EXTERNAL_SEEN_WINDOW_MS,
  botLastSeenAt,
  getBrainHealth,
} from "@/server/bot/status";
import { verifyCalendar } from "./calendar-verifiers";

/**
 * Qué le falta a esta instancia para que el agente conteste (issue #86).
 *
 * Puerto de `onboarding/status.ts` de Vocero Cloud recortado a lo que la raíz
 * tiene: el perfil del agente, la credencial de IA (la fila de Ajustes → IA
 * o, de respaldo, `OPENROUTER_*` del entorno), el número de WhatsApp y, solo
 * con `AGENDA=on`, la agenda. Nada de modelo de plataforma, dueño invitado,
 * cerebro compartido, cobertura ni evidencia de prueba: aquí una instancia es
 * un negocio y quien la instala es quien la configura.
 *
 * Cada paso sale de la MISMA fuente que ya decide si esa pieza funciona
 * (`estadoIaDe`, el `status` de la conexión, el catálogo de conectores): la
 * guía no inventa su propia noción de «listo».
 */
export type ReadinessStatus =
  | "ready"
  | "pending"
  | "unsupported"
  | "not_applicable";

export type ReadinessKey = "profile" | "ai" | "whatsapp" | "calendar";

export type ReadinessStep = {
  key: ReadinessKey;
  label: string;
  status: ReadinessStatus;
  /** Qué hacer para dejarlo listo; en `ready`, qué quedó. */
  nextAction: string;
  href: string | null;
  /**
   * Lo que está MAL, cuando no es simplemente que falte el paso: la llave
   * rechazada, el token de WhatsApp vencido, un conector sin credencial. La
   * guía lo pinta en ámbar debajo del paso.
   */
  problem: string | null;
};

export type OnboardingStatus = {
  steps: ReadinessStep[];
  /** El agente ya está encendido (o, con cerebro externo, ya contesta). */
  enabled: boolean;
  /**
   * Vertical — con `BOT_API_KEY` quien contesta es un cerebro externo (Nea)
   * por `/api/bot/*`, no el agente incluido. La guía cambia en dos cosas: el
   * paso de IA comprueba que ese cerebro responda (su llave de IA vive en SUS
   * variables, no en Ajustes → IA) y no hay nada que «Encender» aquí. Pedir
   * las dos cosas llevaría a tener dos cerebros contestando a la vez.
   */
  externalBrain?: boolean;
};

type Db = ReturnType<typeof getDb>;

export async function onboardingStatus(
  organizationId: string,
  db: Db = getDb()
): Promise<OnboardingStatus> {
  const [profile] = await db
    .select({
      name: schema.agentProfile.name,
      instructions: schema.agentProfile.instructions,
      enabled: schema.agentProfile.enabled,
    })
    .from(schema.agentProfile)
    .where(scoped(schema.agentProfile.organizationId, organizationId))
    .limit(1);
  const [kb] = await db
    .select({ id: schema.kbEntry.id })
    .from(schema.kbEntry)
    .where(scoped(schema.kbEntry.organizationId, organizationId))
    .limit(1);
  const [channel] = await db
    .select({ status: schema.metaCredentials.status })
    .from(schema.metaCredentials)
    .where(scoped(schema.metaCredentials.organizationId, organizationId))
    .limit(1);
  const externalBrain = isBotKeyConfigured();
  const cerebro = externalBrain ? await pasoCerebroExterno() : null;
  const ia = await estadoIaDe(organizationId);

  const steps: ReadinessStep[] = [
    pasoPerfil(profile, Boolean(kb)),
    cerebro?.step ?? {
      key: "ai",
      label: "Proveedor de IA",
      status: ia.activa ? "ready" : "pending",
      nextAction: ia.activa
        ? ia.origen === "org"
          ? "Llave guardada en Ajustes → IA"
          : "Respaldo del entorno (OPENROUTER_*)"
        : "Pega la llave de tu proveedor y elige el modelo en Ajustes → IA",
      href: "/settings/ai",
      // «Sin configurar» es lo obvio del paso; lo que sí hay que decir es por
      // qué una llave que el dueño YA pegó no sirve.
      problem:
        !ia.activa && ia.motivo !== "sin_configurar"
          ? mensajeDeEstado(ia)
          : null,
    },
    {
      key: "whatsapp",
      label: "WhatsApp",
      status: channel?.status === "connected" ? "ready" : "pending",
      nextAction:
        channel?.status === "connected"
          ? "Número conectado"
          : channel
            ? "Vuelve a conectar el número con un token vigente"
            : "Vincular tu número",
      href: "/settings/whatsapp",
      problem:
        channel?.status === "reconnect_required"
          ? "Meta dejó de aceptar el token de WhatsApp: vuelve a conectar el número."
          : null,
    },
  ];

  if (agendaEnabled()) {
    steps.push(await pasoAgenda(organizationId, db));
  } else {
    // Sin la bandera, la agenda no existe en esta instancia (015): el paso se
    // reporta para que la guía sepa que no aplica, sin enlace a una pantalla
    // que respondería 404.
    steps.push({
      key: "calendar",
      label: "Agenda",
      status: "not_applicable",
      nextAction:
        "La agenda no está encendida en esta instancia (variable AGENDA).",
      href: null,
      problem: null,
    });
  }

  return {
    steps,
    enabled: cerebro ? cerebro.answering : (profile?.enabled ?? false),
    externalBrain,
  };
}

/**
 * Vertical — el paso de IA cuando contesta un cerebro externo. «Listo» sale
 * de lo mismo que la tarjeta «Quién responde» (`server/bot/status.ts`): su
 * `/health` está en línea o llamó a `/api/bot/*` en las últimas 24 h.
 */
async function pasoCerebroExterno(): Promise<{ step: ReadinessStep; answering: boolean }> {
  const health = await getBrainHealth(process.env.BRAIN_HEALTH_URL || undefined);
  const visto = botLastSeenAt();
  const vistoHaceMs = visto ? Date.now() - visto.getTime() : null;
  const answering =
    health?.reachable === true ||
    (health?.reachable !== false &&
      vistoHaceMs !== null &&
      vistoHaceMs <= EXTERNAL_SEEN_WINDOW_MS);
  return {
    answering,
    step: {
      key: "ai",
      label: "Agente de IA externo",
      status: answering ? "ready" : "pending",
      nextAction: answering
        ? "Tu agente externo está en línea y contesta por este CRM"
        : "Despliega tu agente externo y revisa que esté en línea",
      href: "/agent",
      problem: answering
        ? null
        : health
          ? "El agente externo no responde: revisa que esté desplegado y en línea."
          : "Aún no hay señales del agente externo: despliégalo y manda un mensaje de prueba.",
    },
  };
}

type Perfil = { name: string; instructions: string | null; enabled: boolean };

/**
 * El agente está «configurado» cuando tiene con qué contestar: instrucciones
 * o conocimiento. El nombre viene con default («Asistente»), así que no es
 * lo que distingue a un perfil trabajado de uno recién sembrado.
 */
function pasoPerfil(profile: Perfil | undefined, hayConocimiento: boolean): ReadinessStep {
  const listo =
    Boolean(profile?.name.trim()) &&
    (Boolean(profile?.instructions?.trim()) || hayConocimiento);
  return {
    key: "profile",
    label: "Configuración del agente",
    status: listo ? "ready" : "pending",
    nextAction: listo
      ? "Nombre, instrucciones y conocimiento revisados"
      : "Dale un nombre y escribe sus instrucciones o carga conocimiento del negocio",
    href: "/agent",
    problem: null,
  };
}

async function pasoAgenda(organizationId: string, db: Db): Promise<ReadinessStep> {
  const [settings] = await db
    .select({
      connector: schema.calendarSettings.connector,
      weeklyHours: schema.calendarSettings.weeklyHours,
    })
    .from(schema.calendarSettings)
    .where(scoped(schema.calendarSettings.organizationId, organizationId))
    .limit(1);
  const [zoom] = await db
    .select({ status: schema.zoomCredentials.status })
    .from(schema.zoomCredentials)
    .where(scoped(schema.zoomCredentials.organizationId, organizationId))
    .limit(1);
  const [google] = await db
    .select({ status: schema.googleCredentials.status })
    .from(schema.googleCredentials)
    .where(scoped(schema.googleCredentials.organizationId, organizationId))
    .limit(1);

  const status = verifyCalendar(settings, {
    zoom: zoom?.status === "connected",
    google: google?.status === "connected",
  });

  let problem: string | null = null;
  if (status === "unsupported") {
    problem = `El conector «${settings?.connector}» no existe en esta instancia: elige otro en Ajustes → Agenda.`;
  } else if (status === "pending" && settings && settings.connector !== "enlace-fijo") {
    const nombre = settings.connector === "zoom" ? "Zoom" : "Google";
    const cred = settings.connector === "zoom" ? zoom : google;
    problem = cred
      ? `${nombre} rechazó la credencial guardada: vuelve a conectarlo en Ajustes → Agenda.`
      : `Elegiste ${nombre} pero no está conectado: pega sus credenciales en Ajustes → Agenda.`;
  }

  return {
    key: "calendar",
    label: "Agenda",
    status,
    nextAction:
      status === "ready"
        ? "Horarios y conector listos"
        : "Guarda tus horarios y cómo se entrega la reunión en Ajustes → Agenda",
    href: "/settings/calendar",
    problem,
  };
}
