import { readFile } from "node:fs/promises";
import path from "node:path";
import { ImageResponse } from "next/og";

/**
 * Kora — La tarjeta de la cita (PNG de 1080 x 1350) que recibe el cliente al
 * tocar «Sí, así está bien». El diseño es el de `recursos/tarjeta/diseno.html`; aquí
 * va en la forma que entiende el generador de Next (solo flexbox).
 *
 * No nombra al barbero: el negocio pidió que la cita no lo lleve.
 */

export type DatosTarjeta = {
  hora: string;
  fecha: string;
  nombre: string;
  servicio: string;
  precio: string | null;
  lugar: string | null;
};

const ANCHO = 1080;
const ALTO = 1350;

const recurso = (archivo: string) =>
  readFile(path.join(process.cwd(), "recursos", "tarjeta", archivo));

let piezas: Promise<{ logo: string; fonts: { name: string; data: Buffer; weight: 400 | 600 }[] }> | null = null;

function cargarPiezas() {
  piezas ??= (async () => {
    const [logo, marcellus, regular, semibold] = await Promise.all([
      recurso("logo.png"),
      recurso("Marcellus-Regular.ttf"),
      recurso("Figtree-Regular.ttf"),
      recurso("Figtree-SemiBold.ttf"),
    ]);
    return {
      logo: `data:image/png;base64,${logo.toString("base64")}`,
      fonts: [
        { name: "Marcellus", data: marcellus, weight: 400 as const },
        { name: "Figtree", data: regular, weight: 400 as const },
        { name: "Figtree", data: semibold, weight: 600 as const },
      ],
    };
  })();
  // Un fallo no se queda guardado.
  piezas.catch(() => (piezas = null));
  return piezas;
}

/**
 * PURA: en una línea y solo con letras que traen las fuentes. Sin esto, un
 * emoji en el nombre haría que el generador saliera a internet a buscarlo.
 */
export function paraTarjeta(raw: string, max: number): string {
  const limpio = raw
    .normalize("NFC")
    .replace(/[^\u0020-\u007E\u00A1-\u017F’–]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
  return limpio.length > max ? `${limpio.slice(0, max - 1).trimEnd()}...` : limpio;
}

export async function tarjetaDeCita(d: DatosTarjeta): Promise<Buffer> {
  const { logo, fonts } = await cargarPiezas();
  const filas = [
    ["Nombre", paraTarjeta(d.nombre, 34)],
    ["Servicio", paraTarjeta(d.servicio, 34)],
    ["Precio", paraTarjeta(d.precio ?? "", 20)],
    ["Lugar", paraTarjeta(d.lugar ?? "", 34)],
  ].filter(([, valor]) => valor);
  const imagen = new ImageResponse(
    (
      <div
        style={{
          display: "flex",
          width: ANCHO,
          height: ALTO,
          padding: 44,
          backgroundColor: "#f8f6f1",
          fontFamily: "Figtree",
          color: "#15130f",
        }}
      >
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            flexGrow: 1,
            padding: "44px 64px 36px",
            backgroundColor: "#ffffff",
            border: "3px solid #d39a2a",
          }}
        >
          {/* eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text */}
          <img src={logo} width={470} height={471} />
          <div style={{ display: "flex", fontFamily: "Marcellus", fontSize: 132, lineHeight: 1, marginTop: 26 }}>
            {paraTarjeta(d.hora, 12)}
          </div>
          <div style={{ display: "flex", fontSize: 44, color: "#6a645a", marginTop: 16, marginBottom: 38 }}>
            {paraTarjeta(d.fecha, 34)}
          </div>
          <div style={{ display: "flex", flexDirection: "column", width: "100%" }}>
            {filas.map(([etiqueta, valor]) => (
              <div
                key={etiqueta}
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  padding: "24px 0",
                  borderTop: "2px solid #e2dccf",
                }}
              >
                <div style={{ display: "flex", fontSize: 36, color: "#6a645a" }}>{etiqueta}</div>
                <div style={{ display: "flex", fontSize: 38, fontWeight: 600 }}>{valor}</div>
              </div>
            ))}
          </div>
        </div>
      </div>
    ),
    { width: ANCHO, height: ALTO, fonts }
  );
  return Buffer.from(await imagen.arrayBuffer());
}
