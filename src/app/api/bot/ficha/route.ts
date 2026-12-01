import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "@/lib/db";
import { apiError, parseBody } from "@/lib/api";
import { requireBotKey, resolveInstanceOrg } from "@/server/bot/auth";
import { upsertFicha } from "@/server/bot/ficha";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  conversationId: z.string().min(1),
  // Objeto libre a propósito: las claves las define el negocio, y el servidor
  // tolera el drift del LLM en vez de castigarlo con un 422 (ver server/bot/ficha).
  ficha: z.record(z.unknown()),
});

/**
 * Ficha de calificación del lead, escrita por un cerebro externo.
 * Merge campo a campo contra lo que ya había; `null` explícito borra la clave.
 * Devuelve la ficha COMPLETA resultante, no solo el parche, para que el bot no
 * tenga que llevar su propia copia sincronizada.
 */
export async function PUT(req: Request) {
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
    .select({ contactId: schema.conversation.contactId })
    .from(schema.conversation)
    .where(
      and(
        eq(schema.conversation.organizationId, organizationId),
        eq(schema.conversation.id, body.data.conversationId)
      )
    )
    .limit(1);
  if (!rows[0]) return apiError(404, "not_found", "Conversación no encontrada");

  const result = await upsertFicha({
    organizationId,
    contactId: rows[0].contactId,
    ficha: body.data.ficha,
  });
  if (!result) return apiError(404, "not_found", "Contacto no encontrado");

  // Kora: el nombre y apellido que el cliente le dio al agente pasa a ser el
  // nombre del contacto, el que se ve en la agenda y en la bandeja. Se marca
  // «manual» para que el nombre del perfil de WhatsApp no lo pise después.
  const nombre = nombreDeFicha(body.data.ficha);
  if (nombre) {
    await db
      .update(schema.contact)
      .set({ name: nombre, nameSource: "manual", updatedAt: new Date() })
      .where(
        and(
          eq(schema.contact.organizationId, organizationId),
          eq(schema.contact.id, rows[0].contactId)
        )
      );
  }
  return Response.json(result);
}

/** El nombre del cliente si la ficha lo trae como texto razonable, o null. */
function nombreDeFicha(ficha: Record<string, unknown>): string | null {
  const raw = ficha.nombre;
  if (typeof raw !== "string") return null;
  const nombre = raw.replace(/\s+/g, " ").trim();
  if (nombre.length < 2 || nombre.length > 120) return null;
  return nombre;
}
