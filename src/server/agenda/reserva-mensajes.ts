import { and, eq } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { scoped } from "@/lib/db/tenant";
import { leerUbicacion } from "@/server/agenda/fotos";
import { loadCatalog } from "@/server/agenda/catalog";
import type { CitaPublica } from "@/server/agenda/enlaces";
import { findContactByIdentity } from "@/server/inbox/identity";
import { SendError, sendResourceCard, sendText } from "@/server/inbox/send";

/**
 * Kora — Lo que se escribe por WhatsApp cuando una cita entra por la página:
 * la confirmación al cliente y el aviso al dueño. Van DESPUÉS de guardar la
 * cita y ninguno la puede deshacer.
 */

/**
 * El agente reconoce este botón por su texto (`cita_pagina.py` en Nea). Eldin
 * (31 dic): «confirmar», recién apartada, sonaba a recordatorio de que ya viene.
 */
export const BOTON_ASI_ESTA_BIEN = "Sí, así está bien";

/**
 * PURA. Dice «quedó agendada»: con esas palabras el agente sabe que ese pedido
 * terminó, igual que con su propio «quedó confirmada».
 */
export function textoReservada(input: {
  nombre: string;
  cita: CitaPublica;
  ubicacion?: { ubicacion: string | null; mapsUrl: string | null } | null;
  indicaciones?: string | null;
  avisoDePrueba?: string | null;
}): string {
  const { cita, ubicacion } = input;
  const primero = input.nombre.split(" ")[0];
  const datos = [cita.servicio, cita.precio, cita.duracion].filter(Boolean).join(" · ");
  const lugar = [ubicacion?.ubicacion ? `📍 ${ubicacion.ubicacion}` : null, ubicacion?.mapsUrl]
    .filter(Boolean)
    .join("\n");
  return [
    `Listo, ${primero}. Tu cita quedó agendada para el ${cita.texto}`,
    [`✂️ ${datos}`, lugar].filter(Boolean).join("\n"),
    input.indicaciones ? `Antes de tu cita: ${input.indicaciones}` : null,
    input.avisoDePrueba,
    "¿Así está bien tu cita? Toca el botón y te mando tu tarjeta. Si quieres cambiar algo, escríbeme.",
  ]
    .filter(Boolean)
    .join("\n\n")
    .slice(0, 1024);
}

/**
 * PURA: mientras las instrucciones del agente digan que el número es de
 * prueba, la confirmación también (misma regla que `aviso_de_prueba` en Nea).
 */
export function avisoDePrueba(instrucciones: string | null | undefined): string | null {
  const plano = (instrucciones ?? "").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
  if (!/\bnumero es de prueba\b/.test(plano)) return null;
  const oficial = /\+502 ?\d{4} ?\d{4}/.exec(instrucciones ?? "");
  return `Recuerda: esta cita es de prueba.${oficial ? ` Para una cita real escribe al ${oficial[0]}.` : ""}`;
}

/** Arma la confirmación con el lugar, las indicaciones y el aviso de prueba del negocio. */
export async function armarConfirmacion(
  organizationId: string,
  cita: CitaPublica,
  nombre: string
): Promise<string> {
  const catalog = await loadCatalog(organizationId);
  const service = catalog.services.find((s) => s.name === cita.servicio);
  const activos = catalog.resources.filter((r) => r.active);
  const [perfil] = await getDb()
    .select({ instructions: schema.agentProfile.instructions })
    .from(schema.agentProfile)
    .where(eq(schema.agentProfile.organizationId, organizationId))
    .limit(1);
  return textoReservada({
    nombre,
    cita,
    // Con una sola persona atendiendo se sabe dónde es ANTES de guardar.
    ubicacion: activos.length === 1 ? await leerUbicacion(organizationId, activos[0]!.id) : null,
    indicaciones: service?.instructions?.trim() || null,
    avisoDePrueba: avisoDePrueba(perfil?.instructions),
  });
}

/** Un intento más si Meta no estaba: es el único mensaje que le queda al cliente. */
export async function mandarConfirmacion(input: {
  organizationId: string;
  conversationId: string;
  bookingId: string;
  mensaje: string;
  esperaMs?: number;
}): Promise<boolean> {
  for (let intento = 0; intento < 2; intento++) {
    try {
      await sendResourceCard({
        organizationId: input.organizationId,
        conversationId: input.conversationId,
        body: input.mensaje,
        buttonId: `cita-revisada:${input.bookingId}`,
        buttonTitle: BOTON_ASI_ESTA_BIEN,
        photo: null,
      });
      return true;
    } catch (err) {
      const reintentar = err instanceof SendError && err.code === "meta_unavailable" && intento === 0;
      if (!reintentar) {
        console.error(`[reserva-pagina] la cita ${input.bookingId} quedó guardada, pero no salió la confirmación: ${err}`);
        return false;
      }
      await new Promise((r) => setTimeout(r, input.esperaMs ?? 3000));
    }
  }
  return false;
}

/**
 * El aviso al dueño, solo si `PAGINA_AVISO_WA` dice quién es y su ventana de
 * 24 h está abierta (fuera de ella WhatsApp no deja escribirle gratis).
 */
export async function avisarAlDueno(input: {
  organizationId: string;
  cita: CitaPublica;
  nombre: string;
}): Promise<boolean> {
  const numero = (process.env.PAGINA_AVISO_WA ?? "").replace(/\D/g, "");
  if (!numero) return false;
  try {
    const contacto = await findContactByIdentity(input.organizationId, numero);
    if (!contacto) return false;
    const [conv] = await getDb()
      .select({ id: schema.conversation.id })
      .from(schema.conversation)
      .where(
        scoped(
          schema.conversation.organizationId,
          input.organizationId,
          and(eq(schema.conversation.contactId, contacto.id), eq(schema.conversation.isTest, false))
        )
      )
      .limit(1);
    if (!conv) return false;
    await sendText({
      organizationId: input.organizationId,
      conversationId: conv.id,
      text: `📅 *Nueva cita* (desde la página)\n${input.nombre}: ${input.cita.servicio}, ${input.cita.texto}`,
      aiGenerated: true,
    });
    return true;
  } catch (err) {
    console.warn(`[reserva-pagina] no pude avisar al dueño: ${err}`);
    return false;
  }
}
