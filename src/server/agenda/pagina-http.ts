import { checkRateLimit, clientIp } from "@/lib/rate-limit";
import { agendaDisabledResponse } from "@/server/agenda/flag";
import { paginaGuarda } from "@/server/agenda/enlaces";
import { origenesPermitidos } from "@/server/agenda/pagina-publica";
import { resolveInstanceOrg } from "@/server/bot/auth";

/** Kora — Lo común a las dos direcciones que reciben el código del enlace. */

/** Un código, un servicio, una fecha y un nombre caben de sobra. */
const MAX_CUERPO = 2_000;

function cabeceras(req: Request): Record<string, string> {
  const origen = req.headers.get("origin");
  const h: Record<string, string> = { Vary: "Origin", "Cache-Control": "no-store" };
  if (origen && origenesPermitidos().includes(origen.toLowerCase())) {
    h["Access-Control-Allow-Origin"] = origen;
  }
  return h;
}

/** El navegador pregunta antes de mandar JSON a otro dominio. */
export function preflight(req: Request): Response {
  const h = cabeceras(req);
  // Apagada también le contesta a la página: ver `atender`.
  if (!paginaGuarda() && !h["Access-Control-Allow-Origin"]) return agendaDisabledResponse();
  if (h["Access-Control-Allow-Origin"]) {
    h["Access-Control-Allow-Methods"] = "POST";
    h["Access-Control-Allow-Headers"] = "Content-Type";
    h["Access-Control-Max-Age"] = "600";
  }
  return new Response(null, { status: 204, headers: h });
}

export type Responder = (status: number, body: Record<string, unknown>) => Response;

export async function atender(
  req: Request,
  opts: { limite: string; porMinuto: number },
  fn: (organizationId: string, body: Record<string, unknown>, responder: Responder) => Promise<Response>
): Promise<Response> {
  const headers = cabeceras(req);
  const responder: Responder = (status, body) => Response.json(body, { status, headers });
  const error = (status: number, code: string, message: string) =>
    responder(status, { error: { code, message } });
  // Si se apaga con enlaces ya repartidos, la página tiene que enterarse para
  // seguir por WhatsApp; un 404 sin permiso de origen lo tapa el navegador.
  if (!paginaGuarda()) {
    return headers["Access-Control-Allow-Origin"]
      ? error(404, "enlace_no_sirve", "Este enlace ya no sirve: pide otro por WhatsApp")
      : agendaDisabledResponse();
  }

  // Un navegador en otra página no puede usarla ni a ciegas.
  if (req.headers.get("origin") && !headers["Access-Control-Allow-Origin"]) {
    return error(403, "origen_no_permitido", "Esta página no puede agendar");
  }
  if (!checkRateLimit(`${opts.limite}:${clientIp(req.headers)}`, { windowMs: 60_000, max: opts.porMinuto }).allowed) {
    headers["Retry-After"] = "60";
    return error(429, "rate_limited", "Demasiados intentos: espera un minuto");
  }
  const invalido = () => error(422, "datos_invalidos", "Faltan datos o no se entienden");
  if (Number(req.headers.get("content-length") ?? 0) > MAX_CUERPO) return invalido();
  let body: unknown;
  try {
    const raw = await req.text();
    if (raw.length > MAX_CUERPO) return invalido();
    body = JSON.parse(raw);
  } catch {
    return invalido();
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) return invalido();
  try {
    const organizationId = await resolveInstanceOrg();
    if (!organizationId) return error(404, "enlace_no_sirve", "Este enlace ya no sirve");
    return await fn(organizationId, body as Record<string, unknown>, responder);
  } catch (err) {
    // El código NO se escribe en el log.
    console.error("[reserva-pagina] falló la petición:", err);
    return error(503, "no_disponible", "La agenda no responde en este momento");
  }
}

export const texto = (v: unknown, max: number): string =>
  typeof v === "string" ? v.trim().slice(0, max) : "";
