import { describe, expect, it } from "vitest";
import {
  barberoDeLaLista,
  conSaludo,
  detalleFila,
  fotoAsset,
  mapsUrlValido,
  sniffFotoMime,
  textoMenu,
  textoServicios,
  textoTarjeta,
  tituloBoton,
  tituloFila,
} from "@/lib/tarjeta-barbero";

const corte = { id: "s1", nombre: "Corte clásico", precio: "Q50", duracion: "45 min", incluye: "* Lavado\n* Bebida" };

describe("Kora — tarjetas de barberos", () => {
  it("el botón cabe en los 20 caracteres de WhatsApp", () => {
    expect(tituloBoton("Carlos")).toBe("Elegir a Carlos");
    expect(tituloBoton("José Fernando López")).toBe("Elegir a José");
    expect(tituloBoton("Maximilianoooooooo").length).toBeLessThanOrEqual(20);
  });

  it("la tarjeta dice el nombre en negrita y dónde atiende", () => {
    expect(textoTarjeta(" Carlos ", "Zona 10, Ciudad de Guatemala")).toBe("*Carlos*\n📍 Zona 10, Ciudad de Guatemala");
    expect(textoTarjeta("Andrés", null)).toBe("*Andrés*");
  });

  it("solo acepta JPG y PNG por sus bytes", () => {
    expect(sniffFotoMime(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(sniffFotoMime(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe("image/png");
    expect(sniffFotoMime(new TextEncoder().encode("<svg></svg>"))).toBeNull();
    expect(fotoAsset("rsc_abc123")).toBe("recurso-foto-rsc_abc123");
  });

  it("el link de Maps tiene que ser https", () => {
    expect(mapsUrlValido("https://maps.app.goo.gl/abc")).toBe(true);
    expect(mapsUrlValido("http://maps.app.goo.gl/abc")).toBe(false);
    expect(mapsUrlValido("javascript:alert(1)")).toBe(false);
  });
});

describe("Kora — lista de servicios", () => {
  it("cada fila: nombre corto y precio · duración", () => {
    expect(tituloFila("Corte a tijera (capas, wolf cut, coreano)").length).toBeLessThanOrEqual(24);
    expect(detalleFila(corte)).toBe("Q50 · 45 min");
    expect(detalleFila({ ...corte, precio: null })).toBe("45 min");
  });

  it("el cuerpo lleva precio, duración y lo que incluye", () => {
    const t = textoServicios("Carlos", [corte]);
    expect(t).toContain("Servicios con *Carlos*");
    expect(t).toContain("*Corte clásico* — Q50 · 45 min\n• Lavado\n• Bebida");
  });

  it("si no cabe en 4096, va sin el detalle", () => {
    const largo = { ...corte, incluye: "x".repeat(900) };
    const t = textoServicios("Carlos", Array.from({ length: 6 }, (_, i) => ({ ...largo, id: `s${i}` })));
    expect(t.length).toBeLessThanOrEqual(4096);
    expect(t).not.toContain("xxxx");
  });
});

describe("Kora — menú del cliente nuevo", () => {
  it("lleva el saludo arriba y sin precios", () => {
    const t = textoMenu("¡Hola! Soy Kora 💈");
    expect(t).toContain("¡Hola! Soy Kora 💈\n\nTocá «Ver servicios»");
    expect(t).not.toContain("¿Qué te hacemos?");
    expect(t).not.toContain("GTQ");
    expect(textoMenu(null)).toContain("Estos son nuestros servicios");
  });

  it("la fila sin precio muestra solo la duración", () => {
    expect(detalleFila({ ...corte, precio: null })).toBe("45 min");
  });

  it("el saludo puede ir arriba de la lista de un barbero", () => {
    expect(conSaludo("Hola Eldin", "Servicios con *José*")).toBe("Hola Eldin\n\nServicios con *José*");
    expect(conSaludo(null, "X")).toBe("X");
  });
});

describe("barberoDeLaLista", () => {
  it("saca el barbero de la lista de servicios", () => {
    expect(barberoDeLaLista("¡Va! 👇\n\nServicios con *Andrés* 💈\n\n*Corte* — GTQ 50")).toBe("Andrés");
  });
  it("otro mensaje no es esa lista", () => {
    expect(barberoDeLaLista("Tocá «Ver servicios» y elegí lo que te querés hacer 👇")).toBeNull();
    expect(barberoDeLaLista(null)).toBeNull();
  });
});

describe("menú del cliente nuevo", () => {
  it("también lleva precio y lo que incluye", () => {
    const t = textoServicios(null, [{ id: "s1", nombre: "Corte clásico", precio: "GTQ 50", duracion: "45 min", incluye: "Lavado\nPeinado" }]);
    expect(t.startsWith("Nuestros servicios 💈")).toBe(true);
    expect(t).toContain("*Corte clásico* — GTQ 50 · 45 min");
    expect(t).toContain("• Lavado");
    expect(barberoDeLaLista(t)).toBeNull();
  });
});
