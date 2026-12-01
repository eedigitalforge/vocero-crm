import { and, eq, gte, sql } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { scoped } from "@/lib/db/tenant";
import { graphRequest, MetaApiError } from "@/lib/meta/client";
import { todayInTz, zonedWallClockToUtc } from "@/lib/time/slots";
import { businessTimezone } from "@/server/analytics/period";
import { getCredentialsByOrg } from "@/server/whatsapp/credentials";

/**
 * Kora — Consumo de WhatsApp del mes.
 *
 * Desde el 1 de octubre de 2026 Meta cobra las respuestas (mensajes de
 * servicio) que salen por la API: cada número tiene 1.000 gratis al mes, que
 * se reinician cada mes y no se acumulan. Las conversaciones que llegan de un
 * anuncio de clic a WhatsApp no se cobran ni gastan esas 1.000.
 *
 * Los números salen de Meta (`pricing_analytics` de la WABA): son los mismos
 * con los que Meta cobra. Meta los actualiza con unas horas de retraso.
 */

export const GRATIS_AL_MES = 1000;

export type PuntoMeta = {
  phone_number?: string;
  pricing_type?: string;
  pricing_category?: string;
  volume?: number;
  cost?: number;
};

export type ResumenMeta = {
  /** Respuestas de servicio que cuentan contra las 1.000 gratis. */
  servicio: number;
  /** Mensajes gratis por venir de un anuncio (no gastan las 1.000). */
  anuncios: number;
  /** Plantillas (recordatorios, promociones…): se cobran aparte. */
  plantillas: number;
  /** Mensajes que Meta cobró. */
  pagados: number;
  /** Lo que Meta cobró, en la moneda de la cuenta (USD por defecto). */
  costo: number;
};

/**
 * Suma los puntos de Meta. Si el número del negocio aparece en los datos, se
 * cuentan solo los suyos (las 1.000 son por número); si no, todos.
 */
export function resumirConsumo(puntos: PuntoMeta[], telefono: string | null): ResumenMeta {
  const digitos = telefono?.replace(/\D/g, "") || null;
  const propios =
    digitos && puntos.some((p) => p.phone_number === digitos)
      ? puntos.filter((p) => p.phone_number === digitos)
      : puntos;
  const r: ResumenMeta = { servicio: 0, anuncios: 0, plantillas: 0, pagados: 0, costo: 0 };
  for (const p of propios) {
    const v = p.volume ?? 0;
    const costo = p.cost ?? 0;
    if (p.pricing_type === "FREE_ENTRY_POINT") r.anuncios += v;
    else if (p.pricing_category === "SERVICE") r.servicio += v;
    else r.plantillas += v;
    if (p.pricing_type === "REGULAR" || costo > 0) r.pagados += v;
    r.costo += costo;
  }
  r.costo = Math.round(r.costo * 100) / 100;
  return r;
}

/** Días del mes de una fecha `YYYY-MM-DD`. */
export function diasDelMes(isoDate: string): number {
  const [y, m] = isoDate.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** A este ritmo, con cuántas respuestas termina el mes. */
export function proyectar(usados: number, diaDelMes: number, dias: number): number {
  if (diaDelMes <= 0) return usados;
  return Math.round((usados / diaDelMes) * dias);
}

export type ConsumoDto = {
  /** "noviembre de 2026" */
  mes: string;
  diaDelMes: number;
  diasDelMes: number;
  telefono: string | null;
  meta:
    | ({ ok: true; proyeccion: number; restantes: number } & ResumenMeta)
    | { ok: false; error: string };
  /** Personas distintas que escribieron por WhatsApp este mes. */
  clientes: number;
  /** Mensajes que escribieron esas personas. */
  entrantes: number;
};

type RespuestaPricing = {
  pricing_analytics?: { data?: { data_points?: PuntoMeta[] }[] };
};

export async function consumoDelMes(organizationId: string, now = new Date()): Promise<ConsumoDto> {
  const timezone = await businessTimezone(organizationId);
  const hoy = todayInTz(now, timezone);
  const primero = `${hoy.slice(0, 8)}01`;
  const inicio = zonedWallClockToUtc(primero, "00:00", timezone) ?? new Date(`${primero}T00:00:00Z`);
  const diaDelMes = Number(hoy.slice(8, 10));
  const dias = diasDelMes(hoy);
  const mes = new Intl.DateTimeFormat("es", { month: "long", year: "numeric", timeZone: timezone }).format(now);

  const db = getDb();
  const [fila] = await db
    .select({
      clientes: sql<number>`count(distinct ${schema.conversation.contactId})::int`,
      entrantes: sql<number>`count(*)::int`,
    })
    .from(schema.message)
    .innerJoin(schema.conversation, eq(schema.message.conversationId, schema.conversation.id))
    .where(
      scoped(
        schema.message.organizationId,
        organizationId,
        and(
          eq(schema.message.direction, "in"),
          gte(schema.message.createdAt, inicio),
          eq(schema.conversation.isTest, false),
          eq(schema.conversation.channel, "whatsapp")
        )
      )
    );

  const creds = await getCredentialsByOrg(organizationId);
  const base = {
    mes,
    diaDelMes,
    diasDelMes: dias,
    telefono: creds?.displayPhoneNumber ?? null,
    clientes: fila?.clientes ?? 0,
    entrantes: fila?.entrantes ?? 0,
  };
  if (!creds) {
    return { ...base, meta: { ok: false, error: "WhatsApp todavía no está conectado." } };
  }

  const desde = Math.floor(inicio.getTime() / 1000);
  const hasta = Math.floor(now.getTime() / 1000);
  const campo =
    `pricing_analytics.start(${desde}).end(${hasta}).granularity(DAILY)` +
    `.dimensions(["PRICING_CATEGORY","PRICING_TYPE","PHONE"])`;
  try {
    const res = await graphRequest<RespuestaPricing>(
      `${creds.wabaId}?fields=${encodeURIComponent(campo)}`,
      { token: creds.token }
    );
    const puntos = (res.pricing_analytics?.data ?? []).flatMap((d) => d.data_points ?? []);
    const resumen = resumirConsumo(puntos, creds.displayPhoneNumber);
    return {
      ...base,
      meta: {
        ok: true,
        ...resumen,
        proyeccion: proyectar(resumen.servicio, diaDelMes, dias),
        restantes: Math.max(0, GRATIS_AL_MES - resumen.servicio),
      },
    };
  } catch (e) {
    const error =
      e instanceof MetaApiError && e.isAuthError
        ? "Meta rechazó el permiso del número. Hay que reconectar WhatsApp."
        : "Meta no respondió. Intenta de nuevo en unos minutos.";
    return { ...base, meta: { ok: false, error } };
  }
}
