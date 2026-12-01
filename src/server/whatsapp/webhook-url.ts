import { getEnv } from "@/lib/env";

/**
 * Dónde recibe esta instancia los webhooks de Meta.
 *
 * La URL es fija: `APP_BASE_URL` + `/api/webhooks/<canal>/<verify token>`. El
 * verify token hace de segmento secreto de la ruta (capa 1 del webhook) y es
 * el mismo que Meta manda en el handshake, así que la URL se trata como una
 * contraseña y jamás se escribe entera en un log.
 *
 * Única puerta para construirla: la pantalla que la enseña, el registro
 * automático en Meta y el mock la toman de aquí, para que no haya dos formas
 * de armarla que un día dejen de coincidir.
 */
export type WebhookChannel = "wa" | "ig" | "messenger";

/** Ruta (sin origen) del webhook de un canal. */
export function webhookPath(channel: WebhookChannel = "wa"): string {
  return `/api/webhooks/${channel}/${getEnv().META_WEBHOOK_VERIFY_TOKEN}`;
}

/** URL pública completa del webhook de un canal. */
export function webhookUrl(channel: WebhookChannel = "wa"): string {
  const base = getEnv().APP_BASE_URL.replace(/\/$/, "");
  return `${base}${webhookPath(channel)}`;
}

/** El verify token que Meta debe mandar en el handshake de cualquier canal. */
export function webhookVerifyToken(): string {
  return getEnv().META_WEBHOOK_VERIFY_TOKEN;
}

/**
 * Vertical — a dónde debe mandar Meta los mensajes de WhatsApp del número.
 *
 * De fábrica, a este CRM. Con un cerebro externo AL FRENTE (Nea recibe de
 * Meta y releva aquí), a su webhook: `BRAIN_WEBHOOK_URL` con su
 * `BRAIN_WEBHOOK_VERIFY_TOKEN`. Así «Guardar», «Registrar en Meta» y
 * «Desconectar» hacen lo correcto sin que el dueño sepa quién va delante; sin
 * esto, guardar la conexión apuntaba el número al CRM y el agente dejaba de
 * recibir sin ningún error a la vista.
 *
 * Solo cuenta una URL https con token: cualquier otra cosa es «no hay cerebro
 * al frente» y se registra el CRM, que al menos deja los mensajes en la bandeja.
 */
export type MetaWebhookTarget = {
  url: string;
  /** Ruta sin origen: con ella se reconoce un override como «el nuestro». */
  path: string;
  verifyToken: string;
  /** El destino es el cerebro externo, no este CRM. */
  externalBrain: boolean;
  /** Solo host: la URL entera no se enseña ni se escribe en logs. */
  host: string;
};

export function metaWebhookTarget(): MetaWebhookTarget {
  const env = getEnv();
  const raw = env.BRAIN_WEBHOOK_URL?.trim();
  const token = env.BRAIN_WEBHOOK_VERIFY_TOKEN?.trim();
  if (raw && token) {
    try {
      const u = new URL(raw);
      if (u.protocol === "https:") {
        return {
          url: u.toString(),
          path: u.pathname,
          verifyToken: token,
          externalBrain: true,
          host: u.host,
        };
      }
    } catch {
      // Mal escrita: se trata como si no estuviera.
    }
  }
  const url = webhookUrl("wa");
  return {
    url,
    path: webhookPath("wa"),
    verifyToken: webhookVerifyToken(),
    externalBrain: false,
    host: new URL(url).host,
  };
}
