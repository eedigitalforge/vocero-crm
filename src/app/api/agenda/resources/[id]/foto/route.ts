import { apiError, withAuth } from "@/lib/api";
import { canConfigure } from "@/lib/auth/roles";
import { MAX_FOTO_BYTES, sniffFotoMime } from "@/lib/tarjeta-barbero";
import { borrarFoto, guardarFoto, leerFoto, recursoDeLaOrg, versionFoto } from "@/server/agenda/fotos";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

/**
 * Kora — La foto de un barbero, para su tarjeta en WhatsApp.
 *
 * GET    → la imagen (con sesión). `?info` → { version|null }.
 * PUT    cuerpo crudo JPEG o PNG, hasta 5 MB → { version }.
 * DELETE → { version: null }.
 */
export const GET = withAuth(async (session, req: Request, ctx: Params) => {
  const { id } = await ctx.params;
  if (!(await recursoDeLaOrg(session.organizationId, id))) {
    return apiError(404, "not_found", "No existe ese barbero");
  }
  if (new URL(req.url).searchParams.has("info")) {
    return Response.json({ version: await versionFoto(session.organizationId, id) });
  }
  const foto = await leerFoto(session.organizationId, id);
  if (!foto) return apiError(404, "sin_foto", "Este barbero no tiene foto");
  return new Response(new Uint8Array(foto.data), {
    headers: {
      "content-type": foto.mimeType,
      "x-content-type-options": "nosniff",
      "cache-control": "private, max-age=60",
    },
  });
});

export const PUT = withAuth(async (session, req: Request, ctx: Params) => {
  if (!canConfigure(session.role)) {
    return apiError(403, "forbidden", "Solo el dueño o un administrador puede cambiar fotos");
  }
  const { id } = await ctx.params;
  if (!(await recursoDeLaOrg(session.organizationId, id))) {
    return apiError(404, "not_found", "No existe ese barbero");
  }
  const buf = new Uint8Array(await req.arrayBuffer());
  if (buf.byteLength === 0) return apiError(422, "empty", "No llegó ningún archivo");
  if (buf.byteLength > MAX_FOTO_BYTES) {
    return apiError(413, "too_large", "La foto no puede pasar de 5 MB");
  }
  if (!sniffFotoMime(buf)) {
    return apiError(422, "unsupported", "Usa una foto JPG o PNG");
  }
  await guardarFoto(session.organizationId, id, buf);
  return Response.json({ version: await versionFoto(session.organizationId, id) });
});

export const DELETE = withAuth(async (session, _req: Request, ctx: Params) => {
  if (!canConfigure(session.role)) {
    return apiError(403, "forbidden", "Solo el dueño o un administrador puede cambiar fotos");
  }
  const { id } = await ctx.params;
  if (!(await recursoDeLaOrg(session.organizationId, id))) {
    return apiError(404, "not_found", "No existe ese barbero");
  }
  await borrarFoto(session.organizationId, id);
  return Response.json({ version: null });
});
