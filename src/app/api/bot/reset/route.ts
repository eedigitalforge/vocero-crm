import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "@/lib/db";
import { apiError, parseBody } from "@/lib/api";
import { requireBotKey, resolveInstanceOrg } from "@/server/bot/auth";
import { publish } from "@/server/events/bus";
import { moveLeadToStage } from "@/server/leads/stage-history";
import { upsertFicha } from "@/server/bot/ficha";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  conversationId: z.string().min(1),
  /** Kora: solo saca la pausa; el nombre, la ficha y la etapa se quedan. */
  suave: z.boolean().optional(),
});

/**
 * Reinicio de UNA conversación para la línea de pruebas del operador: IA
 * reactivada (sale del handoff) y lead de vuelta a la primera etapa. El
 * historial del inbox NO se borra: es auditoría. Lo invoca el cerebro externo
 * cuando un número de su allowlist manda `/reset`.
 */
export async function POST(req: Request) {
  const denied = requireBotKey(req);
  if (denied) return denied;

  const organizationId = await resolveInstanceOrg();
  if (!organizationId) {
    return apiError(409, "no_org", "La instancia aún no tiene organización");
  }

  const body = await parseBody(req, bodySchema);
  if (!body.ok) return body.response;

  const db = getDb();
  const rows = await db
    .select({
      id: schema.conversation.id,
      contactId: schema.conversation.contactId,
    })
    .from(schema.conversation)
    .where(
      and(
        eq(schema.conversation.organizationId, organizationId),
        eq(schema.conversation.id, body.data.conversationId)
      )
    )
    .limit(1);
  const conv = rows[0];
  if (!conv) return apiError(404, "not_found", "Conversación no encontrada");

  await db
    .update(schema.conversation)
    .set({
      aiEnabled: true,
      handoffAt: null,
      handoffReason: null,
      updatedAt: new Date(),
    })
    .where(eq(schema.conversation.id, conv.id));

  // Kora (31 dic): el reinicio de clientes reales. Su nombre, su cita y su
  // avance no son basura de una prueba.
  if (body.data.suave) {
    publish(organizationId, {
      type: "conversation.updated",
      data: { conversation: { id: conv.id } },
    });
    return Response.json({ ok: true });
  }

  // Kora: el reinicio de pruebas también olvida QUIÉN es. El nombre que el
  // cliente dio vuelve a ser provisional (su número) y con nameSource «perfil»
  // el siguiente mensaje lo reemplaza por el de su perfil de WhatsApp; la
  // ficha pierde el nombre y las notas. Así el agente tiene que volver a
  // pedirlos. Best-effort: si algo falla, el reset sigue valiendo.
  try {
    const c = await db
      .select({ phone: schema.contact.phone })
      .from(schema.contact)
      .where(
        and(
          eq(schema.contact.organizationId, organizationId),
          eq(schema.contact.id, conv.contactId)
        )
      )
      .limit(1);
    await db
      .update(schema.contact)
      .set({
        name: c[0]?.phone ? `+${c[0].phone}` : "Cliente",
        nameSource: "perfil",
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(schema.contact.organizationId, organizationId),
          eq(schema.contact.id, conv.contactId)
        )
      );
    await upsertFicha({
      organizationId,
      contactId: conv.contactId,
      ficha: { nombre: null, notas: null },
    });
  } catch (err) {
    console.warn(`[bot/reset] olvidar el nombre falló: ${err}`);
  }

  // Etapa al inicio del funnel (best-effort: sin etapas no revienta el reset).
  try {
    const stages = await db
      .select()
      .from(schema.pipelineStage)
      .where(eq(schema.pipelineStage.organizationId, organizationId));
    const first = [...stages].sort((a, b) => a.position - b.position)[0];
    const leadRows = await db
      .select({ id: schema.lead.id })
      .from(schema.lead)
      .where(
        and(
          eq(schema.lead.organizationId, organizationId),
          eq(schema.lead.contactId, conv.contactId)
        )
      )
      .limit(1);
    if (first && leadRows[0]) {
      // Por la puerta única: devolver la conversación de pruebas al inicio
      // también es un movimiento, y la bitácora tiene que poder explicar por
      // qué un lead retrocedió de etapa.
      await moveLeadToStage({
        organizationId,
        leadId: leadRows[0].id,
        toStageId: first.id,
        source: "sistema",
      });
    }
  } catch (err) {
    console.warn(`[bot/reset] reinicio de etapa falló: ${err}`);
  }

  publish(organizationId, {
    type: "conversation.updated",
    data: { conversation: { id: conv.id } },
  });
  return Response.json({ ok: true });
}
