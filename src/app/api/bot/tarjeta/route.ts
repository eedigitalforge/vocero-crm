import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { apiError, parseBody } from "@/lib/api";
import { getDb, schema } from "@/lib/db";
import { paginaGuarda, proximaCita } from "@/server/agenda/enlaces";
import { leerUbicacion } from "@/server/agenda/fotos";
import { diaTexto, horaTexto } from "@/server/agenda/pagina-publica";
import { getSettings } from "@/server/agenda/settings";
import { tarjetaDeCita } from "@/server/agenda/tarjeta-cita";
import { requireBotKey, resolveInstanceOrg } from "@/server/bot/auth";
import { SendError, sendMediaMessage } from "@/server/inbox/send";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  conversationId: z.string().min(1),
  /** Cita hecha por el chat: el texto que va debajo de la imagen (un solo mensaje). */
  pie: z.string().trim().max(4000).optional().nullable(),
});

/** WhatsApp corta el pie de una imagen en 1024. */
const MAX_PIE = 1024;

const PIE = "¡Te esperamos! Si necesitas moverla o cancelarla, escríbenos por aquí.";
const REVISO = "Revisó los datos de su cita";

/**
 * Kora — El cliente tocó «Sí, así está bien»: se anota en la cita y le llega su
 * tarjeta. Con `pie`, es la de una cita hecha por el chat: ya dijo que sí ahí.
 * 200 { texto } (el pie de la imagen) · 404 pagina_apagada | sin_cita
 * · 409 ai_paused | window_closed · 502 no se pudo generar o mandar.
 */
export async function POST(req: Request) {
  const denied = requireBotKey(req);
  if (denied) return denied;
  const organizationId = await resolveInstanceOrg();
  if (!organizationId) return apiError(409, "no_org", "La instancia aún no tiene organización");
  if (!paginaGuarda()) return apiError(404, "pagina_apagada", "La página no guarda citas");
  const body = await parseBody(req, bodySchema);
  if (!body.ok) return body.response;

  const [fila] = await getDb()
    .select({ conv: schema.conversation, nombre: schema.contact.name })
    .from(schema.conversation)
    .innerJoin(schema.contact, eq(schema.conversation.contactId, schema.contact.id))
    .where(
      and(
        eq(schema.conversation.organizationId, organizationId),
        eq(schema.conversation.id, body.data.conversationId)
      )
    )
    .limit(1);
  if (!fila) return apiError(404, "not_found", "Conversación no encontrada");
  if (!fila.conv.aiEnabled || fila.conv.handoffAt) {
    return apiError(409, "ai_paused", "La IA está en pausa en esta conversación");
  }
  const cita = await proximaCita(organizationId, fila.conv.contactId);
  if (!cita) return apiError(404, "sin_cita", "No tiene cita por delante");

  const pie = body.data.pie?.slice(0, MAX_PIE) || PIE;
  if (!body.data.pie && !cita.notes?.includes(REVISO)) {
    await getDb()
      .update(schema.booking)
      .set({ notes: [cita.notes, REVISO].filter(Boolean).join(" · "), updatedAt: new Date() })
      .where(and(eq(schema.booking.organizationId, organizationId), eq(schema.booking.id, cita.id)));
  }

  try {
    const { timezone } = await getSettings(organizationId);
    const lugar = cita.resourceId ? (await leerUbicacion(organizationId, cita.resourceId)).ubicacion : null;
    const dia = diaTexto(cita.fecha, timezone);
    const data = await tarjetaDeCita({
      hora: horaTexto(cita.hora),
      fecha: dia.charAt(0).toUpperCase() + dia.slice(1),
      nombre: fila.nombre ?? "",
      servicio: cita.servicio,
      precio: cita.precio,
      lugar,
    });
    await sendMediaMessage({
      organizationId,
      conversationId: fila.conv.id,
      file: { data, mimeType: "image/png", fileName: "cita.png" },
      caption: pie,
      aiGenerated: true,
    });
  } catch (err) {
    if (err instanceof SendError && (err.code === "window_closed" || err.code === "sandbox_violation")) {
      return apiError(409, err.code, err.message);
    }
    console.error("[tarjeta] no salió la tarjeta de la cita:", err);
    return apiError(502, "tarjeta_fallo", "No se pudo mandar la tarjeta");
  }
  return Response.json({ texto: pie });
}
