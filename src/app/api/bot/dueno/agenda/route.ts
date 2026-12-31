import { apiError } from "@/lib/api";
import { addDaysISO, dayIsoInTz, todayInTz } from "@/lib/time/slots";
import { agendaDisabledResponse, agendaEnabled } from "@/server/agenda/flag";
import { llegadaDe } from "@/server/agenda/llegadas";
import { listBookingsInRange } from "@/server/agenda/queries";
import { getSettings } from "@/server/agenda/settings";
import { requireBotKey, resolveInstanceOrg } from "@/server/bot/auth";
import { VERTICAL } from "@/lib/vertical";

export const dynamic = "force-dynamic";

const FECHA = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Kora — modo dueño: la agenda de unos días para que el dueño la consulte
 * por WhatsApp («¿cómo va mi agenda?», el resumen de cada mañana).
 *
 * GET ?desde=AAAA-MM-DD&hasta=AAAA-MM-DD (por defecto, hoy). Máximo 14 días.
 * 200 { desde, hasta, hoy, zona, citas: [...], bloqueos: [...] }
 *
 * Solo lee. Quién es el dueño lo decide el agente (OWNER_WA_IDS), no esto: la
 * llave del bot es la misma que ya ve todas las conversaciones.
 */
export async function GET(req: Request) {
  const denied = requireBotKey(req);
  if (denied) return denied;
  if (!agendaEnabled()) return agendaDisabledResponse();

  const organizationId = await resolveInstanceOrg();
  if (!organizationId) return apiError(409, "no_org", "La instancia aún no tiene organización");

  const settings = await getSettings(organizationId);
  const hoy = todayInTz(new Date(), settings.timezone);
  const url = new URL(req.url);
  const desde = url.searchParams.get("desde") || hoy;
  const hasta = url.searchParams.get("hasta") || desde;
  if (!FECHA.test(desde) || !FECHA.test(hasta) || hasta < desde) {
    return apiError(422, "fecha_invalida", "desde/hasta van como AAAA-MM-DD, y hasta >= desde");
  }
  if (hasta > addDaysISO(desde, 13)) {
    return apiError(422, "rango_largo", "Máximo 14 días por consulta");
  }

  const { bookings } = await listBookingsInRange(organizationId, { from: desde, to: hasta }, settings);
  // `date` del listado es para pantalla («29 nov 2026»); aquí va AAAA-MM-DD.
  const fechaIso = (utc: string) => dayIsoInTz(new Date(utc), settings.timezone);
  // Kora: si el sistema asigna (negocio de una persona), el barbero no se nombra.
  const barbero = (nombre: string | null | undefined) =>
    VERTICAL.seleccion === "cliente" ? (nombre ?? null) : null;
  const citas = bookings
    .filter((b) => b.kind === "session" && !b.isTest)
    // Alguien apuntado por error no «canceló»: no se le enseña al dueño.
    .filter((b) => b.status !== "cancelada" || !llegadaDe(b.notes))
    .map((b) => ({
      fecha: fechaIso(b.scheduledAtUtc),
      hora: b.time,
      duracionMin: b.durationMinutes,
      estado: b.status,
      cliente: b.contact?.name || llegadaDe(b.notes)?.nombre || (llegadaDe(b.notes) ? "Llegó sin cita" : null),
      servicio: b.service?.name ?? null,
      barbero: barbero(b.resource?.name),
      notas: b.notes ?? null,
    }));
  const bloqueos = bookings
    .filter((b) => b.kind === "block" && b.status !== "cancelada")
    .map((b) => ({
      fecha: fechaIso(b.scheduledAtUtc),
      hora: b.time,
      duracionMin: b.durationMinutes,
      barbero: barbero(b.resource?.name),
      notas: b.notes ?? null,
    }));
  return Response.json({ desde, hasta, hoy, zona: settings.timezone, citas, bloqueos });
}
