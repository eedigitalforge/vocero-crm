import type { VerticalConfig } from "@/lib/vertical-config";

/**
 * 200 — A qué giro sirve ESTA instancia. Es el único archivo que cambia entre
 * instalaciones de la agenda por recurso: el código lo lee todo de aquí.
 *
 * Esta es la barbería: el cliente elige barbero (o "cualquiera") y regresa
 * cada tres semanas. Un spa, por ejemplo, sería:
 *
 *   recurso: { singular: "Cabina", plural: "Cabinas" },
 *   servicio: { singular: "Paquete", plural: "Paquetes" },
 *   seleccion: "automatica",
 *   cita: { presencial: true },
 *   etapas: {
 *     seed: [Nuevo (open), Paquete elegido (open), Reservado (open),
 *            Asistió (won), Perdido (lost)],
 *     servicioElegido: "Paquete elegido",
 *     citaAgendada: "Reservado",
 *     citaRealizada: "Asistió",
 *     regreso: null,
 *   }
 *
 * Los nombres de etapa se buscan sin distinguir mayúsculas ni acentos; si una
 * etapa nombrada aquí no existe en el tablero, esa automatización no hace nada
 * (y en `citaAgendada`, se usa el avance de siempre).
 */
export const VERTICAL: VerticalConfig = {
  clave: "barberia",
  recurso: { singular: "Barbero", plural: "Barberos" },
  servicio: { singular: "Servicio", plural: "Servicios" },
  // Kora: AGENDA_SELECCION=automatica en un negocio de UNA persona (la
  // barbería del tío): no hay a quién escoger, el sistema asigna y la cita no
  // dice «con …». Sin la variable, el cliente elige barbero (la demo).
  seleccion: process.env.AGENDA_SELECCION === "automatica" ? "automatica" : "cliente",
  // En persona: Zoom es solo el calendario de registro del equipo; el cliente
  // nunca recibe un enlace de reunión.
  cita: { presencial: true },
  etapas: {
    seed: [
      { name: "Nuevo", kind: "open" },
      { name: "Cita agendada", kind: "open" },
      { name: "Asistió", kind: "won" },
      { name: "Vuelve en 3 semanas", kind: "open" },
      { name: "Perdido", kind: "lost" },
    ],
    servicioElegido: null,
    citaAgendada: "Cita agendada",
    citaRealizada: "Asistió",
    regreso: { etapa: "Vuelve en 3 semanas", dias: 21 },
  },
};
