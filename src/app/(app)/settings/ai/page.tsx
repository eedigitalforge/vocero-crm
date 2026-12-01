import { AiClient } from "@/components/settings/ai-client";
import { isBotKeyConfigured } from "@/server/bot/auth";

export const dynamic = "force-dynamic";

export default function AiSettingsPage() {
  return (
    <>
      {/* Vertical: con cerebro externo (BOT_API_KEY), una llave pegada aquí
          más el interruptor del Agente son un segundo cerebro contestando. */}
      {isBotKeyConfigured() && (
        <div
          role="note"
          data-aviso-cerebro-externo
          className="mb-6 max-w-2xl rounded-lg border border-warning-soft bg-warning-tint px-4 py-3 text-sm text-warning-text"
        >
          <p className="font-medium">En esta instalación contesta un agente externo</p>
          <p className="mt-1">
            Tu agente (Nea) usa su propia llave de IA, que vive en sus variables.
            No necesitas pegar una aquí. Si guardas una y enciendes el agente
            incluido, tus clientes recibirían dos respuestas al mismo mensaje.
          </p>
        </div>
      )}
      <AiClient />
    </>
  );
}
