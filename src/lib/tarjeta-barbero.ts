/**
 * Kora — Tarjetas de barberos con foto y lista de servicios (PURA, sin servidor).
 *
 * Cuando el cliente va a agendar, Nea le manda una tarjeta por barbero: su
 * foto, su nombre, dónde atiende y un botón «Elegir». Al tocarlo, a Nea le
 * llega el texto del botón como si el cliente lo hubiera escrito, y le manda
 * la lista de servicios de ese barbero para que escoja uno.
 */

/** WhatsApp acepta hasta 5 MB en una imagen. */
export const MAX_FOTO_BYTES = 5 * 1024 * 1024;

/** Cuántas tarjetas se mandan como máximo en una tanda. */
export const MAX_TARJETAS = 6;

/** El nombre del archivo de la foto dentro de MEDIA_DIR/<org>/. */
export function fotoAsset(resourceId: string): string {
  return `recurso-foto-${resourceId}`;
}

/**
 * El tipo sale de los BYTES, no de lo que diga el navegador. Solo JPEG y PNG:
 * son los únicos que WhatsApp acepta en la cabecera de un mensaje con botón.
 */
export function sniffFotoMime(buf: Uint8Array): "image/jpeg" | "image/png" | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return "image/png";
  }
  return null;
}

/** El botón: «Elegir a Carlos». WhatsApp corta a 20 caracteres. */
export function tituloBoton(nombre: string): string {
  const limpio = nombre.trim().replace(/\s+/g, " ");
  const largo = `Elegir a ${limpio}`;
  if (largo.length <= 20) return largo;
  const primero = limpio.split(" ")[0] ?? limpio;
  const corto = `Elegir a ${primero}`;
  return corto.length <= 20 ? corto : corto.slice(0, 20);
}

/** El texto de la tarjeta: el nombre en negrita y dónde atiende. */
export function textoTarjeta(nombre: string, ubicacion: string | null | undefined): string {
  const lineas = [`*${nombre.trim()}*`];
  const donde = (ubicacion ?? "").trim();
  if (donde) lineas.push(`📍 ${donde}`);
  return lineas.join("\n").slice(0, 1024);
}

/* ---------- Ubicación del barbero ---------- */

/** El archivo con la ubicación del barbero dentro de MEDIA_DIR/<org>/. */
export function ubicacionAsset(resourceId: string): string {
  return `recurso-ubicacion-${resourceId}`;
}

export type Ubicacion = { ubicacion: string | null; mapsUrl: string | null };

/** Solo enlaces https: es lo que el cliente va a tocar en WhatsApp. */
export function mapsUrlValido(url: string): boolean {
  try {
    const u = new URL(url.trim());
    return u.protocol === "https:" && u.hostname.includes(".");
  } catch {
    return false;
  }
}

/* ---------- Lista de servicios (mensaje de lista de WhatsApp) ---------- */

export type ServicioLista = {
  id: string;
  nombre: string;
  /** "Q50.00" o null sin precio publicado. */
  precio: string | null;
  /** "45 min", "1 h 15 min". */
  duracion: string;
  /** Lo que incluye, una cosa por línea. */
  incluye: string | null;
};

/** WhatsApp: hasta 10 filas por lista. */
export const MAX_FILAS = 10;

function cortar(texto: string, max: number): string {
  return texto.length <= max ? texto : `${texto.slice(0, max - 1).trimEnd()}…`;
}

/** "Q50.00 · 45 min" — la línea corta de cada fila (máx. 72). */
export function detalleFila(s: ServicioLista): string {
  return cortar([s.precio, s.duracion].filter(Boolean).join(" · "), 72);
}

/** La fila que se toca: el título vuelve como texto del cliente (máx. 24). */
export function tituloFila(nombre: string): string {
  return cortar(nombre.trim().replace(/\s+/g, " "), 24);
}

/** Las cosas que incluye un servicio, una por línea y sin viñetas repetidas. */
export function itemsIncluye(incluye: string | null): string[] {
  return (incluye ?? "")
    .split(/\r?\n/)
    .map((l) => l.replace(/^[\s*•\-–]+/, "").trim())
    .filter(Boolean);
}

/**
 * El menú para un cliente NUEVO: solo para elegir qué se va a hacer, sin
 * precios (el precio se dice al confirmar). El saludo va arriba, en el mismo
 * mensaje, para que llegue antes que la lista.
 */
export function textoMenu(saludo: string | null | undefined): string {
  const pregunta = "Tocá «Ver servicios» y elegí lo que te querés hacer 👇";
  const arriba = (saludo ?? "").trim();
  return cortar(arriba ? `${arriba}\n\n${pregunta}` : `Estos son nuestros servicios 💈\n\n${pregunta}`, 1024);
}

/** El saludo (si viene) arriba de un cuerpo ya armado. */
export function conSaludo(saludo: string | null | undefined, cuerpo: string): string {
  const arriba = (saludo ?? "").trim();
  return cortar(arriba ? `${arriba}\n\n${cuerpo}` : cuerpo, 4096);
}

/**
 * El cuerpo del mensaje: cada servicio con su precio, duración y lo que
 * incluye, como la página de reservas de una barbería. WhatsApp acepta hasta
 * 4096 caracteres; si no cabe todo, va solo precio y duración.
 */
/**
 * De quién era la lista de servicios que se le mandó (el texto empieza con
 * «Servicios con *Andrés*»), o null si ese mensaje no era esa lista.
 */
export function barberoDeLaLista(texto: string | null | undefined): string | null {
  const m = /Servicios con \*([^*\n]+)\*/.exec(texto ?? "");
  return m ? m[1]!.trim() : null;
}

export function textoServicios(barbero: string | null, servicios: ServicioLista[]): string {
  // Sin barbero es el menú del cliente nuevo: también con precio y lo que
  // incluye (el dueño lo quiere siempre, 29 nov).
  const cabeza = barbero ? `Servicios con *${barbero.trim()}* 💈` : "Nuestros servicios 💈";
  const pie = "Tocá «Ver servicios» y elegí el que querés.";
  const bloques = servicios.map((s) =>
    [`*${s.nombre.trim()}* — ${detalleFila(s)}`, ...itemsIncluye(s.incluye).map((l) => `• ${l}`)].join("\n")
  );
  let cuerpo = [cabeza, ...bloques, pie].join("\n\n");
  if (cuerpo.length > 4096) {
    const cortos = servicios.map((s) => `*${s.nombre.trim()}* — ${detalleFila(s)}`);
    cuerpo = [cabeza, cortos.join("\n"), pie].join("\n\n");
  }
  return cortar(cuerpo, 4096);
}
