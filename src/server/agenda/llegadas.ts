import { and, desc, eq, gte, like, sql } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { newId } from "@/lib/db/ids";
import { scoped } from "@/lib/db/tenant";
import { todayInTz, zonedWallClockToUtc } from "@/lib/time/slots";
import { eligibleResources, findByRef, loadCatalog, priceLabel } from "@/server/agenda/catalog";
import { isUniqueViolation } from "@/server/agenda/errors";
import { hora24, olvidarPaginaPublica, serviciosPublicos } from "@/server/agenda/pagina-publica";
import { listBookingsInRange } from "@/server/agenda/queries";
import { lockKey } from "@/server/agenda/resource-booking";
import { cancelBooking } from "@/server/agenda/service";
import { getSettings } from "@/server/agenda/settings";
import { getBranding } from "@/server/branding";
import { publish } from "@/server/events/bus";

/**
 * Kora — Quien entra SIN cita (el dueño, 31 dic): el barbero le escribe a Kora
 * «entró alguien, corte más barba» y ese rato queda ocupado. Sin esto la agenda
 * cree que está libre y le manda a otro cliente encima.
 *
 * Es una cita sin contacto: cuenta en la agenda, en el panel y en las horas
 * libres. Se apunta AUNQUE choque con una que ya estaba —ya lo está
 * atendiendo— y se le dice con quién, para que él decida.
 */

export const NOTA_LLEGADA = "Llegó sin cita";
const MIN = 60_000;
const PASO = 5 * MIN;
/** Hasta cuánto atrás se puede apuntar a alguien («entró a la 1»). */
const ATRAS_MAX = 6 * 60 * MIN;
const ADELANTE_MAX = 15 * MIN;

/** PURA: el nombre que dijo el dueño, si lo dijo. Null si la cita no es de alguien que entró. */
export function llegadaDe(notes: string | null | undefined): { nombre: string | null } | null {
  if (!notes?.startsWith(NOTA_LLEGADA)) return null;
  return { nombre: notes.slice(NOTA_LLEGADA.length).replace(/^\s*·\s*/, "").trim() || null };
}

/** PURA: «corte más barba» es como el dueño dice «Corte + barba». */
export function comoSeDice(servicio: string | null | undefined): string {
  return (servicio ?? "").replace(/(^|\s)m[aá]s(?=\s|$)/gi, "$1+");
}

export type Llegada = {
  servicio: string;
  precio: string | null;
  nombre: string | null;
  hora: string;
  termina: string;
};

export type ResultadoLlegada =
  | { ok: true; llegada: Llegada; choca: { hora: string; cliente: string | null; servicio: string | null }[] }
  | { ok: false; status: 404 | 409 | 422; code: string; message: string; servicios?: string[]; cita?: { hora: string; cliente: string | null } };

export async function apuntarLlegada(input: {
  organizationId: string;
  servicio?: string | null;
  /** HH:MM en 24 h; sin ella, ahorita. */
  hora?: string | null;
  nombre?: string | null;
  now?: Date;
}): Promise<ResultadoLlegada> {
  const { organizationId } = input;
  const now = input.now ?? new Date();
  const [settings, catalog, { currency }] = await Promise.all([
    getSettings(organizationId),
    loadCatalog(organizationId),
    getBranding(organizationId),
  ]);
  const tz = settings.timezone;
  const service = findByRef(
    catalog.services.filter((s) => s.active),
    comoSeDice(input.servicio)
  );
  if (!service) {
    return {
      ok: false,
      status: 422,
      code: input.servicio ? "servicio_desconocido" : "falta_servicio",
      message: "Falta saber qué se va a hacer",
      servicios: serviciosPublicos(catalog, currency).map((s) => s.nombre),
    };
  }
  const resource = eligibleResources(catalog, service)[0];
  if (!resource) {
    return { ok: false, status: 422, code: "sin_barbero", message: "Nadie da ese servicio" };
  }
  const hoy = todayInTz(now, tz);
  const inicio = input.hora
    ? zonedWallClockToUtc(hoy, input.hora, tz)
    : new Date(Math.floor(now.getTime() / PASO) * PASO);
  if (!inicio || inicio.getTime() < now.getTime() - ATRAS_MAX || inicio.getTime() > now.getTime() + ADELANTE_MAX) {
    return { ok: false, status: 422, code: "hora_invalida", message: "Solo se apunta a quien entró hoy hace un rato" };
  }
  const finMs = inicio.getTime() + service.durationMinutes * MIN;
  const nombre = input.nombre?.replace(/\s+/g, " ").trim().slice(0, 80) || null;

  const { bookings } = await listBookingsInRange(organizationId, { from: hoy, to: hoy }, settings);
  const citas = bookings
    .filter((b) => b.kind === "session" && !b.isTest && b.status === "agendada")
    .filter((b) => !b.resource || b.resource.id === resource.id);
  const deQuien = (b: (typeof citas)[number]) => b.contact?.name || llegadaDe(b.notes)?.nombre || null;
  const choca = citas.filter((b) => {
    const ini = Date.parse(b.scheduledAtUtc);
    return ini < finMs && ini + b.durationMinutes * MIN > inicio.getTime();
  });

  let id: string;
  try {
    id = await getDb().transaction(async (tx) => {
      // La misma fila que hacen las reservas: nadie aparta este rato a medias.
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${lockKey(organizationId, resource.id)}, 0))`
      );
      const [fila] = await tx
        .insert(schema.booking)
        .values({
          id: newId("booking"),
          organizationId,
          kind: "session",
          source: "manual",
          scheduledAt: inicio,
          durationMinutes: service.durationMinutes,
          notes: nombre ? `${NOTA_LLEGADA} · ${nombre}` : NOTA_LLEGADA,
          resourceId: resource.id,
          serviceId: service.id,
        })
        .returning({ id: schema.booking.id });
      return fila!.id;
    });
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    // A esa hora exacta ya hay alguien: puede ser la misma persona.
    const misma = citas.find((b) => Date.parse(b.scheduledAtUtc) === inicio.getTime());
    return {
      ok: false,
      status: 409,
      code: "ya_hay_cita",
      message: "A esa hora ya hay alguien apuntado",
      cita: { hora: hora24(inicio.toISOString(), tz), cliente: misma ? deQuien(misma) : null },
    };
  }
  olvidarPaginaPublica();
  publish(organizationId, { type: "booking.updated", data: { bookingId: id } });
  return {
    ok: true,
    llegada: {
      servicio: service.name,
      precio: priceLabel(service.priceCents, currency)?.replace(/^GTQ\s*/, "Q") ?? null,
      nombre,
      hora: hora24(inicio.toISOString(), tz),
      termina: hora24(new Date(finMs).toISOString(), tz),
    },
    choca: choca.map((b) => ({ hora: b.time, cliente: deQuien(b), servicio: b.service?.name ?? null })),
  };
}

/** «Me equivoqué, no entró nadie»: quita a la última persona apuntada hoy (o la de esa hora). */
export async function quitarLlegada(input: {
  organizationId: string;
  hora?: string | null;
  now?: Date;
}): Promise<{ hora: string; servicio: string | null; nombre: string | null } | null> {
  const { organizationId } = input;
  const now = input.now ?? new Date();
  const { timezone: tz } = await getSettings(organizationId);
  const desde = zonedWallClockToUtc(todayInTz(now, tz), "00:00", tz) ?? now;
  const filas = await getDb()
    .select({ b: schema.booking, servicio: schema.agendaService.name })
    .from(schema.booking)
    .leftJoin(schema.agendaService, eq(schema.booking.serviceId, schema.agendaService.id))
    .where(
      scoped(
        schema.booking.organizationId,
        organizationId,
        and(
          eq(schema.booking.kind, "session"),
          eq(schema.booking.status, "agendada"),
          like(schema.booking.notes, `${NOTA_LLEGADA}%`),
          gte(schema.booking.scheduledAt, desde)
        )
      )
    )
    .orderBy(desc(schema.booking.createdAt));
  const fila = filas.find(({ b }) => !input.hora || hora24(b.scheduledAt.toISOString(), tz) === input.hora);
  if (!fila) return null;
  await cancelBooking({ organizationId, bookingId: fila.b.id });
  olvidarPaginaPublica();
  return {
    hora: hora24(fila.b.scheduledAt.toISOString(), tz),
    servicio: fila.servicio,
    nombre: llegadaDe(fila.b.notes)?.nombre ?? null,
  };
}

