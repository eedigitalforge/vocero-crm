import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { apiError, parseBody } from "@/lib/api";
import { getDb, schema } from "@/lib/db";
import { conSaludo } from "@/lib/tarjeta-barbero";
import { durationLabel, loadCatalog, offerableCatalog, priceLabel } from "@/server/agenda/catalog";
import { crearEnlace, paginaGuarda, proximaCita } from "@/server/agenda/enlaces";
import { requireBotKey, resolveInstanceOrg } from "@/server/bot/auth";
import { getBranding } from "@/server/branding";
import { SendError, sendLinkButton } from "@/server/inbox/send";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  conversationId: z.string().min(1),
  /** Saludo que va arriba, en el mismo mensaje. */
  saludo: z.string().max(700).optional().nullable(),
  /** Preguntó qué servicios hay o cuánto cuestan: van en el mismo mensaje. */
  precios: z.boolean().optional(),
});

/** WhatsApp corta el cuerpo de un mensaje con botón en 1024. */
const MAX_CUERPO = 1024;

/** «*Corte* · Q35 · 35 min», uno por línea, los que quepan en `max`. */
async function serviciosConPrecio(organizationId: string, max: number): Promise<string> {
  const [{ services }, { currency }] = await Promise.all([
    loadCatalog(organizationId).then(offerableCatalog),
    getBranding(organizationId),
  ]);
  let texto = "Nuestros servicios 💈\n";
  for (const s of [...services].sort((a, b) => a.position - b.position || a.name.localeCompare(b.name))) {
    const precio = priceLabel(s.priceCents, currency)?.replace(/^GTQ\s*/, "Q");
    const linea = `\n${[`*${s.name.trim()}*`, precio, durationLabel(s.durationMinutes)].filter(Boolean).join(" · ")}`;
    if (texto.length + linea.length > max) break;
    texto += linea;
  }
  return services.length ? texto : "";
}

const TEXTO_ENLACE =
  "Elige aquí el servicio, el día y la hora que te sirvan. Si prefieres, escríbeme y la agendamos por este chat.";

/**
 * Kora — Manda el botón «Agendar cita» con el enlace personal del cliente.
 * 201 { texto } (lo que recibió, sin la dirección) · 404 pagina_apagada | not_found
 * 409 ai_paused | window_closed | ya_tiene_cita (con `cita`)
 */
export async function POST(req: Request) {
  const denied = requireBotKey(req);
  if (denied) return denied;
  const organizationId = await resolveInstanceOrg();
  if (!organizationId) return apiError(409, "no_org", "La instancia aún no tiene organización");
  if (!paginaGuarda()) return apiError(404, "pagina_apagada", "La página no guarda citas");
  const body = await parseBody(req, bodySchema);
  if (!body.ok) return body.response;

  const [conv] = await getDb()
    .select()
    .from(schema.conversation)
    .where(
      and(
        eq(schema.conversation.organizationId, organizationId),
        eq(schema.conversation.id, body.data.conversationId)
      )
    )
    .limit(1);
  if (!conv) return apiError(404, "not_found", "Conversación no encontrada");
  if (!conv.aiEnabled || conv.handoffAt) {
    return apiError(409, "ai_paused", "La IA está en pausa en esta conversación");
  }
  if (!conv.lastInboundAt) return apiError(409, "window_closed", "El cliente todavía no ha escrito");
  const cita = await proximaCita(organizationId, conv.contactId);
  if (cita) {
    return Response.json(
      { error: { code: "ya_tiene_cita", message: "Ya tiene una cita por delante" }, cita: { servicio: cita.servicio, texto: cita.texto } },
      { status: 409 }
    );
  }

  const saludo = (body.data.saludo ?? "").trim();
  const lista = body.data.precios
    ? await serviciosConPrecio(organizationId, MAX_CUERPO - TEXTO_ENLACE.length - saludo.length - 4)
    : "";
  const texto = conSaludo(saludo, conSaludo(lista, TEXTO_ENLACE)).slice(0, MAX_CUERPO);
  try {
    const url = await crearEnlace({
      organizationId,
      conversationId: conv.id,
      ultimoMensaje: conv.lastInboundAt,
    });
    await sendLinkButton({ organizationId, conversationId: conv.id, body: texto, buttonText: "Agendar cita", url });
  } catch (err) {
    if (err instanceof SendError) {
      const status = err.code === "window_closed" || err.code === "sandbox_violation" ? 409 : 502;
      return apiError(status, err.code, err.message);
    }
    throw err;
  }
  return Response.json({ texto }, { status: 201 });
}
