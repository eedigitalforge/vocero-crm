import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Vertical — con un cerebro externo AL FRENTE (Nea recibe de Meta y releva al
 * CRM), guardar la conexión registra en el número el webhook de ese cerebro,
 * no el del CRM. Sin esto, «Guardar» apuntaba el número al CRM y el agente
 * dejaba de recibir sin ningún error a la vista.
 */

const env = vi.hoisted(() => ({
  APP_BASE_URL: "https://crm.ejemplo.test/",
  META_WEBHOOK_VERIFY_TOKEN: "verify-token-xyz",
  META_GRAPH_BASE_URL: "https://graph.facebook.com",
  META_GRAPH_API_VERSION: "v25.0",
  BRAIN_WEBHOOK_URL: undefined as string | undefined,
  BRAIN_WEBHOOK_VERIFY_TOKEN: undefined as string | undefined,
}));
vi.mock("@/lib/env", () => ({ getEnv: () => env }));

import {
  registerWebhookForNumber,
  unregisterWebhookForNumber,
} from "@/server/whatsapp/connect";
import { metaWebhookTarget } from "@/server/whatsapp/webhook-url";

const URL_CRM = "https://crm.ejemplo.test/api/webhooks/wa/verify-token-xyz";
const URL_NEA = "https://agente.ejemplo.test/webhook";

beforeEach(() => {
  env.BRAIN_WEBHOOK_URL = URL_NEA;
  env.BRAIN_WEBHOOK_VERIFY_TOKEN = "token-de-nea";
});

describe("a dónde manda Meta los mensajes del número", () => {
  it("de fábrica, a este CRM", () => {
    env.BRAIN_WEBHOOK_URL = undefined;
    env.BRAIN_WEBHOOK_VERIFY_TOKEN = undefined;
    expect(metaWebhookTarget()).toEqual({
      url: URL_CRM,
      path: "/api/webhooks/wa/verify-token-xyz",
      verifyToken: "verify-token-xyz",
      externalBrain: false,
      host: "crm.ejemplo.test",
    });
  });

  it("con cerebro externo al frente, a su webhook y con SU verify token", () => {
    expect(metaWebhookTarget()).toEqual({
      url: URL_NEA,
      path: "/webhook",
      verifyToken: "token-de-nea",
      externalBrain: true,
      host: "agente.ejemplo.test",
    });
  });

  it.each([
    ["sin token", URL_NEA, ""],
    ["sin https", "http://agente.ejemplo.test/webhook", "token-de-nea"],
    ["mal escrita", "agente ejemplo", "token-de-nea"],
    ["solo espacios", "   ", "token-de-nea"],
  ])("una configuración a medias (%s) cae al CRM: los mensajes al menos entran", (_caso, url, token) => {
    env.BRAIN_WEBHOOK_URL = url;
    env.BRAIN_WEBHOOK_VERIFY_TOKEN = token;
    expect(metaWebhookTarget()).toMatchObject({ url: URL_CRM, externalBrain: false });
  });
});

describe("registro del webhook del cerebro externo", () => {
  const fetchMock = vi.fn();
  const respond = (data: unknown, status = 200) =>
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(data), { status }));
  const call = (i: number) => {
    const [url, init] = fetchMock.mock.calls[i]! as [string, RequestInit];
    return {
      url,
      method: init.method,
      body: init.body ? JSON.parse(String(init.body)) : undefined,
    };
  };
  const registrar = () => {
    const t = metaWebhookTarget();
    return registerWebhookForNumber({
      wabaId: "111",
      phoneNumberId: "222",
      token: "EAAG-token",
      webhookUrl: t.url,
      verifyToken: t.verifyToken,
      externalBrain: t.externalBrain,
    });
  };

  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockReset();
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("pone en el NÚMERO el webhook del cerebro y dice a qué host quedó", async () => {
    respond({ data: [{ whatsapp_business_api_data: { id: "app-1" } }] }); // sin override en la WABA
    respond({ success: true }); // suscripción
    respond({ success: true }); // override del número
    respond({ webhook_configuration: { phone_number: URL_NEA, application: "https://x.test/w" } });

    expect(await registrar()).toEqual({
      ok: true,
      appWithoutWebhook: false,
      externalBrainHost: "agente.ejemplo.test",
    });
    expect(call(2)).toMatchObject({
      url: "https://graph.facebook.com/v25.0/222",
      method: "POST",
      body: {
        webhook_configuration: { override_callback_uri: URL_NEA, verify_token: "token-de-nea" },
      },
    });
  });

  it("con un override AJENO en la WABA registra igual en el número y no toca la WABA", async () => {
    // La cuenta enruta a otro sistema (otros números). El número de este
    // negocio lo atiende su agente: el override del número solo le afecta a él.
    respond({
      data: [{ override_callback_uri: "https://otro-sistema.test/api/webhooks/wa/abc" }],
    });
    respond({ success: true }); // override del número
    respond({ webhook_configuration: { phone_number: URL_NEA, application: "https://x.test/w" } });

    expect(await registrar()).toMatchObject({ ok: true, externalBrainHost: "agente.ejemplo.test" });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    // Ningún POST a subscribed_apps: sin cuerpo BORRARÍA el override ajeno.
    const postsAWaba = fetchMock.mock.calls.filter(
      ([url, init]) =>
        String(url).endsWith("/111/subscribed_apps") && (init as RequestInit).method === "POST"
    );
    expect(postsAWaba).toHaveLength(0);
  });

  it("sin cerebro al frente, un override ajeno en la WABA se sigue respetando", async () => {
    env.BRAIN_WEBHOOK_URL = undefined;
    env.BRAIN_WEBHOOK_VERIFY_TOKEN = undefined;
    respond({ data: [{ override_callback_uri: "https://otro-sistema.test/hook" }] });
    respond({ webhook_configuration: {} }); // el número no tenía el nuestro

    expect(await registrar()).toEqual({
      ok: true,
      skipped: "waba_override",
      host: "otro-sistema.test",
    });
  });

  it("al desconectar quita del número el webhook del cerebro, que es el que puso", async () => {
    respond({ webhook_configuration: { phone_number: URL_NEA } });
    respond({ success: true });

    await unregisterWebhookForNumber({
      phoneNumberId: "222",
      token: "EAAG-token",
      webhookPath: metaWebhookTarget().path,
    });
    expect(call(1)).toMatchObject({
      url: "https://graph.facebook.com/v25.0/222",
      method: "POST",
      body: { webhook_configuration: { override_callback_uri: "" } },
    });
  });
});
