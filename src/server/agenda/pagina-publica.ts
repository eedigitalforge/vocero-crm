import {
  dayIsoInTz,
  eachDateInRange,
  addDaysISO,
  todayInTz,
  zonedWallClockToUtc,
} from "@/lib/time/slots";
import {
  durationLabel,
  eligibleResources,
  findByRef,
  hasResources,
  loadCatalog,
  priceLabel,
  type Catalog,
  type CatalogService,
} from "@/server/agenda/catalog";
import {
  computeResourceAvailability,
  countDayCandidates,
} from "@/server/agenda/resource-availability";
import { getSettings, type CalendarSettings } from "@/server/agenda/settings";
import { getBranding } from "@/server/branding";

/**
 * Kora — Lo que puede ver CUALQUIERA desde la página de reservas del negocio:
 * servicios con precio y duración, y las horas libres de un servicio.
 *
 * Es de solo lectura y a propósito dice poco: ni clientes, ni citas, ni quién
 * atiende, ni ids internos. La página no aparta nada; termina en WhatsApp con
 * `mensaje` ya escrito y ahí Kora vuelve a revisar la hora y agenda.
 *
 * `mensaje` se arma AQUÍ y no en la página: es el texto que se ensayó con el
 * agente, con el día y la hora completos («jueves 7 de enero a las 10:00 a. m.»).
 */

export type ServicioPublico = {
  nombre: string;
  precio: string | null;
  duracion: string;
  indicaciones: string | null;
};

export type HoraPublica = { hora: string; texto: string; mensaje: string };

export type DiaPublico = {
  fecha: string;
  texto: string;
  estado: "disponible" | "lleno" | "cerrado";
  horas: HoraPublica[];
};

/** Los orígenes que pueden leerla (`PAGINA_RESERVAS_ORIGEN`, separados por coma). Vacío = apagada. */
export function origenesPermitidos(raw = process.env.PAGINA_RESERVAS_ORIGEN): string[] {
  return (raw ?? "")
    .split(",")
    .map((o) => o.trim().replace(/\/+$/, "").toLowerCase())
    .filter((o) => /^https?:\/\/[^/*\s]+$/.test(o));
}

/** PURA: "10:00 a. m.", como lo dice Kora en WhatsApp. */
export function horaTexto(hhmm: string): string {
  const [h, m] = hhmm.split(":") as [string, string];
  const n = Number(h);
  return `${n % 12 === 0 ? 12 : n % 12}:${m} ${n < 12 ? "a. m." : "p. m."}`;
}

/** PURA: "jueves 7 de enero". Sin «hoy» ni «mañana»: el mensaje puede enviarse después. */
export function diaTexto(fecha: string, tz: string): string {
  const mediodia = zonedWallClockToUtc(fecha, "12:00", tz);
  if (!mediodia) return "";
  const map: Record<string, string> = {};
  for (const p of new Intl.DateTimeFormat("es-MX", {
    timeZone: tz,
    weekday: "long",
    day: "numeric",
    month: "long",
  }).formatToParts(mediodia)) {
    map[p.type] = p.value;
  }
  return `${map.weekday} ${map.day} de ${map.month}`;
}

/** PURA: "10:00" en 24 h, en la zona del negocio. */
export function hora24(startUtc: string, tz: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: tz,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(startUtc));
}

function publicar(s: CatalogService, currency: string): ServicioPublico {
  return {
    nombre: s.name,
    // En Guatemala se lee «Q35», como lo dice Kora en WhatsApp, no «GTQ 35».
    precio: priceLabel(s.priceCents, currency)?.replace(/^GTQ\s*/, "Q") ?? null,
    duracion: durationLabel(s.durationMinutes),
    indicaciones: s.instructions?.trim() || null,
  };
}

/** PURA: solo lo que alguien puede dar, en el orden del negocio. */
export function serviciosPublicos(catalog: Catalog, currency: string): ServicioPublico[] {
  return catalog.services
    .filter((s) => s.active && eligibleResources(catalog, s).length > 0)
    .sort((a, b) => a.position - b.position || a.name.localeCompare(b.name))
    .map((s) => publicar(s, currency));
}

/** PURA: todos los días que se pueden agendar, también los cerrados y los llenos. */
export function diasPublicos(input: {
  catalog: Catalog;
  service: CatalogService;
  settings: CalendarSettings;
  libres: { startUtc: string }[];
  now: Date;
}): DiaPublico[] {
  const { settings, service, now } = input;
  const tz = settings.timezone;
  const hoy = todayInTz(now, tz);
  const porDia = new Map<string, string[]>();
  for (const s of input.libres) {
    const fecha = dayIsoInTz(new Date(s.startUtc), tz);
    porDia.set(fecha, [...(porDia.get(fecha) ?? []), hora24(s.startUtc, tz)]);
  }
  const resources = eligibleResources(input.catalog, service);
  return eachDateInRange(hoy, addDaysISO(hoy, settings.maxDaysAhead)).map((fecha) => {
    const texto = diaTexto(fecha, tz);
    const horas = (porDia.get(fecha) ?? []).map((hora) => ({
      hora,
      texto: horaTexto(hora),
      mensaje: `Quiero ${service.name} el ${texto} a las ${horaTexto(hora)}`,
    }));
    const abre =
      horas.length > 0 ||
      countDayCandidates({
        settings,
        resources,
        durationMinutes: service.durationMinutes,
        dateISO: fecha,
      }) > 0;
    return { fecha, texto, estado: horas.length > 0 ? "disponible" : abre ? "lleno" : "cerrado", horas };
  });
}

/**
 * Lo mismo para todos los visitantes durante unos segundos: mil personas con
 * la página abierta son unas pocas consultas a la base, no mil. Una hora recién
 * tomada puede tardar esto en desaparecer; Kora la revisa de nuevo al agendar.
 */
export const VIGENCIA_MS = 15_000;
const guardado = new Map<string, { hasta: number; valor: Promise<unknown> }>();

function conMemoria<T>(clave: string, calcular: () => Promise<T>): Promise<T> {
  const ahora = Date.now();
  const previo = guardado.get(clave);
  if (previo && previo.hasta > ahora) return previo.valor as Promise<T>;
  const valor = calcular();
  guardado.set(clave, { hasta: ahora + VIGENCIA_MS, valor });
  // Un fallo no se guarda: el siguiente visitante vuelve a intentar.
  valor.catch(() => guardado.delete(clave));
  return valor;
}

/** Tras guardar una cita desde la página (y en los tests): la siguiente consulta va a la base. */
export function olvidarPaginaPublica(): void {
  guardado.clear();
}

const base = (organizationId: string) =>
  conMemoria(`base:${organizationId}`, async () => {
    const [settings, catalog, branding] = await Promise.all([
      getSettings(organizationId),
      loadCatalog(organizationId),
      getBranding(organizationId),
    ]);
    return { settings, catalog, currency: branding.currency };
  });

export type RespuestaPublica =
  | { status: 200; body: Record<string, unknown> }
  | { status: 404 | 422; code: string; message: string; servicios?: string[] };

/** Sin `servicio`, el menú; con él, además sus días y horas. */
export async function paginaPublica(
  organizationId: string,
  servicio: string | null
): Promise<RespuestaPublica> {
  const { settings, catalog, currency } = await base(organizationId);
  // Sin agenda por recurso no hay servicios que publicar.
  if (!hasResources(catalog)) {
    return { status: 404, code: "sin_agenda", message: "Este negocio no tiene agenda publicada" };
  }
  const servicios = serviciosPublicos(catalog, currency);
  if (!servicio) {
    return { status: 200, body: { servicios, diasMaximo: settings.maxDaysAhead, zona: settings.timezone } };
  }
  const real = await servicioPublicado(organizationId, servicio);
  if (!real) {
    return {
      status: 422,
      code: "servicio_desconocido",
      message: "Ese servicio no existe: usa uno de estos nombres",
      servicios: servicios.map((s) => s.nombre),
    };
  }
  const dias = await diasDelServicio(organizationId, real);
  return { status: 200, body: { servicio: publicar(real, currency), zona: settings.timezone, dias } };
}

/** El servicio publicado con ese nombre. Por nombre y nada más: los ids ni se dan ni se aceptan. */
export async function servicioPublicado(
  organizationId: string,
  servicio: string
): Promise<CatalogService | null> {
  const { catalog, currency } = await base(organizationId);
  const nombres = serviciosPublicos(catalog, currency).map((s) => s.nombre);
  const hallado = findByRef(
    catalog.services.filter((s) => nombres.includes(s.name)).map((s) => ({ ...s, id: s.name })),
    servicio
  );
  return hallado ? catalog.services.find((s) => s.name === hallado.name)! : null;
}

async function diasDelServicio(organizationId: string, service: CatalogService): Promise<DiaPublico[]> {
  const { settings, catalog } = await base(organizationId);
  return conMemoria(`dias:${organizationId}:${service.id}`, async () => {
    const now = new Date();
    const libres = await computeResourceAvailability(organizationId, {
      service,
      resources: eligibleResources(catalog, service),
      settings,
      now,
      seleccion: "automatica",
    });
    return diasPublicos({ catalog, service, settings, libres, now });
  });
}

/** Las horas libres de un día, para volver a ofrecer cuando la elegida se ocupó. */
export async function horasLibresDelDia(
  organizationId: string,
  servicio: string,
  fecha: string
): Promise<{ hora: string; texto: string }[]> {
  const service = await servicioPublicado(organizationId, servicio);
  if (!service) return [];
  const dia = (await diasDelServicio(organizationId, service)).find((d) => d.fecha === fecha);
  return (dia?.horas ?? []).map(({ hora, texto }) => ({ hora, texto }));
}
