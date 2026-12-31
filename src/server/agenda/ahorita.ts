import { dayIsoInTz, weekdayKeyOf, zonedWallClockToUtc, type SlotUtc } from "@/lib/time/slots";
import type { BusyBlock } from "@/server/agenda/resource-availability";
import type { CalendarSettings, WeeklyHours } from "@/server/agenda/settings";

/**
 * Kora — Aceptar al cliente «ahorita» y que las horas de HOY se acomoden a lo
 * que va pasando (el dueño, 31 dic).
 *
 * La agenda da horas en punto. A las 2:10, con el barbero desocupado, ofrecía
 * las 3:00. Encendido (`AGENDA_AHORITA=on`), a las horas de hoy se suman:
 *
 * - AHORITA: la hora actual más unos minutos para llegar (2:10 → 2:15).
 * - AL TERMINAR: si algo que ya está en la agenda pasa por encima de una hora
 *   en punto (entró alguien a las 2:15 y sale a las 3:15), la hora en que se
 *   desocupa, para no esperar hasta la siguiente en punto.
 *
 * Solo hoy: los demás días siguen en horas en punto. Y solo si cabe completa:
 * no pisa otra cita, ni el almuerzo, ni el cierre.
 */

const MIN = 60_000;
const PASO = 5 * MIN;
/** Lo que se le da al cliente para llegar. */
const PARA_LLEGAR = 5 * MIN;
/** Un extra a 5 minutos o menos de una hora en punto libre solo estorba en la lista. */
const PEGADO = 5 * MIN;
/** Entre que se ofrece «2:15» y contesta «sí» pasan minutos: sigue valiendo. */
export const GRACIA_MS = 15 * MIN;

export function ahoritaEncendido(raw = process.env.AGENDA_AHORITA): boolean {
  return /^(on|1|true|s[ií])$/i.test((raw ?? "").trim());
}

const arriba = (ms: number) => Math.ceil(ms / PASO) * PASO;

type Datos = {
  settings: CalendarSettings;
  weeklyHours: WeeklyHours;
  durationMinutes: number;
  /** Lo ocupado de ESTE recurso; `endMs` ya trae el respiro. */
  busy: BusyBlock[];
  now: Date;
};

/** PURA: ¿cabe completa hoy, dentro del horario y sin pisar nada? */
function cabe(d: Datos, startMs: number): boolean {
  const tz = d.settings.timezone;
  const hoy = dayIsoInTz(d.now, tz);
  if (dayIsoInTz(new Date(startMs), tz) !== hoy) return false;
  const dia = weekdayKeyOf(hoy, tz);
  const fin = startMs + d.durationMinutes * MIN;
  const abierto = (dia ? (d.weeklyHours[dia] ?? []) : []).some((iv) => {
    const a = zonedWallClockToUtc(hoy, iv.start, tz);
    const b = zonedWallClockToUtc(hoy, iv.end, tz);
    return Boolean(a && b && a.getTime() <= startMs && fin <= b.getTime());
  });
  const conRespiro = fin + Math.max(0, d.settings.bufferMinutes) * MIN;
  return abierto && !d.busy.some((b) => startMs < b.endMs && b.startMs < conRespiro);
}

/**
 * PURA: las horas de más de hoy. `enPunto` son los turnos normales del día
 * (libres o no) y `libres`, los que sí se pueden ofrecer.
 */
export function horasDeMas(d: Datos, enPunto: SlotUtc[], libres: SlotUtc[]): SlotUtc[] {
  const ya = arriba(d.now.getTime() + PARA_LLEGAR);
  const turnos = enPunto.map((s) => Date.parse(s.startUtc));
  const libresMs = libres.map((s) => Date.parse(s.startUtc));
  const alTerminar = d.busy
    .filter((b) => turnos.some((t) => b.startMs < t && t < b.endMs))
    .map((b) => arriba(b.endMs))
    .filter((t) => t >= ya);
  const inicios = [...new Set([ya, ...alTerminar])]
    .filter((t) => !libresMs.some((l) => l <= t + PEGADO && l >= t - PEGADO))
    .filter((t) => cabe(d, t));
  return inicios.map((t) => ({
    startUtc: new Date(t).toISOString(),
    endUtc: new Date(t + d.durationMinutes * MIN).toISOString(),
  }));
}

/** PURA: ¿es la hora de «ahorita» que se ofreció hace un momento, y sigue libre? */
export function sigueValiendo(d: Datos, startMs: number): boolean {
  const ahora = d.now.getTime();
  return (
    startMs % PASO === 0 &&
    startMs >= ahora - GRACIA_MS &&
    startMs <= arriba(ahora + PARA_LLEGAR) &&
    cabe(d, startMs)
  );
}

/** PURA: la primera hora libre, si es para ya. Le dice al agente que hay lugar ahorita. */
export function primeraParaYa<T extends { startUtc: string }>(slots: T[], now: Date): T | null {
  const limite = arriba(now.getTime() + PARA_LLEGAR) + PEGADO;
  return slots.find((s) => Date.parse(s.startUtc) <= limite) ?? null;
}
