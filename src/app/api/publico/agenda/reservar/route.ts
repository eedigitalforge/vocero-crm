import { after } from "next/server";
import { reservarConEnlace } from "@/server/agenda/enlaces";
import { atender, preflight, texto } from "@/server/agenda/pagina-http";
import { armarConfirmacion, avisarAlDueno, mandarConfirmacion } from "@/server/agenda/reserva-mensajes";

export const dynamic = "force-dynamic";

export const OPTIONS = (req: Request) => preflight(req);

/**
 * Kora — `POST /api/publico/agenda/reservar {codigo, servicio, fecha, hora, nombre}`.
 * 201 guardada · 200 la misma petición repetida (no crea otra)
 * 409 hora_ocupada (con `horas`) | ya_tiene_cita (con `cita`)
 * 404 enlace_no_sirve · 422 datos_invalidos · 429 · 503
 */
export const POST = (req: Request) =>
  atender(req, { limite: "pagina-reservar", porMinuto: 15 }, async (organizationId, body, responder) => {
    let mensaje = "";
    const r = await reservarConEnlace({
      organizationId,
      codigo: texto(body.codigo, 64),
      servicio: texto(body.servicio, 80),
      fecha: texto(body.fecha, 10),
      hora: texto(body.hora, 5),
      nombre: texto(body.nombre, 120),
      mensaje: async (cita, nombre) => (mensaje = await armarConfirmacion(organizationId, cita, nombre)),
    });
    if (r.ok) {
      if (r.nueva) {
        // Tras contestar: la página no espera a WhatsApp para decir «guardada».
        after(async () => {
          await mandarConfirmacion({
            organizationId,
            conversationId: r.conversationId,
            bookingId: r.bookingId,
            mensaje,
          });
          await avisarAlDueno({ organizationId, cita: r.cita, nombre: r.nombre });
        });
      }
      return responder(r.nueva ? 201 : 200, { estado: "guardada", cita: r.cita });
    }
    const error = { error: { code: r.code, message: r.message } };
    switch (r.code) {
      case "enlace_no_sirve":
        return responder(404, error);
      case "datos_invalidos":
        return responder(422, error);
      case "ya_tiene_cita":
        return responder(409, { ...error, cita: r.cita });
      case "hora_ocupada":
        return responder(409, { ...error, horas: r.horas });
    }
  });
