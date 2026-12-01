import { z } from "zod";
import { apiError, parseBody, withAuth } from "@/lib/api";
import { canConfigure } from "@/lib/auth/roles";
import { mapsUrlValido } from "@/lib/tarjeta-barbero";
import { guardarUbicacion, leerUbicacion, recursoDeLaOrg } from "@/server/agenda/fotos";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

const bodySchema = z.object({
  ubicacion: z.string().trim().max(200).nullable(),
  mapsUrl: z.string().trim().max(500).nullable(),
});

/**
 * Kora — Dónde atiende un barbero: sale en su tarjeta de WhatsApp y, con el
 * enlace de Google Maps, en la confirmación de la cita.
 *
 * GET → { ubicacion|null, mapsUrl|null }
 * PUT { ubicacion, mapsUrl } (vacíos = null) → lo guardado.
 */
export const GET = withAuth(async (session, _req: Request, ctx: Params) => {
  const { id } = await ctx.params;
  if (!(await recursoDeLaOrg(session.organizationId, id))) {
    return apiError(404, "not_found", "No existe ese barbero");
  }
  return Response.json(await leerUbicacion(session.organizationId, id));
});

export const PUT = withAuth(async (session, req: Request, ctx: Params) => {
  if (!canConfigure(session.role)) {
    return apiError(403, "forbidden", "Solo el dueño o un administrador puede cambiar la ubicación");
  }
  const { id } = await ctx.params;
  if (!(await recursoDeLaOrg(session.organizationId, id))) {
    return apiError(404, "not_found", "No existe ese barbero");
  }
  const body = await parseBody(req, bodySchema);
  if (!body.ok) return body.response;
  const ubicacion = body.data.ubicacion || null;
  const mapsUrl = body.data.mapsUrl || null;
  if (mapsUrl && !mapsUrlValido(mapsUrl)) {
    return apiError(422, "maps_invalido", "Pegá el enlace completo de Google Maps (empieza con https://)");
  }
  await guardarUbicacion(session.organizationId, id, { ubicacion, mapsUrl });
  return Response.json({ ubicacion, mapsUrl });
});
