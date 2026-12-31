import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { CalendarSettings } from "@/server/agenda/settings";
import type { Catalog } from "@/server/agenda/catalog";

vi.mock("@/lib/vertical", async () => await import("./fixtures/vertical-barberia"));

/**
 * Kora — `GET /api/publico/agenda`: lo que ve cualquiera desde la página de
 * reservas. El motor es el de verdad; solo se sustituyen la BD y el reloj.
 */

const h = vi.hoisted(() => ({
  ocupadas: [] as unknown[],
  lecturas: 0,
  falla: false,
  agenda: true,
}));

const DIA = [{ start: "08:00", end: "13:00" }, { start: "14:00", end: "19:00" }];
const SETTINGS: CalendarSettings = {
  weeklyHours: { mon: DIA, tue: DIA, wed: DIA, thu: DIA, fri: DIA, sun: [{ start: "14:00", end: "14:30" }] },
  slotMinutes: 60,
  bufferMinutes: 10,
  minNoticeHours: 1,
  maxDaysAhead: 14,
  timezone: "America/Guatemala",
  connector: "enlace-fijo",
  meetingLink: "https://zoom.example/secreto",
};
const srv = (id: string, name: string, durationMinutes: number, priceCents: number, position: number, extra = {}) => ({
  id, name, durationMinutes, priceCents, description: null, instructions: null, active: true, position, resourceIds: ["rs_1"], ...extra,
});
const CATALOG: Catalog = {
  resources: [
    { id: "rs_1", name: "Giuber Secreto", weeklyHours: null, color: null, active: true, position: 0, serviceIds: [] },
    { id: "rs_2", name: "Apagado", weeklyHours: null, color: null, active: false, position: 1, serviceIds: [] },
  ],
  services: [
    srv("sv_c", "Corte", 35, 3500, 0, { instructions: "Llega 5 minutos antes." }),
    srv("sv_cb", "Corte + barba", 60, 7000, 1),
    srv("sv_ce", "Cejas", 15, 2000, 2),
    srv("sv_x", "Nadie lo da", 15, 2000, 3, { resourceIds: ["rs_2"] }),
    srv("sv_a", "Arreglo de barba", 30, 3000, 4, { active: false }),
  ],
};
// Miércoles 6 ene 2027, 09:30 en Guatemala.
const NOW = new Date("2027-01-06T15:30:00.000Z");
const ORIGEN = "https://reservas.ejemplo.com";

vi.mock("@/server/agenda/flag", () => ({
  agendaEnabled: () => h.agenda,
  agendaDisabledResponse: () => new Response(null, { status: 404 }),
}));
vi.mock("@/server/bot/auth", () => ({ resolveInstanceOrg: async () => "org_1" }));
vi.mock("@/server/branding", () => ({ getBranding: async () => ({ currency: "GTQ" }) }));
vi.mock("@/lib/db", async () => {
  const schema = await import("@/lib/db/schema");
  const chain = {
    select: () => chain,
    from: () => chain,
    where: async () => {
      h.lecturas++;
      if (h.falla) throw new Error("base caída: postgres://usuario:clave@db");
      return h.ocupadas;
    },
  };
  return { schema, getDb: () => chain };
});
vi.mock("@/server/agenda/settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/agenda/settings")>()),
  getSettings: async () => SETTINGS,
}));
vi.mock("@/server/agenda/catalog", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/agenda/catalog")>()),
  loadCatalog: async () => CATALOG,
}));

let GET: typeof import("@/app/api/publico/agenda/route").GET;
let mod: typeof import("@/server/agenda/pagina-publica");
let rl: typeof import("@/lib/rate-limit");
beforeAll(async () => {
  ({ GET } = await import("@/app/api/publico/agenda/route"));
  mod = await import("@/server/agenda/pagina-publica");
  rl = await import("@/lib/rate-limit");
}, 60_000);

type Dia = { fecha: string; texto: string; estado: string; horas: { hora: string; texto: string; mensaje: string }[] };
type Json = { servicios?: { nombre: string }[]; dias?: Dia[]; error?: { code: string } } & Record<string, unknown>;

async function pedir(servicio?: string, headers: Record<string, string> = { origin: ORIGEN }) {
  const qs = servicio === undefined ? "" : `?servicio=${encodeURIComponent(servicio)}`;
  const res = await GET(new Request(`http://crm.test/api/publico/agenda${qs}`, { headers }));
  const texto = await res.text();
  return { status: res.status, headers: res.headers, texto, json: (texto ? JSON.parse(texto) : null) as Json };
}
const cita = (iso: string, durationMinutes: number, resourceId: string | null = "rs_1") => ({
  id: `bk_${iso}`, resourceId, scheduledAt: new Date(iso), durationMinutes,
});
const dia = (j: Json, fecha: string) => j.dias!.find((d) => d.fecha === fecha)!;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  vi.stubEnv("PAGINA_RESERVAS_ORIGEN", ORIGEN);
  mod.olvidarPaginaPublica();
  rl.resetRateLimit();
  Object.assign(h, { ocupadas: [], lecturas: 0, falla: false, agenda: true });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("cuándo existe y quién la lee", () => {
  it("apagada sin PAGINA_RESERVAS_ORIGEN, con un origen inválido o sin agenda", async () => {
    for (const v of ["", " , ", "*", "reservas.ejemplo.com"]) {
      vi.stubEnv("PAGINA_RESERVAS_ORIGEN", v);
      expect((await pedir()).status).toBe(404);
    }
    vi.stubEnv("PAGINA_RESERVAS_ORIGEN", ORIGEN);
    h.agenda = false;
    expect((await pedir()).status).toBe(404);
  });

  it("solo la página del negocio recibe el permiso del navegador", async () => {
    expect((await pedir()).headers.get("access-control-allow-origin")).toBe(ORIGEN);
    for (const origin of ["https://otra.com", `${ORIGEN}.malo.com`, "null"]) {
      const r = await pedir(undefined, { origin });
      expect(r.headers.get("access-control-allow-origin")).toBeNull();
      expect(r.headers.get("vary")).toBe("Origin");
    }
  });

  it("varias páginas, separadas por coma y con o sin barra final", () => {
    expect(mod.origenesPermitidos("https://A.com/, http://localhost:5500 ,x")).toEqual(["https://a.com", "http://localhost:5500"]);
  });

  it("frena a quien abusa, sin frenar a los demás", async () => {
    for (let i = 0; i < 60; i++) expect((await pedir(undefined, { "x-forwarded-for": "1.1.1.1" })).status).toBe(200);
    const r = await pedir(undefined, { "x-forwarded-for": "1.1.1.1", origin: ORIGEN });
    expect(r.status).toBe(429);
    expect(r.headers.get("access-control-allow-origin")).toBe(ORIGEN);
    expect((await pedir(undefined, { "x-forwarded-for": "2.2.2.2" })).status).toBe(200);
  });
});

describe("los servicios", () => {
  it("solo los que se pueden agendar, con precio y duración", async () => {
    const { json } = await pedir();
    expect(json.servicios).toEqual([
      { nombre: "Corte", precio: "Q35", duracion: "35 min", indicaciones: "Llega 5 minutos antes." },
      { nombre: "Corte + barba", precio: "Q70", duracion: "1 h", indicaciones: null },
      { nombre: "Cejas", precio: "Q20", duracion: "15 min", indicaciones: null },
    ]);
  });

  it("uno apagado, inventado o pedido por id → 422 con los nombres válidos", async () => {
    for (const s of ["Arreglo de barba", "Tinte", "sv_c", "Nadie lo da"]) {
      const r = await pedir(s);
      expect(r.status).toBe(422);
      expect(r.json.servicios).toEqual(["Corte", "Corte + barba", "Cejas"]);
    }
  });

  it("«Corte» es Corte y no Corte + barba", async () => {
    expect((await pedir("Corte")).json.servicio).toMatchObject({ nombre: "Corte" });
    expect((await pedir("corte y barba")).json.servicio).toMatchObject({ nombre: "Corte + barba" });
  });
});

describe("los días y las horas", () => {
  it("todos los días agendables, con el mensaje que se ensayó", async () => {
    const { json } = await pedir("Corte + barba");
    expect(json.dias).toHaveLength(15);
    const jueves = dia(json, "2027-01-07");
    expect(jueves).toMatchObject({ texto: "jueves 7 de enero", estado: "disponible" });
    expect(jueves.horas.map((x) => x.hora)).toEqual(["08:00", "09:00", "10:00", "11:00", "12:00", "14:00", "15:00", "16:00", "17:00", "18:00"]);
    expect(jueves.horas[2]).toEqual({
      hora: "10:00",
      texto: "10:00 a. m.",
      mensaje: "Quiero Corte + barba el jueves 7 de enero a las 10:00 a. m.",
    });
    expect(jueves.horas[4]!.texto).toBe("12:00 p. m.");
    // Hoy, a las 9:30 y con una hora de aviso: desde las 11.
    expect(dia(json, "2027-01-06").horas[0]!.hora).toBe("11:00");
  });

  it("una cita quita su hora, y un bloqueo deja el día lleno, no cerrado", async () => {
    h.ocupadas = [cita("2027-01-07T16:00:00Z", 60), cita("2027-01-08T06:00:00Z", 1440, null)];
    const { json } = await pedir("Corte + barba");
    const horas = dia(json, "2027-01-07").horas.map((x) => x.hora);
    expect(horas).not.toContain("10:00");
    // Con 10 min de respiro, la de las 9 (60 min) y la de las 11 ya no caben.
    expect(horas).toEqual(["08:00", "12:00", "14:00", "15:00", "16:00", "17:00", "18:00"]);
    expect(dia(json, "2027-01-08")).toMatchObject({ estado: "lleno", horas: [] });
    expect(dia(json, "2027-01-09")).toMatchObject({ estado: "cerrado", horas: [] });
  });

  it("el domingo corto da Cejas pero no Corte", async () => {
    expect(dia((await pedir("Cejas")).json, "2027-01-10").horas.map((x) => x.hora)).toEqual(["14:00"]);
    expect(dia((await pedir("Corte")).json, "2027-01-10").estado).toBe("cerrado");
  });
});

describe("lo que nunca sale", () => {
  it("ni quién atiende, ni ids, ni enlaces, ni citas", async () => {
    h.ocupadas = [cita("2027-01-07T16:00:00Z", 60)];
    const todo = (await pedir()).texto + (await pedir("Corte")).texto + (await pedir("Tinte")).texto;
    expect(todo).not.toMatch(/Giuber|rs_|sv_|bk_|org_|zoom|secreto|Apagado|ocupad/i);
  });

  it("si la base falla: 503 sin detalles, y no se guarda el fallo", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    h.falla = true;
    const r = await pedir("Corte");
    expect(r.status).toBe(503);
    expect(r.texto).not.toMatch(/postgres|clave/);
    expect(r.headers.get("access-control-allow-origin")).toBe(ORIGEN);
    expect(log).toHaveBeenCalled();
    h.falla = false;
    expect((await pedir("Corte")).status).toBe(200);
  });

  it("muchas visitas seguidas son una sola lectura, y se refresca a los 15 s", async () => {
    await Promise.all(Array.from({ length: 20 }, () => pedir("Corte")));
    expect(h.lecturas).toBe(1);
    vi.setSystemTime(new Date(NOW.getTime() + mod.VIGENCIA_MS + 1));
    await pedir("Corte");
    expect(h.lecturas).toBe(2);
  });
});
