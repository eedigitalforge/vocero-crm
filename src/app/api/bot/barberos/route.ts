import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "@/lib/db";
import { apiError, parseBody } from "@/lib/api";
import { MAX_TARJETAS, barberoDeLaLista, textoTarjeta, tituloBoton } from "@/lib/tarjeta-barbero";
import { eligibleResources, findByRef, loadCatalog, offerableCatalog } from "@/server/agenda/catalog";
import { agendaEnabled } from "@/server/agenda/flag";
import { leerFoto, leerUbicacion } from "@/server/agenda/fotos";
import { requireBotKey, resolveInstanceOrg } from "@/server/bot/auth";
import { SendError, sendResourceCard, sendText } from "@/server/inbox/send";
import { VERTICAL } from "@/lib/vertical";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  conversationId: z.string().min(1),
  /** Si el cliente ya eligió qué quiere, solo los barberos que lo hacen. */
  servicio: z.string().max(200).optional().nullable(),
  /** Saludo que sale ANTES de las tarjetas (p. ej. «¡Hola de nuevo, Eldin!…»). */
  saludo: z.string().max(800).optional().nullable(),
});

/**
 * Kora — Nea le pide al CRM que le muestre los barberos al cliente: una
 * tarjeta por barbero con su foto (si tiene), dónde atiende y el botón «Elegir
 * a …». El botón vuelve como texto del cliente («Elegir a Carlos»).
 *
 * 200 { enviadas, barberos: [nombre], conFoto }
 * 404 sin_barberos · 409 ai_paused | window_closed · 502 error de Meta.
 * 409 ya_eligio (con `recurso` y `servicio`): lo último que se le mandó fue la
 * lista de servicios de un barbero y el cliente ya escogió uno de ella.
 */
export async function POST(req: Request) {
  const denied = requireBotKey(req);
  if (denied) return denied;

  const organizationId = await resolveInstanceOrg();
  if (!organizationId) return apiError(409, "no_org", "La instancia aún no tiene organización");
  if (!agendaEnabled()) return apiError(404, "sin_barberos", "Esta instancia no tiene agenda");

  const body = await parseBody(req, bodySchema);
  if (!body.ok) return body.response;
  const { conversationId, servicio, saludo } = body.data;

  const convs = await getDb()
    .select({ aiEnabled: schema.conversation.aiEnabled, handoffAt: schema.conversation.handoffAt })
    .from(schema.conversation)
    .where(and(eq(schema.conversation.organizationId, organizationId), eq(schema.conversation.id, conversationId)))
    .limit(1);
  const conv = convs[0];
  if (!conv) return apiError(404, "not_found", "Conversación no encontrada");
  if (!conv.aiEnabled || conv.handoffAt) {
    return apiError(409, "ai_paused", "La IA está en pausa en esta conversación");
  }

  const catalog = offerableCatalog(await loadCatalog(organizationId));

  // Kora: si el cliente acaba de escoger un servicio de la lista de UN
  // barbero, ya eligió con quién: las tarjetas otra vez son un retroceso.
  const ultimos = await getDb()
    .select({ text: schema.message.text, direction: schema.message.direction })
    .from(schema.message)
    .where(and(eq(schema.message.organizationId, organizationId), eq(schema.message.conversationId, conversationId)))
    .orderBy(desc(schema.message.createdAt))
    .limit(6);
  const ultimoIn = ultimos.find((m) => m.direction === "in");
  const ultimoOut = ultimos.find((m) => m.direction !== "in" && barberoDeLaLista(m.text));
  const idxIn = ultimoIn ? ultimos.indexOf(ultimoIn) : -1;
  const idxOut = ultimoOut ? ultimos.indexOf(ultimoOut) : -1;
  if (ultimoIn && ultimoOut && idxOut > idxIn) {
    const delBarbero = findByRef(catalog.resources, barberoDeLaLista(ultimoOut.text)!);
    const escogido = ultimoIn.text ? findByRef(catalog.services, ultimoIn.text) : null;
    if (delBarbero && escogido) {
      return Response.json(
        {
          error: { code: "ya_eligio", message: "El cliente ya eligió barbero y servicio" },
          recurso: delBarbero.name,
          servicio: escogido.name,
        },
        { status: 409 }
      );
    }
  }

  // Kora: con un solo barbero no hay nada que elegir (la barbería del tío):
  // ni tarjetas ni «¿con quién?». El agente sigue directo con él.
  if (catalog.resources.length === 1 || VERTICAL.seleccion === "automatica") {
    return Response.json(
      {
        error: { code: "un_solo_barbero", message: "El negocio tiene un solo barbero" },
        recurso: catalog.resources[0]?.name ?? null,
      },
      { status: 409 }
    );
  }

  const servicioPedido = servicio ? findByRef(catalog.services, servicio) : null;
  const barberos = (
    servicioPedido
      ? eligibleResources(catalog, servicioPedido)
      : [...catalog.resources].sort((a, b) => a.position - b.position || a.name.localeCompare(b.name))
  ).slice(0, MAX_TARJETAS);
  if (barberos.length === 0) {
    return apiError(404, "sin_barberos", "No hay barberos activos que mostrar");
  }

  if (saludo && saludo.trim()) {
    try {
      await sendText({ conversationId, organizationId, text: saludo.trim(), aiGenerated: true });
    } catch (err) {
      if (err instanceof SendError) {
        const status = err.code === "window_closed" || err.code === "sandbox_violation" ? 409 : 502;
        return apiError(status, err.code, err.message);
      }
      throw err;
    }
  }

  const enviados: string[] = [];
  let conFoto = 0;
  for (const b of barberos) {
    const [foto, donde] = await Promise.all([leerFoto(organizationId, b.id), leerUbicacion(organizationId, b.id)]);
    try {
      await sendResourceCard({
        conversationId,
        organizationId,
        body: textoTarjeta(b.name, donde.ubicacion),
        buttonId: `recurso:${b.id}`,
        buttonTitle: tituloBoton(b.name),
        photo: foto ? { data: foto.data, mimeType: foto.mimeType } : null,
      });
    } catch (err) {
      if (err instanceof SendError) {
        const status = err.code === "window_closed" || err.code === "sandbox_violation" ? 409 : 502;
        // Lo que ya salió, salió: se dice cuántas alcanzaron a llegar.
        return Response.json(
          { error: { code: err.code, message: err.message }, enviadas: enviados.length, barberos: enviados },
          { status }
        );
      }
      throw err;
    }
    enviados.push(b.name);
    if (foto) conFoto += 1;
  }

  return Response.json({ enviadas: enviados.length, barberos: enviados, conFoto });
}
