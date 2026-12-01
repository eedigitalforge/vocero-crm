import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "@/lib/db";
import { apiError, parseBody } from "@/lib/api";
import {
  MAX_FILAS,
  conSaludo,
  detalleFila,
  textoServicios,
  tituloFila,
  type ServicioLista,
} from "@/lib/tarjeta-barbero";
import {
  durationLabel,
  findByRef,
  loadCatalog,
  offerableCatalog,
  offersService,
  priceLabel,
} from "@/server/agenda/catalog";
import { agendaEnabled } from "@/server/agenda/flag";
import { requireBotKey, resolveInstanceOrg } from "@/server/bot/auth";
import { getBranding } from "@/server/branding";
import { SendError, sendServiceList } from "@/server/inbox/send";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  conversationId: z.string().min(1),
  /**
   * El barbero que eligió el cliente (nombre o id). Sin él, es el menú de un
   * cliente NUEVO: todos los servicios, sin precios.
   */
  recurso: z.string().max(200).optional().nullable(),
  /** Saludo que va arriba, en el mismo mensaje (llega antes que la lista). */
  saludo: z.string().max(800).optional().nullable(),
});

/**
 * Kora — Lista de servicios por WhatsApp (mensaje de lista con botón «Ver
 * servicios»; la fila tocada vuelve como texto del cliente).
 *
 * - Sin `recurso`: el menú para elegir qué se va a hacer, con precio y lo que incluye.
 * - Con `recurso`: los servicios de ese barbero con precio, duración y lo que
 *   incluye cada uno.
 *
 * 200 { servicios: [nombre], barbero|null }
 * 404 sin_barbero (con recursos_validos) | sin_servicios · 409 ai_paused | window_closed
 * | ya_escogio (con `servicio`: lo último que escribió ya es un servicio).
 */
export async function POST(req: Request) {
  const denied = requireBotKey(req);
  if (denied) return denied;

  const organizationId = await resolveInstanceOrg();
  if (!organizationId) return apiError(409, "no_org", "La instancia aún no tiene organización");
  if (!agendaEnabled()) return apiError(404, "sin_servicios", "Esta instancia no tiene agenda");

  const body = await parseBody(req, bodySchema);
  if (!body.ok) return body.response;
  const { conversationId, saludo } = body.data;
  const recurso = (body.data.recurso ?? "").trim();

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
  const barbero = recurso ? findByRef(catalog.resources, recurso.replace(/^elegir a\s+/i, "")) : null;
  if (recurso && !barbero) {
    return Response.json(
      {
        error: { code: "sin_barbero", message: "No encontré a ese barbero" },
        recursos_validos: catalog.resources.map((r) => r.name),
      },
      { status: 404 }
    );
  }

  // El menú se manda UNA vez: si lo último que escribió (o tocó) el cliente
  // ya es un servicio, escogió — se le dice a Nea en vez de repetirle la lista.
  if (!barbero) {
    const ultimos = await getDb()
      .select({ text: schema.message.text })
      .from(schema.message)
      .where(
        and(
          eq(schema.message.organizationId, organizationId),
          eq(schema.message.conversationId, conversationId),
          eq(schema.message.direction, "in")
        )
      )
      .orderBy(desc(schema.message.createdAt))
      .limit(1);
    const escogido = ultimos[0]?.text ? findByRef(catalog.services, ultimos[0].text) : null;
    if (escogido) {
      return Response.json(
        { error: { code: "ya_escogio", message: "El cliente ya escogió un servicio" }, servicio: escogido.name },
        { status: 409 }
      );
    }
  }

  const { currency } = await getBranding(organizationId);
  const servicios: ServicioLista[] = catalog.services
    .filter((s) => !barbero || offersService(barbero, s))
    .sort((a, b) => a.position - b.position || a.name.localeCompare(b.name))
    .slice(0, MAX_FILAS)
    .map((s) => ({
      id: s.id,
      nombre: s.name,
      // Kora: siempre con precio, también en el menú del cliente nuevo.
      precio: priceLabel(s.priceCents, currency),
      duracion: durationLabel(s.durationMinutes),
      incluye: s.description,
    }));
  if (servicios.length === 0) {
    return apiError(404, "sin_servicios", "No hay servicios activos que mostrar");
  }

  try {
    await sendServiceList({
      conversationId,
      organizationId,
      body: conSaludo(saludo, textoServicios(barbero?.name ?? null, servicios)),
      buttonText: "Ver servicios",
      sectionTitle: "Servicios",
      rows: servicios.map((s) => ({ id: `servicio:${s.id}`, title: tituloFila(s.nombre), description: detalleFila(s) })),
    });
  } catch (err) {
    if (err instanceof SendError) {
      const status = err.code === "window_closed" || err.code === "sandbox_violation" ? 409 : 502;
      return apiError(status, err.code, err.message);
    }
    throw err;
  }
  return Response.json({ servicios: servicios.map((s) => s.nombre), barbero: barbero?.name ?? null });
}
