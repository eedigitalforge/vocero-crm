import { z } from "zod";
import { apiError, parseBody } from "@/lib/api";
import { addDaysISO, todayInTz, zonedWallClockToUtc } from "@/lib/time/slots";
import { findByRef, loadCatalog } from "@/server/agenda/catalog";
import { agendaDisabledResponse, agendaEnabled } from "@/server/agenda/flag";
import { bookingErrorResponse } from "@/server/agenda/http";
import { listBookingsInRange } from "@/server/agenda/queries";
import { cancelBooking, createBlock } from "@/server/agenda/service";
import { getSettings } from "@/server/agenda/settings";
import { requireBotKey, resolveInstanceOrg } from "@/server/bot/auth";

export const dynamic = "force-dynamic";

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

const bodySchema = z.object({
  fecha: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  /** Sin desde/hasta = el día entero. */
  desde: z.string().regex(HHMM).optional().nullable(),
  hasta: z.string().regex(/^(([01]\d|2[0-3]):[0-5]\d|24:00)$/).optional().nullable(),
  /** El barbero (nombre o id). Sin él, se bloquea a TODOS. */
  recurso: z.string().max(200).optional().nullable(),
  motivo: z.string().max(200).optional().nullable(),
});

const minutos = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number) as [number, number];
  return h * 60 + m;
};

type Pedido = z.infer<typeof bodySchema>;

/** Tramo pedido → instante UTC de inicio, duración y fin; o el error. */
function tramo(p: Pedido, tz: string, hoy: string) {
  const desde = p.desde || "00:00";
  const hasta = p.hasta || "24:00";
  const dur = minutos(hasta) - minutos(desde);
  if (dur <= 0) return { error: "«hasta» tiene que ser después de «desde»" } as const;
  if (p.fecha < hoy) return { error: "esa fecha ya pasó" } as const;
  const inicio = zonedWallClockToUtc(p.fecha, desde, tz);
  if (!inicio) return { error: "fecha u hora inválida" } as const;
  return { desde, hasta, dur, inicio, fin: new Date(inicio.getTime() + dur * 60_000) } as const;
}

async function contexto(req: Request) {
  const denied = requireBotKey(req);
  if (denied) return { response: denied } as const;
  if (!agendaEnabled()) return { response: agendaDisabledResponse() } as const;
  const organizationId = await resolveInstanceOrg();
  if (!organizationId) {
    return { response: apiError(409, "no_org", "La instancia aún no tiene organización") } as const;
  }
  const body = await parseBody(req, bodySchema);
  if (!body.ok) return { response: body.response } as const;
  const settings = await getSettings(organizationId);
  const hoy = todayInTz(new Date(), settings.timezone);
  const t = tramo(body.data, settings.timezone, hoy);
  if ("error" in t) return { response: apiError(422, "tramo_invalido", t.error!) } as const;
  let recurso: { id: string; name: string } | null = null;
  if (body.data.recurso && body.data.recurso.trim()) {
    const catalog = await loadCatalog(organizationId);
    const r = findByRef(catalog.resources, body.data.recurso.trim());
    if (!r) {
      return {
        response: Response.json(
          {
            error: { code: "sin_barbero", message: "No encontré a ese barbero" },
            recursos_validos: catalog.resources.map((x) => x.name),
          },
          { status: 404 }
        ),
      } as const;
    }
    recurso = { id: r.id, name: r.name };
  }
  return { organizationId, settings, pedido: body.data, t, recurso } as const;
}

/** Lo que ya hay en el tramo (para el recurso pedido, o de todos). */
async function delTramo(
  organizationId: string,
  settings: Awaited<ReturnType<typeof getSettings>>,
  fecha: string,
  inicio: Date,
  fin: Date,
  recursoId: string | null
) {
  const { bookings } = await listBookingsInRange(
    organizationId,
    { from: fecha, to: addDaysISO(fecha, 0) },
    settings
  );
  return bookings.filter((b) => {
    if (b.status === "cancelada") return false;
    const ini = Date.parse(b.scheduledAtUtc);
    const end = ini + b.durationMinutes * 60_000;
    const toca = ini < fin.getTime() && end > inicio.getTime();
    // Sin recurso pedido = todos; con recurso, el suyo y los bloqueos de todos.
    const suyo = !recursoId || !b.resource || b.resource.id === recursoId;
    return toca && suyo;
  });
}

/**
 * Kora — modo dueño: el dueño escribe «no voy a estar el martes de 2 a 3» y
 * esa franja queda bloqueada (nadie la puede agendar).
 *
 * POST { fecha, desde?, hasta?, recurso?, motivo? } → 201 { bloqueado, citasEnEseHorario }
 * Las citas que ya había en ese horario NO se cancelan: se le dicen al dueño
 * para que él decida (mover o avisar).
 */
export async function POST(req: Request) {
  const c = await contexto(req);
  if ("response" in c) return c.response;
  const { organizationId, settings, pedido, t, recurso } = c;
  const yaHay = await delTramo(organizationId, settings, pedido.fecha, t.inicio, t.fin, recurso?.id ?? null);
  try {
    await createBlock({
      organizationId,
      startUtc: t.inicio.toISOString(),
      durationMinutes: t.dur,
      notes: ["Bloqueo del dueño por WhatsApp", pedido.motivo?.trim()].filter(Boolean).join(" · "),
      resourceId: recurso?.id ?? null,
    });
  } catch (err) {
    return bookingErrorResponse(err);
  }
  return Response.json(
    {
      bloqueado: { fecha: pedido.fecha, desde: t.desde, hasta: t.hasta, barbero: recurso?.name ?? null },
      citasEnEseHorario: yaHay
        .filter((b) => b.kind === "session")
        .map((b) => ({
          hora: b.time,
          cliente: b.contact?.name || null,
          servicio: b.service?.name ?? null,
          barbero: b.resource?.name ?? null,
        })),
    },
    { status: 201 }
  );
}

/**
 * DELETE { fecha, desde?, hasta?, recurso? } — quita los bloqueos que tocan
 * esa franja («ya voy a estar el martes»). Las citas no se tocan.
 * 200 { quitados }
 */
export async function DELETE(req: Request) {
  const c = await contexto(req);
  if ("response" in c) return c.response;
  const { organizationId, settings, pedido, t, recurso } = c;
  const bloqueos = (
    await delTramo(organizationId, settings, pedido.fecha, t.inicio, t.fin, recurso?.id ?? null)
  ).filter((b) => b.kind === "block" && (!recurso || b.resource?.id === recurso.id));
  for (const b of bloqueos) {
    await cancelBooking({ organizationId, bookingId: b.id });
  }
  return Response.json({ quitados: bloqueos.length });
}
