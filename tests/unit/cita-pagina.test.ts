import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { huella, nombreCompleto, paginaGuarda, primerNombre } from "@/server/agenda/enlaces";
import { avisoDePrueba, textoReservada } from "@/server/agenda/reserva-mensajes";
import { paraTarjeta, tarjetaDeCita } from "@/server/agenda/tarjeta-cita";
import * as enlaceRoute from "@/app/api/publico/agenda/enlace/route";
import * as reservarRoute from "@/app/api/publico/agenda/reservar/route";
import * as botEnlace from "@/app/api/bot/enlace/route";
import * as botTarjeta from "@/app/api/bot/tarjeta/route";

/**
 * Kora — La cita guardada desde la página. Aquí va lo que no necesita base:
 * el interruptor, quién puede llamar y los textos. Guardar, las carreras y los
 * vencimientos se prueban contra una base de verdad (fuera de este repo).
 */

const ORIGEN = "https://reservas.ejemplo.com";
const pedir = (url: string, init: RequestInit = {}) =>
  new Request(`https://crm.ejemplo.com${url}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: ORIGEN, ...(init.headers ?? {}) },
    body: "{}",
    ...init,
  });

beforeEach(() => {
  vi.stubEnv("AGENDA", "on");
  vi.stubEnv("PAGINA_RESERVAS_ORIGEN", ORIGEN);
  vi.stubEnv("PAGINA_GUARDA_CITA", "on");
  vi.stubEnv("BOT_API_KEY", "una-llave-de-prueba-larga");
});
afterEach(() => vi.unstubAllEnvs());

describe("el interruptor", () => {
  it.each([
    ["PAGINA_GUARDA_CITA", ""],
    ["PAGINA_GUARDA_CITA", "off"],
    ["PAGINA_GUARDA_CITA", "0"],
    ["PAGINA_RESERVAS_ORIGEN", ""],
    ["AGENDA", ""],
  ])("con %s=«%s» no guarda, y nadie más ve esas direcciones", async (k, v) => {
    vi.stubEnv(k, v);
    expect(paginaGuarda()).toBe(false);
    const otra = { origin: "https://otra.com" };
    for (const r of [enlaceRoute, reservarRoute]) {
      expect((await r.POST(pedir("/x"))).status).toBe(404);
      expect((await r.POST(pedir("/x", { headers: otra }))).status).toBe(404);
      expect((await r.OPTIONS(pedir("/x", { method: "OPTIONS", body: null, headers: otra }))).status).toBe(404);
    }
  });
  it("apagada con enlaces ya repartidos: la página se entera y sigue por WhatsApp", async () => {
    vi.stubEnv("PAGINA_GUARDA_CITA", "");
    for (const r of [enlaceRoute, reservarRoute]) {
      expect((await r.OPTIONS(pedir("/x", { method: "OPTIONS", body: null }))).status).toBe(204);
      const res = await r.POST(pedir("/x"));
      expect(res.status).toBe(404);
      expect(res.headers.get("Access-Control-Allow-Origin")).toBe(ORIGEN);
      expect((await res.json()).error.code).toBe("enlace_no_sirve");
    }
  });
  it("encendido con on, 1 o sí", () => {
    for (const v of ["on", "1", "ON", "sí"]) {
      vi.stubEnv("PAGINA_GUARDA_CITA", v);
      expect(paginaGuarda()).toBe(true);
    }
  });
});

describe("quién puede llamar", () => {
  it("el permiso previo del navegador, solo para la página del negocio", async () => {
    const si = await reservarRoute.OPTIONS(pedir("/x", { method: "OPTIONS", body: null }));
    expect(si.status).toBe(204);
    expect(si.headers.get("Access-Control-Allow-Origin")).toBe(ORIGEN);
    expect(si.headers.get("Access-Control-Allow-Headers")).toBe("Content-Type");
    const no = await reservarRoute.OPTIONS(
      pedir("/x", { method: "OPTIONS", body: null, headers: { Origin: "https://otra.com" } })
    );
    expect(no.headers.get("Access-Control-Allow-Origin")).toBeNull();
    expect(no.headers.get("Access-Control-Allow-Methods")).toBeNull();
  });
  it("desde otra página no se agenda, ni a ciegas", async () => {
    expect((await reservarRoute.POST(pedir("/x", { headers: { Origin: "https://otra.com" } }))).status).toBe(403);
  });
  it("lo que no es un objeto JSON chico se rechaza antes de tocar la base", async () => {
    for (const body of ["hola", "[]", "null", JSON.stringify({ a: "x".repeat(3000) })]) {
      expect((await enlaceRoute.POST(pedir("/x", { body }))).status).toBe(422);
    }
  });
  it("mandar el enlace o la tarjeta exige la llave del agente", async () => {
    for (const r of [botEnlace, botTarjeta]) expect((await r.POST(pedir("/x"))).status).toBe(401);
  });
});

describe("los nombres", () => {
  it.each(["Andrés Pérez", "  José   Luis Díaz ", "Ma. Fernanda O’Brien", "Ana-María Güixá"])("vale «%s»", (n) => {
    expect(nombreCompleto(n)).toBe(n.replace(/\s+/g, " ").trim());
  });
  it.each(["Andrés", "A B", "123 456", "Ana 🙂 Paz", "http://x.com hola", "<b>Ana</b> Paz", "", null, 5, "x ".repeat(60)])(
    "no vale «%s»",
    (n) => expect(nombreCompleto(n)).toBeNull()
  );
  it("para saludar, solo el primero y solo si parece nombre", () => {
    expect(primerNombre("Andrés Pérez")).toBe("Andrés");
    for (const n of ["50255001122", "🙂 Ana", "", null, "a"]) expect(primerNombre(n)).toBeNull();
  });
});

describe("los textos", () => {
  const cita = {
    servicio: "Corte",
    precio: "Q35",
    duracion: "35 min",
    fecha: "2027-01-07",
    hora: "10:00",
    texto: "jueves 7 de enero a las 10:00 a. m.",
  };
  it("la confirmación lleva las palabras que el agente reconoce", () => {
    const t = textoReservada({ nombre: "Andrés Pérez", cita, ubicacion: { ubicacion: "Zona 1", mapsUrl: "https://m.x/1" } });
    expect(t).toBe(
      "Listo, Andrés. Tu cita quedó agendada para el jueves 7 de enero a las 10:00 a. m.\n\n" +
        "✂️ Corte · Q35 · 35 min\n📍 Zona 1\nhttps://m.x/1\n\n¿Así está bien tu cita? Toca el botón y te mando tu tarjeta. Si quieres cambiar algo, escríbeme."
    );
  });
  it("sin precio ni lugar no deja huecos", () => {
    expect(textoReservada({ nombre: "Ana Paz", cita: { ...cita, precio: null } })).toContain("✂️ Corte · 35 min\n\n¿Así");
  });
  it("avisa que es de prueba solo mientras el negocio lo diga", () => {
    expect(avisoDePrueba("Este número es de prueba. Real: +502 4747 8681")).toBe(
      "Recuerda: esta cita es de prueba. Para una cita real escribe al +502 4747 8681."
    );
    expect(avisoDePrueba("Atiende a todos")).toBeNull();
    expect(avisoDePrueba(null)).toBeNull();
  });
});

describe("la tarjeta", () => {
  it("quita lo que las letras no traen y acorta lo largo", () => {
    expect(paraTarjeta("Ana 🙂 Núñez 李", 34)).toBe("Ana Núñez");
    expect(paraTarjeta("María Fernanda Hernández del Águila", 20)).toHaveLength(22);
  });
  it("es un PNG de 1080 x 1350 y no sale a internet", async () => {
    const red = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      throw new Error("no debía salir a internet");
    });
    const png = await tarjetaDeCita({
      hora: "10:00 a. m.",
      fecha: "Jueves 7 de enero",
      nombre: "Ana 🙂 Núñez",
      servicio: "Corte + barba",
      precio: null,
      lugar: "Zona 1",
    });
    expect(png.subarray(1, 4).toString()).toBe("PNG");
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1080, 1350]);
    expect(png.length).toBeLessThan(5_000_000);
    expect(red.mock.calls.filter(([u]) => /^https?:/.test(String(u)))).toEqual([]);
    red.mockRestore();
  }, 20_000);
});

it("del código solo se guarda la huella", () => {
  expect(huella("abc")).toMatch(/^[0-9a-f]{64}$/);
  expect(huella("abc")).not.toBe(huella("abd"));
});
