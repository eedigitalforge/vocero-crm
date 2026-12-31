import { createHash } from "node:crypto";
import { and, asc, desc, eq, gte, isNotNull, isNull, lt, sql } from "drizzle-orm";
import { customAlphabet } from "nanoid";
import { getDb, schema } from "@/lib/db";
import { newId } from "@/lib/db/ids";
import { scoped } from "@/lib/db/tenant";
import { addDaysISO, dayIsoInTz, todayInTz, zonedWallClockToUtc } from "@/lib/time/slots";
import { durationLabel, priceLabel } from "@/server/agenda/catalog";
import { BookingError } from "@/server/agenda/errors";
import { agendaEnabled } from "@/server/agenda/flag";
import {
  diaTexto,
  horaTexto,
  hora24,
  horasLibresDelDia,
  olvidarPaginaPublica,
  origenesPermitidos,
  servicioPublicado,
} from "@/server/agenda/pagina-publica";
import type { Tx } from "@/server/agenda/resource-booking";
import { createSessionBooking } from "@/server/agenda/service";
import { getSettings } from "@/server/agenda/settings";
import { ahoritaEncendido, GRACIA_MS } from "@/server/agenda/ahorita";
import { upsertFicha } from "@/server/bot/ficha";
import { getBranding } from "@/server/branding";

/**
 * Kora — Apartar la cita DESDE la página de reservas.
 *
 * Kora manda por WhatsApp un enlace personal (`https://pagina/#CODIGO`). Con
 * ese código la página guarda UNA cita a nombre de la conversación que lo
 * recibió: así se sabe de quién es sin pedirle el teléfono ni una clave.
 *
 * - En la base vive solo la huella del código; el código sale una vez, en el
 *   mensaje. No va en la dirección de ninguna petición (quedaría en los logs).
 * - Dura 23 h desde el último mensaje del cliente: WhatsApp deja escribirle 24,
 *   y la confirmación tiene que alcanzar a salir.
 * - Pedir otro anula el anterior.
 * - La cita, la marca de usado y la regla de una cita por cliente van en la
 *   MISMA transacción: o queda todo, o no queda nada.
 */

export const VIGENCIA_ENLACE_MS = 23 * 60 * 60_000;
const LIMPIEZA_MS = 30 * 24 * 60 * 60_000;

/** 24 letras y números: 143 bits. No se adivina. */
const nuevoCodigo = customAlphabet(
  "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz",
  24
);

export const huella = (codigo: string) =>
  createHash("sha256").update(codigo).digest("hex");

/** ¿La página puede guardar citas? Apagada, todo sigue por el chat. */
export function paginaGuarda(): boolean {
  return (
    agendaEnabled() &&
    /^(1|on|true|si|sí)$/i.test((process.env.PAGINA_GUARDA_CITA ?? "").trim()) &&
    origenesPermitidos().length > 0
  );
}

/** Nombre y apellido con letras de verdad; en limpio, o null. */
export function nombreCompleto(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const nombre = raw.normalize("NFC").replace(/\s+/g, " ").trim();
  if (nombre.length < 4 || nombre.length > 80) return null;
  if (!/^[\p{Script=Latin}\p{M}'’. -]+$/u.test(nombre)) return null;
  const palabras = nombre.split(" ").filter((p) => (p.match(/\p{L}/gu) ?? []).length >= 2);
  return palabras.length >= 2 ? nombre : null;
}

export type CitaPublica = {
  servicio: string;
  precio: string | null;
  duracion: string;
  fecha: string;
  hora: string;
  texto: string;
};

/** Crea el enlace de una conversación y anula el que tuviera sin usar. */
export async function crearEnlace(input: {
  organizationId: string;
  conversationId: string;
  /** Desde cuándo corre la ventana de WhatsApp: el último mensaje del cliente. */
  ultimoMensaje: Date;
}): Promise<string> {
  const codigo = nuevoCodigo();
  await getDb().transaction(async (tx) => {
    await tx
      .delete(schema.reservaEnlace)
      .where(
        scoped(
          schema.reservaEnlace.organizationId,
          input.organizationId,
          eq(schema.reservaEnlace.conversationId, input.conversationId),
          isNull(schema.reservaEnlace.usedAt)
        )
      );
    await tx
      .delete(schema.reservaEnlace)
      .where(lt(schema.reservaEnlace.expiresAt, new Date(Date.now() - LIMPIEZA_MS)));
    await tx.insert(schema.reservaEnlace).values({
      id: newId("reservaEnlace"),
      organizationId: input.organizationId,
      conversationId: input.conversationId,
      codigoHash: huella(codigo),
      expiresAt: new Date(input.ultimoMensaje.getTime() + VIGENCIA_ENLACE_MS),
    });
  });
  return `${origenesPermitidos()[0]}/#${codigo}`;
}

/** Apartada para «ahorita», su hora puede ir unos minutos atrás: sigue siendo su cita. */
const desdeCuando = (now: Date) => (ahoritaEncendido() ? new Date(now.getTime() - GRACIA_MS) : now);

/** La próxima cita agendada del contacto, dicha para el público (sin ids ni barbero). */
export async function proximaCita(
  organizationId: string,
  contactId: string,
  now = new Date()
): Promise<(CitaPublica & { id: string; resourceId: string | null; notes: string | null }) | null> {
  const rows = await getDb()
    .select({ booking: schema.booking, servicio: schema.agendaService })
    .from(schema.booking)
    .leftJoin(schema.agendaService, eq(schema.booking.serviceId, schema.agendaService.id))
    .where(
      scoped(
        schema.booking.organizationId,
        organizationId,
        eq(schema.booking.contactId, contactId),
        eq(schema.booking.kind, "session"),
        eq(schema.booking.status, "agendada"),
        eq(schema.booking.isTest, false),
        gte(schema.booking.scheduledAt, desdeCuando(now))
      )
    )
    .orderBy(asc(schema.booking.scheduledAt))
    .limit(1);
  const fila = rows[0];
  if (!fila) return null;
  const [{ timezone }, { currency }] = await Promise.all([
    getSettings(organizationId),
    getBranding(organizationId),
  ]);
  const fecha = dayIsoInTz(fila.booking.scheduledAt, timezone);
  const hora = hora24(fila.booking.scheduledAt.toISOString(), timezone);
  return {
    id: fila.booking.id,
    resourceId: fila.booking.resourceId,
    notes: fila.booking.notes,
    servicio: fila.servicio?.name ?? "Cita",
    precio: precioQ(priceLabel(fila.servicio?.priceCents ?? null, currency)),
    duracion: durationLabel(fila.booking.durationMinutes),
    fecha,
    hora,
    texto: `${diaTexto(fecha, timezone)} a las ${horaTexto(hora)}`,
  };
}

const precioQ = (p: string | null | undefined) => p?.replace(/^GTQ\s*/, "Q") ?? null;

/** Lo que sale por la dirección pública: nada de ids, notas ni recurso. */
export function citaPublica(c: CitaPublica): CitaPublica {
  const { servicio, precio, duracion, fecha, hora, texto } = c;
  return { servicio, precio, duracion, fecha, hora, texto };
}

async function buscar(organizationId: string, codigo: string) {
  if (!/^[0-9A-Za-z]{24}$/.test(codigo)) return null;
  const rows = await getDb()
    .select({
      enlace: schema.reservaEnlace,
      contactId: schema.contact.id,
      ficha: schema.contact.ficha,
    })
    .from(schema.reservaEnlace)
    .innerJoin(schema.conversation, eq(schema.reservaEnlace.conversationId, schema.conversation.id))
    .innerJoin(schema.contact, eq(schema.conversation.contactId, schema.contact.id))
    .where(
      scoped(
        schema.reservaEnlace.organizationId,
        organizationId,
        eq(schema.reservaEnlace.codigoHash, huella(codigo)),
        eq(schema.conversation.isTest, false)
      )
    )
    .limit(1);
  const r = rows[0];
  if (!r) return null;
  const deFicha = (r.ficha as Record<string, unknown> | null)?.nombre;
  return {
    ...r.enlace,
    contactId: r.contactId,
    // Solo el nombre que ÉL dio (la ficha), y solo el primero. El del perfil de
    // WhatsApp puede ser un apodo o un negocio: a esos se les dice «Hola» (el
    // dueño, 31 dic).
    nombre: primerNombre(typeof deFicha === "string" ? deFicha : null),
  };
}

/** PURA: "Andrés" de "Andrés Pérez"; null si no es un nombre (un número, un emoji). */
export function primerNombre(raw: string | null | undefined): string | null {
  const p = (raw ?? "").normalize("NFC").trim().split(/\s+/)[0] ?? "";
  return /^[\p{Script=Latin}\p{M}'’-]{2,30}$/u.test(p) ? p : null;
}

export type EstadoEnlace =
  | { estado: "vigente"; nombre: string | null }
  | { estado: "usado" | "ya_tiene_cita"; nombre: string | null; cita: CitaPublica };

/** null = no sirve (vencido, anulado, inventado o de una cita que ya no está). */
export async function leerEnlace(
  organizationId: string,
  codigo: string,
  now = new Date()
): Promise<EstadoEnlace | null> {
  const enlace = await buscar(organizationId, codigo);
  if (!enlace || enlace.expiresAt <= now) return null;
  const cita = await proximaCita(organizationId, enlace.contactId, now);
  if (enlace.usedAt) {
    return cita && cita.id === enlace.bookingId
      ? { estado: "usado", nombre: enlace.nombre, cita: citaPublica(cita) }
      : null;
  }
  return cita
    ? { estado: "ya_tiene_cita", nombre: enlace.nombre, cita: citaPublica(cita) }
    : { estado: "vigente", nombre: enlace.nombre };
}

export type ReservaDePagina =
  | { ok: true; nueva: boolean; cita: CitaPublica; conversationId: string; bookingId: string; nombre: string }
  | { ok: false; code: "enlace_no_sirve" | "datos_invalidos"; message: string }
  | { ok: false; code: "ya_tiene_cita"; message: string; cita: CitaPublica }
  | { ok: false; code: "hora_ocupada"; message: string; horas: { hora: string; texto: string }[] };

const NO_SIRVE = {
  ok: false,
  code: "enlace_no_sirve",
  message: "Este enlace ya no sirve: pide otro por WhatsApp",
} as const;

export async function reservarConEnlace(input: {
  organizationId: string;
  codigo: string;
  servicio: string;
  fecha: string;
  hora: string;
  nombre: string;
  /** Lo que se le escribirá al cliente; queda guardado junto con la cita. */
  mensaje: (cita: CitaPublica, nombre: string) => Promise<string>;
  now?: Date;
}): Promise<ReservaDePagina> {
  const { organizationId } = input;
  const now = input.now ?? new Date();
  const enlace = await buscar(organizationId, input.codigo);
  if (!enlace || enlace.expiresAt <= now) return NO_SIRVE;

  const invalido = (message: string) =>
    ({ ok: false, code: "datos_invalidos", message }) as const;
  const nombre = nombreCompleto(input.nombre);
  if (!nombre) return invalido("Escribe tu nombre y apellido");
  const service = await servicioPublicado(organizationId, input.servicio);
  if (!service) return invalido("Ese servicio no existe");
  const { timezone, maxDaysAhead } = await getSettings(organizationId);
  const start = /^\d{4}-\d{2}-\d{2}$/.test(input.fecha) && /^([01]\d|2[0-3]):[0-5]\d$/.test(input.hora)
    ? zonedWallClockToUtc(input.fecha, input.hora, timezone)
    : null;
  // «31 de febrero» se convierte en marzo sin quejarse: ida y vuelta lo delata.
  if (!start || dayIsoInTz(start, timezone) !== input.fecha) {
    return invalido("Ese día o esa hora no existen");
  }

  /** Lo que hay cuando esta petición no fue la que guardó la cita. */
  const yaHay = async (usado: { bookingId: string | null }): Promise<ReservaDePagina> => {
    const cita = await proximaCita(organizationId, enlace.contactId, now);
    if (!cita) return NO_SIRVE;
    // La misma petición repetida (doble toque, sin señal): es la cita que pidió.
    if (
      usado.bookingId === cita.id &&
      cita.servicio === service.name &&
      cita.fecha === input.fecha &&
      cita.hora === input.hora
    ) {
      return {
        ok: true,
        nueva: false,
        cita: citaPublica(cita),
        conversationId: enlace.conversationId,
        bookingId: cita.id,
        nombre,
      };
    }
    return {
      ok: false,
      code: "ya_tiene_cita",
      message: "Ya tienes una cita: para moverla o cancelarla escríbenos por WhatsApp",
      cita: citaPublica(cita),
    };
  };
  if (enlace.usedAt) return yaHay(enlace);

  // El candado de la agenda revisa que la hora esté libre, no hasta cuándo se
  // puede agendar: eso lo cuidaba la lista de horas ofrecidas.
  const hoy = todayInTz(now, timezone);
  if (input.fecha < hoy || input.fecha > addDaysISO(hoy, maxDaysAhead)) {
    return { ok: false, code: "hora_ocupada", message: "Ese día no se puede agendar: elige otro", horas: [] };
  }

  const { currency } = await getBranding(organizationId);
  const cita: CitaPublica = {
    servicio: service.name,
    precio: precioQ(priceLabel(service.priceCents, currency)),
    duracion: durationLabel(service.durationMinutes),
    fecha: input.fecha,
    hora: input.hora,
    texto: `${diaTexto(input.fecha, timezone)} a las ${horaTexto(input.hora)}`,
  };
  const mensaje = await input.mensaje(cita, nombre);

  let bookingId = "";
  try {
    await createSessionBooking({
      organizationId,
      conversationId: enlace.conversationId,
      startUtc: start.toISOString(),
      serviceId: service.id,
      source: "ai",
      requireOffer: false,
      notes: "Agendada desde la página",
      now,
      enTransaccion: {
        antes: async (tx) => {
          await candadoDelContacto(tx, organizationId, enlace.contactId);
          const libre = await tx
            .select({ id: schema.reservaEnlace.id })
            .from(schema.reservaEnlace)
            .where(and(eq(schema.reservaEnlace.id, enlace.id), isNull(schema.reservaEnlace.usedAt)));
          if (libre.length === 0) throw new BookingError("enlace_usado", "El enlace ya se usó");
          await exigirSinCita(tx, organizationId, enlace.contactId, now);
        },
        despues: async (tx, booking) => {
          bookingId = booking.id;
          await tx
            .update(schema.reservaEnlace)
            .set({ usedAt: now, bookingId: booking.id, mensaje })
            .where(eq(schema.reservaEnlace.id, enlace.id));
        },
      },
    });
  } catch (err) {
    if (!(err instanceof BookingError)) throw err;
    // Otra petición del mismo enlace pudo ganar justo ahora: por eso se vuelve
    // a leer antes de decir «ocupada».
    const ahora = await buscar(organizationId, input.codigo);
    if (!ahora) return NO_SIRVE;
    if (ahora.usedAt || err.code === "ya_tiene_cita" || err.code === "enlace_usado") {
      return yaHay(ahora);
    }
    if (err.code === "slot_taken") {
      olvidarPaginaPublica();
      return {
        ok: false,
        code: "hora_ocupada",
        message: "Esa hora ya no está libre: elige otra",
        horas: await horasLibresDelDia(organizationId, service.name, input.fecha),
      };
    }
    throw err;
  }
  olvidarPaginaPublica();

  // El nombre que escribió es SU nombre: a la ficha y al contacto. Un fallo
  // aquí no deshace la cita.
  try {
    await upsertFicha({ organizationId, contactId: enlace.contactId, ficha: { nombre } });
    await getDb()
      .update(schema.contact)
      .set({ name: nombre, nameSource: "manual", updatedAt: new Date() })
      .where(scoped(schema.contact.organizationId, organizationId, eq(schema.contact.id, enlace.contactId)));
  } catch (err) {
    console.warn(`[reserva-pagina] no pude guardar el nombre: ${err}`);
  }

  return { ok: true, nueva: true, cita, conversationId: enlace.conversationId, bookingId, nombre };
}

/** Una cita a la vez por persona: la página y el chat hacen fila aquí. */
export async function candadoDelContacto(tx: Tx, organizationId: string, contactId: string) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`cita-contacto:${organizationId}:${contactId}`}, 0))`
  );
}

/** De quién es la conversación. */
export async function contactoDe(tx: Tx, conversationId: string): Promise<string | null> {
  const rows = await tx
    .select({ contactId: schema.conversation.contactId })
    .from(schema.conversation)
    .where(eq(schema.conversation.id, conversationId))
    .limit(1);
  return rows[0]?.contactId ?? null;
}

/** Lanza `ya_tiene_cita` si la persona ya tiene una por delante. */
export async function exigirSinCita(tx: Tx, organizationId: string, contactId: string, now: Date) {
  const rows = await tx
    .select({ id: schema.booking.id })
    .from(schema.booking)
    .where(
      scoped(
        schema.booking.organizationId,
        organizationId,
        eq(schema.booking.contactId, contactId),
        eq(schema.booking.kind, "session"),
        eq(schema.booking.status, "agendada"),
        gte(schema.booking.scheduledAt, desdeCuando(now))
      )
    )
    .limit(1);
  if (rows.length > 0) throw new BookingError("ya_tiene_cita", "Ya tiene una cita por delante");
}

/** La última confirmación mandada por la página: el agente la suma a su memoria. */
export async function ultimaReservaDePagina(
  organizationId: string,
  conversationId: string
): Promise<{ mensaje: string; en: string } | null> {
  const rows = await getDb()
    .select({ mensaje: schema.reservaEnlace.mensaje, usedAt: schema.reservaEnlace.usedAt })
    .from(schema.reservaEnlace)
    .where(
      scoped(
        schema.reservaEnlace.organizationId,
        organizationId,
        eq(schema.reservaEnlace.conversationId, conversationId),
        isNotNull(schema.reservaEnlace.usedAt)
      )
    )
    .orderBy(desc(schema.reservaEnlace.usedAt))
    .limit(1);
  const r = rows[0];
  return r?.mensaje && r.usedAt ? { mensaje: r.mensaje, en: r.usedAt.toISOString() } : null;
}

