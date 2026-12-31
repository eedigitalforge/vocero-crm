import { leerEnlace } from "@/server/agenda/enlaces";
import { atender, preflight, texto } from "@/server/agenda/pagina-http";

export const dynamic = "force-dynamic";

export const OPTIONS = (req: Request) => preflight(req);

/**
 * Kora — `POST /api/publico/agenda/enlace {codigo}`: de quién es el enlace.
 * Va por POST para que el código no quede en los registros de nadie.
 * 200 { estado: vigente|usado|ya_tiene_cita, nombre, cita? } · 404 enlace_no_sirve
 */
export const POST = (req: Request) =>
  atender(req, { limite: "pagina-enlace", porMinuto: 30 }, async (organizationId, body, responder) => {
    const enlace = await leerEnlace(organizationId, texto(body.codigo, 64));
    return enlace
      ? responder(200, enlace)
      : responder(404, { error: { code: "enlace_no_sirve", message: "Este enlace ya no sirve: pide otro por WhatsApp" } });
  });
