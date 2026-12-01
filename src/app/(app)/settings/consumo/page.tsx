import { redirect } from "next/navigation";
import { getSessionOrNull } from "@/lib/auth/session";
import { cn } from "@/lib/utils";
import { consumoDelMes, GRATIS_AL_MES } from "@/server/whatsapp/consumo";

export const dynamic = "force-dynamic";

function Tile({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="min-w-0 rounded-md border bg-subtle px-3 py-2.5">
      <p className="text-xs font-medium text-text-2">{label}</p>
      <p className="mt-0.5 truncate text-xl font-semibold">{value}</p>
      {hint && <p className="mt-1 text-[11px] text-text-3">{hint}</p>}
    </div>
  );
}

/**
 * Kora — Ajustes → Consumo. Cuántas respuestas lleva el número este mes
 * contra las 1,000 gratis de Meta, y si hace falta un método de pago.
 */
export default async function ConsumoPage() {
  const session = await getSessionOrNull();
  if (!session) redirect("/login");
  const c = await consumoDelMes(session.organizationId);

  return (
    <div className="max-w-2xl space-y-6">
      <div>
        <h3 className="text-[16px] font-bold tracking-tight">Consumo de WhatsApp</h3>
        <p className="mt-1 text-sm text-text-2">
          <span className="capitalize">{c.mes}</span>
          {c.telefono && <> · número {c.telefono}</>}
        </p>
      </div>

      {c.meta.ok ? (
        <Resumen c={c} meta={c.meta} />
      ) : (
        <div className="rounded-md border border-warning-soft bg-warning-tint px-4 py-3 text-sm text-warning-text">
          {c.meta.error}
        </div>
      )}

      <div className="grid grid-cols-2 gap-3">
        <Tile
          label="Clientes que escribieron"
          value={String(c.clientes)}
          hint="Personas distintas este mes"
        />
        <Tile label="Mensajes recibidos" value={String(c.entrantes)} hint="Lo que entra nunca se cobra" />
        {c.meta.ok && (
          <>
            <Tile
              label="Gratis por anuncios"
              value={String(c.meta.anuncios)}
              hint={`No gastan las ${GRATIS_AL_MES.toLocaleString("es-GT")} del mes`}
            />
            <Tile
              label="Cobrado por Meta"
              value={`US$${c.meta.costo.toFixed(2)}`}
              hint={`${c.meta.pagados} mensajes pagados${c.meta.plantillas ? ` · ${c.meta.plantillas} plantillas` : ""}`}
            />
          </>
        )}
      </div>

      <div className="space-y-1.5 text-xs text-text-3">
        <p>
          Cada número tiene {GRATIS_AL_MES.toLocaleString("es-GT")} respuestas gratis al mes. Se reinician el día 1 y
          lo que no se usa no se acumula.
        </p>
        <p>
          Las conversaciones que llegan de un anuncio de clic a WhatsApp son gratis durante 7 días. Los
          recordatorios y promociones (plantillas) se cobran aparte.
        </p>
        <p>Los datos vienen de Meta y se actualizan con unas horas de retraso.</p>
      </div>
    </div>
  );
}

function Resumen({
  c,
  meta,
}: {
  c: Awaited<ReturnType<typeof consumoDelMes>>;
  meta: { servicio: number; restantes: number; proyeccion: number };
}) {
  const pct = Math.min(100, Math.round((meta.servicio / GRATIS_AL_MES) * 100));
  const pasado = meta.servicio >= GRATIS_AL_MES;
  const cerca = !pasado && pct >= 80;
  const seVaAPasar = meta.proyeccion >= GRATIS_AL_MES;
  const mil = GRATIS_AL_MES.toLocaleString("es-GT");

  return (
    <div className="rounded-lg border border-border-strong bg-card p-5 shadow-sm">
      <p className="text-xs font-medium text-text-2">Respuestas enviadas este mes</p>
      <p className="mt-1 text-3xl font-semibold">
        {meta.servicio.toLocaleString("es-GT")}
        <span className="text-base font-medium text-text-3"> de {mil} gratis</span>
      </p>
      <div
        className="mt-3 h-2.5 w-full overflow-hidden rounded-full bg-subtle"
        role="progressbar"
        aria-valuenow={pct}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <div
          className={cn("h-full rounded-full", pasado ? "bg-danger" : cerca ? "bg-warning" : "bg-brand")}
          style={{ width: `${Math.max(pct, meta.servicio > 0 ? 2 : 0)}%` }}
        />
      </div>
      <p className="mt-2 text-sm text-text-2">
        {pasado
          ? `Ya se usaron las ${mil} gratis: desde ahí Meta cobra cada respuesta.`
          : `Quedan ${meta.restantes.toLocaleString("es-GT")} gratis este mes (vas en el día ${c.diaDelMes} de ${c.diasDelMes}).`}
      </p>

      <div
        className={cn(
          "mt-4 rounded-md px-3 py-2.5 text-sm",
          seVaAPasar ? "bg-warning-tint text-warning-text" : "bg-success-tint text-success-text"
        )}
      >
        <p className="font-semibold">
          A este ritmo, el mes termina con unas {meta.proyeccion.toLocaleString("es-GT")} respuestas.
        </p>
        <p className="mt-0.5">
          {seVaAPasar
            ? "Conviene tener un método de pago en Meta para que las respuestas no se corten."
            : "No hace falta método de pago este mes."}
        </p>
      </div>
    </div>
  );
}
