import { checkRateLimit, clientIp } from "@/lib/rate-limit";
import { agendaDisabledResponse, agendaEnabled } from "@/server/agenda/flag";
import { origenesPermitidos, paginaPublica } from "@/server/agenda/pagina-publica";
import { resolveInstanceOrg } from "@/server/bot/auth";

export const dynamic = "force-dynamic";

/** Por visitante: elegir servicio y día son 5 o 6 consultas; 60 por minuto sobran. */
const LIMITE = { windowMs: 60_000, max: 60 };

/**
 * Kora — `GET /api/publico/agenda[?servicio=<nombre>]`, SIN llave: lo lee la
 * página de reservas del negocio desde el navegador del visitante.
 *
 * Solo lectura. Apagada (404) sin `AGENDA` o sin `PAGINA_RESERVAS_ORIGEN`, que
 * dice qué páginas pueden leerla. No toca ofertas, conversaciones ni citas.
 *
 * 200 sin `servicio` → { servicios, diasMaximo, zona }
 * 200 con `servicio` → { servicio, zona, dias: [{ fecha, texto, estado, horas }] }
 * 422 servicio_desconocido (con `servicios`) · 429 · 503
 */
export async function GET(req: Request) {
  const permitidos = origenesPermitidos();
  if (!agendaEnabled() || permitidos.length === 0) return agendaDisabledResponse();

  const origen = req.headers.get("origin");
  const headers: Record<string, string> = { Vary: "Origin", "Cache-Control": "no-store" };
  if (origen && permitidos.includes(origen.toLowerCase())) {
    headers["Access-Control-Allow-Origin"] = origen;
  }
  const error = (status: number, code: string, message: string, extra: object = {}) =>
    Response.json({ error: { code, message }, ...extra }, { status, headers });

  if (!checkRateLimit(`pagina-publica:${clientIp(req.headers)}`, LIMITE).allowed) {
    headers["Retry-After"] = "60";
    return error(429, "rate_limited", "Demasiadas consultas: espera un minuto");
  }

  const servicio = new URL(req.url).searchParams.get("servicio")?.trim().slice(0, 80) || null;
  try {
    const organizationId = await resolveInstanceOrg();
    if (!organizationId) return error(404, "sin_agenda", "Este negocio no tiene agenda publicada");
    const r = await paginaPublica(organizationId, servicio);
    if (r.status === 200) return Response.json(r.body, { headers });
    return error(r.status, r.code, r.message, r.servicios ? { servicios: r.servicios } : {});
  } catch (err) {
    console.error("[pagina-publica] no se pudo leer la agenda:", err);
    return error(503, "no_disponible", "La agenda no responde en este momento");
  }
}
