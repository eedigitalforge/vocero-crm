import { z } from "zod";
import { leerUbicacion } from "@/server/agenda/fotos";
import { apiError, parseBody } from "@/lib/api";
import { requireBotKey, resolveInstanceOrg } from "@/server/bot/auth";
import { agendaDisabledResponse, agendaEnabled } from "@/server/agenda/flag";
import {
  cancelForConversation,
  createSessionBooking,
  rescheduleForConversation,
} from "@/server/agenda/service";
import { bookingErrorResponse, bookingPayload } from "@/server/agenda/http";
import { VERTICAL } from "@/lib/vertical";
import { candadoDelContacto, contactoDe, exigirSinCita, paginaGuarda } from "@/server/agenda/enlaces";

export const dynamic = "force-dynamic";

/**
 * 015 — Reservar y mover citas, para quien conduce la conversación.
 *
 * CONTRATO: crear responde **201**, mover responde **200**. No es purismo: en
 * un sistema real un cliente que validaba `status === 200` dejó a TODOS los
 * leads sin poder agendar durante horas, y los mocks no lo detectaron porque
 * respondían 200. Si escribes un cliente, acepta 2xx.
 *
 * Y el sobre del error va ANIDADO (`{"error":{"code":…}}`) con `slots` como
 * hermano: un mock con la forma plana escondió el camino de re-oferta durante
 * semanas en ese mismo sistema.
 *
 * 200 — El cuerpo sigue siendo `{conversationId, startUtc}`: con quién y qué
 * salen de la OFERTA registrada (se reserva lo que se ofreció, con quien se
 * ofreció). La respuesta suma `service`, `resource`, `resourceLabel` e
 * `instructions` en la agenda por recurso; en un negocio PRESENCIAL no lleva
 * `meetingLink` y `linkPending` es false (`VERTICAL.cita.presencial`).
 */

const createSchema = z.object({
  conversationId: z.string().min(1),
  startUtc: z.string().min(1),
  notes: z.string().nullish(),
});

const rescheduleSchema = z.object({
  conversationId: z.string().min(1),
  startUtc: z.string().min(1),
});

export async function POST(req: Request) {
  const gate = await guard(req);
  if ("response" in gate) return gate.response;

  const body = await parseBody(req, createSchema);
  if (!body.ok) return body.response;

  try {
    const result = await createSessionBooking({
      organizationId: gate.organizationId,
      conversationId: body.data.conversationId,
      startUtc: body.data.startUtc,
      notes: body.data.notes ?? null,
      source: "ai",
      // La regla innegociable: el agente solo reserva lo que ya ofreció.
      requireOffer: true,
      // Kora: con la página guardando citas, el chat y la página hacen la
      // misma fila — una sola cita por persona, entre por donde entre.
      enTransaccion: paginaGuarda()
        ? {
            antes: async (tx) => {
              const contactId = await contactoDe(tx, body.data.conversationId);
              if (!contactId) return;
              await candadoDelContacto(tx, gate.organizationId, contactId);
              await exigirSinCita(tx, gate.organizationId, contactId, new Date());
            },
          }
        : undefined,
    });
    return Response.json(
      await conUbicacion(gate.organizationId, result, bookingPayload(result, { presencial: VERTICAL.cita.presencial })),
      { status: 201 }
    );
  } catch (err) {
    return bookingErrorResponse(err);
  }
}

export async function PATCH(req: Request) {
  const gate = await guard(req);
  if ("response" in gate) return gate.response;

  const body = await parseBody(req, rescheduleSchema);
  if (!body.ok) return body.response;

  try {
    const result = await rescheduleForConversation({
      organizationId: gate.organizationId,
      conversationId: body.data.conversationId,
      startUtc: body.data.startUtc,
    });
    // 200 y no 201: mover una cita no crea un recurso nuevo.
    return Response.json(
      await conUbicacion(gate.organizationId, result, bookingPayload(result, { presencial: VERTICAL.cita.presencial }))
    );
  } catch (err) {
    return bookingErrorResponse(err);
  }
}

/* Kora: el agente SÍ cancela, pero solo la próxima cita del cliente y solo
 * con su confirmación explícita (`confirmacion`, lo que el cliente escribió).
 * La IA sigue activa: cancelar no es motivo para pasarle el chat a nadie. */
const cancelSchema = z.object({
  conversationId: z.string().min(1),
  confirmacion: z.string().trim().min(1),
});

export async function DELETE(req: Request) {
  const gate = await guard(req);
  if ("response" in gate) return gate.response;

  const body = await parseBody(req, cancelSchema);
  if (!body.ok) return body.response;

  try {
    const result = await cancelForConversation({
      organizationId: gate.organizationId,
      conversationId: body.data.conversationId,
    });
    return Response.json({ ok: true, ...result });
  } catch (err) {
    return bookingErrorResponse(err);
  }
}

type Gate = { organizationId: string } | { response: Response };

async function guard(req: Request): Promise<Gate> {
  if (!agendaEnabled()) return { response: agendaDisabledResponse() };
  const denied = requireBotKey(req);
  if (denied) return { response: denied };
  const organizationId = await resolveInstanceOrg();
  if (!organizationId) {
    return {
      response: apiError(409, "no_org", "La instancia aún no tiene organización"),
    };
  }
  return { organizationId };
}


/**
 * Kora — Dónde atiende el barbero de la cita (texto y Google Maps), para que
 * la confirmación se lo diga al cliente. Sin ubicación guardada, no viaja.
 */
async function conUbicacion<T extends object>(
  organizationId: string,
  result: { resource?: { id: string } | null },
  payload: T
): Promise<T & { location?: { ubicacion: string | null; mapsUrl: string | null } }> {
  if (!result.resource) return payload;
  const u = await leerUbicacion(organizationId, result.resource.id);
  return u.ubicacion || u.mapsUrl ? { ...payload, location: u } : payload;
}
