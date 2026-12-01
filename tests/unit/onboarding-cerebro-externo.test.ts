import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { getDb } from "@/lib/db";
import { schema } from "@/lib/db";
import type { BrainHealthDto } from "@/lib/brain-status";

/**
 * Vertical — la guía de inicio cuando contesta un cerebro externo (Nea).
 *
 * Con `BOT_API_KEY`, el paso de IA no manda a Ajustes → IA ni hay botón
 * «Encender»: pedirlos dejaría dos cerebros contestando. «Listo» es que el
 * cerebro externo esté en línea (su `/health`) o haya llamado hace poco.
 */

const getBrainHealth = vi.hoisted(() => vi.fn<() => Promise<BrainHealthDto | null>>());
const botLastSeenAt = vi.hoisted(() => vi.fn<() => Date | null>());
vi.mock("@/server/bot/status", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/bot/status")>()),
  getBrainHealth,
  botLastSeenAt,
}));
vi.mock("@/lib/ai/provider", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ai/provider")>()),
  estadoIaDe: vi.fn(async () => ({ activa: false, motivo: "sin_configurar" })),
}));

import { onboardingStatus } from "@/server/onboarding/status";
import { guideFrom } from "@/server/onboarding/guide";

const rows = new Map<unknown, unknown[]>();
const db = {
  select: () => ({
    from: (table: unknown) => {
      const query = {
        where: () => query,
        limit: () => query,
        then: (resolve: (value: unknown[]) => unknown) =>
          Promise.resolve(rows.get(table) ?? []).then(resolve),
      };
      return query;
    },
  }),
} as unknown as ReturnType<typeof getDb>;

const enLinea = (reachable: boolean): BrainHealthDto => ({
  reachable,
  host: "agente:8000",
  checkedAt: new Date().toISOString(),
});

beforeEach(() => {
  rows.clear();
  vi.stubEnv("AGENDA", "");
  vi.stubEnv("BOT_API_KEY", "k".repeat(32));
  vi.stubEnv("BRAIN_HEALTH_URL", "http://agente:8000/health");
  // El perfil que deja `sembrar`: configurado y con el agente incluido APAGADO.
  rows.set(schema.agentProfile, [{ name: "Toño", instructions: "Agenda citas.", enabled: false }]);
  rows.set(schema.metaCredentials, [{ status: "connected" }]);
  getBrainHealth.mockResolvedValue(enLinea(true));
  botLastSeenAt.mockReturnValue(null);
});
afterEach(() => vi.unstubAllEnvs());

describe("guía de inicio con cerebro externo", () => {
  it("con el cerebro en línea el paso de IA está listo y el agente cuenta como contestando", async () => {
    const status = await onboardingStatus("org_1", db);
    expect(status.externalBrain).toBe(true);
    expect(status.enabled).toBe(true);
    const ai = status.steps.find((s) => s.key === "ai");
    expect(ai).toMatchObject({ status: "ready", href: "/agent", problem: null });
  });

  it("no manda a Ajustes → IA: ahí se encendería un segundo cerebro", async () => {
    const guide = guideFrom(await onboardingStatus("org_1", db));
    const ai = guide.steps.find((s) => s.key === "ai");
    expect(ai?.href).toBe("/agent");
    expect(ai?.description).toMatch(/dos respuestas/);
    expect(guide).toMatchObject({ complete: true, enabled: true, externalBrain: true });
  });

  it("con el cerebro caído el paso queda pendiente y dice por qué", async () => {
    getBrainHealth.mockResolvedValue(enLinea(false));
    // Aunque haya llamado hace poco: un /health caído manda.
    botLastSeenAt.mockReturnValue(new Date());
    const status = await onboardingStatus("org_1", db);
    expect(status.enabled).toBe(false);
    expect(status.steps.find((s) => s.key === "ai")).toMatchObject({
      status: "pending",
      problem: expect.stringMatching(/no responde/),
    });
  });

  it("sin BRAIN_HEALTH_URL basta con que haya llamado en las últimas 24 h", async () => {
    getBrainHealth.mockResolvedValue(null);
    expect((await onboardingStatus("org_1", db)).enabled).toBe(false);
    botLastSeenAt.mockReturnValue(new Date(Date.now() - 60_000));
    expect((await onboardingStatus("org_1", db)).enabled).toBe(true);
    botLastSeenAt.mockReturnValue(new Date(Date.now() - 25 * 60 * 60 * 1000));
    expect((await onboardingStatus("org_1", db)).enabled).toBe(false);
  });

  it("sin BOT_API_KEY la guía es la de fábrica", async () => {
    vi.stubEnv("BOT_API_KEY", "");
    const status = await onboardingStatus("org_1", db);
    expect(status.externalBrain).toBe(false);
    expect(status.steps.find((s) => s.key === "ai")?.href).toBe("/settings/ai");
    expect(guideFrom(status).steps.find((s) => s.key === "ai")?.title).toBe(
      "Vincula tu proveedor de IA"
    );
  });
});
