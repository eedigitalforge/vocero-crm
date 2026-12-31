import { z } from "zod";
import { apiError, parseBody } from "@/lib/api";
import { ahoritaEncendido } from "@/server/agenda/ahorita";
import { agendaDisabledResponse, agendaEnabled } from "@/server/agenda/flag";
import { apuntarLlegada, quitarLlegada } from "@/server/agenda/llegadas";
import { requireBotKey, resolveInstanceOrg } from "@/server/bot/auth";

export const dynamic = "force-dynamic";

const HHMM = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional().nullable();

async function organizacion(req: Request) {
  const denied = requireBotKey(req);
  if (denied) return { response: denied } as const;
  if (!agendaEnabled()) return { response: agendaDisabledResponse() } as const;
  if (!ahoritaEncendido()) {
    return { response: apiError(404, "no_activado", "Apuntar a quien entra sin cita está apagado") } as const;
  }
  const organizationId = await resolveInstanceOrg();
  if (!organizationId) return { response: apiError(409, "no_org", "La instancia aún no tiene organización") } as const;
  return { organizationId } as const;
}

/**
 * Kora — modo dueño: «entró alguien, corte más barba».
 * POST { servicio, hora?, nombre? } → 201 { llegada, choca }
 *   422 falta_servicio | servicio_desconocido (con `servicios`) | hora_invalida
 *   409 ya_hay_cita (con `cita`): a esa hora exacta ya hay alguien.
 */
export async function POST(req: Request) {
  const o = await organizacion(req);
  if ("response" in o) return o.response;
  const body = await parseBody(
    req,
    z.object({
      servicio: z.string().max(200).optional().nullable(),
      hora: HHMM,
      nombre: z.string().max(200).optional().nullable(),
    })
  );
  if (!body.ok) return body.response;
  const r = await apuntarLlegada({ organizationId: o.organizationId!, ...body.data });
  if (!r.ok) {
    return Response.json(
      {
        error: { code: r.code, message: r.message },
        ...(r.servicios ? { servicios: r.servicios } : {}),
        ...(r.cita ? { cita: r.cita } : {}),
      },
      { status: r.status }
    );
  }
  return Response.json({ llegada: r.llegada, choca: r.choca }, { status: 201 });
}

/** DELETE { hora? } → 200 { quitada: {hora, servicio, nombre} | null } */
export async function DELETE(req: Request) {
  const o = await organizacion(req);
  if ("response" in o) return o.response;
  const body = await parseBody(req, z.object({ hora: HHMM }));
  if (!body.ok) return body.response;
  return Response.json({
    quitada: await quitarLlegada({ organizationId: o.organizationId!, hora: body.data.hora }),
  });
}
