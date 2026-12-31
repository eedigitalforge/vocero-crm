import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ahoritaEncendido, primeraParaYa } from "@/server/agenda/ahorita";
import { comoSeDice, llegadaDe } from "@/server/agenda/llegadas";
import { freeSlotsForResource, type BusyBlock } from "@/server/agenda/resource-availability";
import { isFreeAt } from "@/server/agenda/resource-booking";
import { DEFAULT_CALENDAR_SETTINGS, type CalendarSettings } from "@/server/agenda/settings";
import * as llegadas from "@/app/api/bot/dueno/llegadas/route";

/** La agenda de El Quetzal un martes: 8 a 1 y 2 a 7, horas en punto, 10 min entre clientes. */
const settings: CalendarSettings = {
  ...DEFAULT_CALENDAR_SETTINGS,
  weeklyHours: { tue: [{ start: "08:00", end: "13:00" }, { start: "14:00", end: "19:00" }], wed: [{ start: "08:00", end: "13:00" }] },
  slotMinutes: 60,
  bufferMinutes: 10,
  minNoticeHours: 0,
  maxDaysAhead: 14,
  timezone: "America/Guatemala",
};
const CORTE = 35;
const CON_BARBA = 60;
const resource = { id: "r1", weeklyHours: null };
const a = (hhmm: string, dia = "2027-01-05") => new Date(`${dia}T${hhmm}:00-06:00`);
const ocupado = (hhmm: string, min: number): BusyBlock => ({
  resourceId: "r1",
  startMs: a(hhmm).getTime(),
  endMs: a(hhmm).getTime() + (min + 10) * 60_000,
});
const hora = (iso: string) =>
  new Intl.DateTimeFormat("en-GB", { timeZone: "America/Guatemala", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
const libres = (now: string, min: number, busy: BusyBlock[] = [], s = settings, dia = "2027-01-05") =>
  freeSlotsForResource({ settings: s, resource, durationMinutes: min, busy, fromISO: dia, toISO: dia, now: a(now) }).map((x) => hora(x.startUtc));
const vale = (now: string, start: string, min: number, busy: BusyBlock[] = []) =>
  isFreeAt({ settings, resource, durationMinutes: min, busy, startUtc: a(start).toISOString(), now: a(now) });

beforeEach(() => vi.stubEnv("AGENDA_AHORITA", "on"));
afterEach(() => vi.unstubAllEnvs());

describe("ahorita", () => {
  it("2:10 y está libre: 2:15, sin perder las horas en punto", () => {
    expect(libres("14:10", CORTE)).toEqual(["14:15", "15:00", "16:00", "17:00", "18:00"]);
  });
  it("apagado, o con anticipación mínima, solo horas en punto", () => {
    expect(libres("14:10", CORTE, [], { ...settings, minNoticeHours: 2 })).toEqual(["17:00", "18:00"]);
    vi.stubEnv("AGENDA_AHORITA", "");
    expect(ahoritaEncendido()).toBe(false);
    expect(libres("14:10", CORTE)).toEqual(["15:00", "16:00", "17:00", "18:00"]);
    expect(vale("14:10", "14:15", CORTE)).toBe(false);
  });
  it("con cita a las 3: el corte cabe, corte + barba no", () => {
    expect(libres("14:10", CORTE, [ocupado("15:00", CORTE)])[0]).toBe("14:15");
    expect(libres("14:10", CON_BARBA, [ocupado("15:00", CORTE)])[0]).toBe("16:00");
  });
  it("si está atendiendo a alguien, no se ofrece ahorita", () => {
    expect(libres("14:10", CORTE, [ocupado("14:00", CORTE)])[0]).toBe("15:00");
  });
  it("ni en el almuerzo ni si termina después de cerrar", () => {
    expect(libres("12:20", CORTE)[0]).toBe("12:25");
    expect(libres("12:20", CON_BARBA)[0]).toBe("14:00");
    expect(libres("13:20", CORTE)[0]).toBe("14:00");
    expect(libres("18:20", CORTE)).toEqual(["18:25"]);
    expect(libres("18:21", CORTE)).toEqual([]);
    expect(libres("07:30", CORTE)[0]).toBe("08:00");
  });
  it("no pone una hora pegada a la que ya está libre", () => {
    expect(libres("14:52", CORTE)[0]).toBe("15:00");
    expect(libres("14:57", CORTE)[0]).toBe("15:00");
    expect(libres("15:01", CORTE)[0]).toBe("15:10");
  });
  it("mañana sigue en horas en punto", () => {
    expect(libres("14:10", CORTE, [], settings, "2027-01-06")).toEqual(["08:00", "09:00", "10:00", "11:00", "12:00"]);
  });
});

describe("las horas se acomodan", () => {
  it("entró alguien a las 2:15 a corte + barba: la siguiente es al desocuparse, no hasta las 4", () => {
    expect(libres("14:20", CORTE, [ocupado("14:15", CON_BARBA)])).toEqual(["15:25", "16:00", "17:00", "18:00"]);
  });
  it("sin respiro entre clientes, justo al terminar", () => {
    const sin = { ...settings, bufferMinutes: 0 };
    const b = { resourceId: "r1", startMs: a("14:15").getTime(), endMs: a("15:15").getTime() };
    expect(libres("14:20", CORTE, [b], sin)[0]).toBe("15:15");
  });
  it("lo ocupado que no pisa una hora en punto no agrega nada", () => {
    expect(libres("14:12", CORTE, [ocupado("14:10", CORTE)])).toEqual(["15:00", "16:00", "17:00", "18:00"]);
  });
  it("un día cerrado o bloqueado completo no abre horas", () => {
    expect(libres("14:10", CORTE, [{ resourceId: null, startMs: a("00:00").getTime(), endMs: a("00:00").getTime() + 86_400_000 }])).toEqual([]);
  });
  it("lo de otro barbero no estorba", () => {
    expect(libres("14:10", CORTE, [{ ...ocupado("14:00", CON_BARBA), resourceId: "otro" }])[0]).toBe("14:15");
  });
});

describe("el sí llega unos minutos después", () => {
  it("las 2:15 valen hasta las 2:30 si siguen libres", () => {
    expect(vale("14:17", "14:15", CORTE)).toBe(true);
    expect(vale("14:30", "14:15", CORTE)).toBe(true);
    expect(vale("14:31", "14:15", CORTE)).toBe(false);
    expect(vale("14:17", "14:15", CORTE, [ocupado("14:15", CORTE)])).toBe(false);
  });
  it("al volver a consultar no se le pierde la que aceptó", () => {
    const con = (now: string, conservar: string, busy: BusyBlock[] = []) =>
      freeSlotsForResource({ settings, resource, durationMinutes: CORTE, busy, fromISO: "2027-01-05", toISO: "2027-01-05", now: a(now), conservar: a(conservar).toISOString() }).map((x) => hora(x.startUtc));
    expect(con("14:18", "14:15")).toEqual(["14:15", "14:25", "15:00", "16:00", "17:00", "18:00"]);
    expect(con("14:40", "14:15")[0]).toBe("14:45");
    expect(con("14:18", "14:15", [ocupado("14:15", CORTE)])[0]).toBe("15:00");
    expect(con("14:10", "14:15").filter((h) => h === "14:15")).toHaveLength(1);
  });
  it("una hora rara que nadie ofreció no se aparta", () => {
    expect(vale("14:10", "14:12", CORTE)).toBe(false);
    expect(vale("14:10", "14:35", CORTE)).toBe(false);
    expect(vale("14:10", "15:20", CORTE)).toBe(false);
  });
});

it("al agente se le dice si hay lugar para ya", () => {
  const s = (h: string) => ({ startUtc: a(h).toISOString() });
  expect(primeraParaYa([s("14:15"), s("15:00")], a("14:10"))?.startUtc).toBe(s("14:15").startUtc);
  expect(primeraParaYa([s("15:00")], a("14:52"))?.startUtc).toBe(s("15:00").startUtc);
  expect(primeraParaYa([s("15:00")], a("14:10"))).toBeNull();
});

describe("quien entra sin cita", () => {
  it("se reconoce por la nota", () => {
    expect(llegadaDe("Llegó sin cita · Juan")).toEqual({ nombre: "Juan" });
    expect(llegadaDe("Llegó sin cita")).toEqual({ nombre: null });
    expect(llegadaDe("Agendada desde la página")).toBeNull();
    expect(llegadaDe(null)).toBeNull();
  });
  it("«corte más barba» es Corte + barba", () => {
    expect(comoSeDice("corte más barba")).toBe("corte + barba");
    expect(comoSeDice("Corte mas barba")).toBe("Corte + barba");
    expect(comoSeDice("mascarilla")).toBe("mascarilla");
    expect(comoSeDice(null)).toBe("");
  });
  it("apuntarlo exige la llave y el interruptor", async () => {
    vi.stubEnv("AGENDA", "on");
    vi.stubEnv("BOT_API_KEY", "una-llave-de-prueba-larga");
    const pedir = (h: Record<string, string> = {}) =>
      new Request("https://crm.ejemplo.com/x", { method: "POST", body: "{}", headers: { "Content-Type": "application/json", ...h } });
    expect((await llegadas.POST(pedir()))!.status).toBe(401);
    vi.stubEnv("AGENDA_AHORITA", "off");
    const r = (await llegadas.POST(pedir({ "X-API-Key": "una-llave-de-prueba-larga" })))!;
    expect(r.status).toBe(404);
    expect((await r.json()).error.code).toBe("no_activado");
  });
});
