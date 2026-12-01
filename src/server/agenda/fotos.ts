import { stat, rm } from "node:fs/promises";
import { eq } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { scoped } from "@/lib/db/tenant";
import { fotoAsset, sniffFotoMime, ubicacionAsset, type Ubicacion } from "@/lib/tarjeta-barbero";
import { mediaFilePath, readMediaFile, saveMediaFile } from "@/server/whatsapp/media";

/**
 * Kora — La foto de cada barbero vive en el volumen de adjuntos
 * (MEDIA_DIR/<org>/recurso-foto-<id>), sin columna nueva en la base: existe o
 * no existe el archivo.
 */

export async function recursoDeLaOrg(organizationId: string, resourceId: string): Promise<boolean> {
  const rows = await getDb()
    .select({ id: schema.agendaResource.id })
    .from(schema.agendaResource)
    .where(scoped(schema.agendaResource.organizationId, organizationId, eq(schema.agendaResource.id, resourceId)))
    .limit(1);
  return rows.length > 0;
}

export type Foto = { data: Buffer; mimeType: "image/jpeg" | "image/png"; version: number };

/** La foto del barbero, o null si no tiene (o el archivo se perdió). */
export async function leerFoto(organizationId: string, resourceId: string): Promise<Foto | null> {
  try {
    const asset = fotoAsset(resourceId);
    const [data, info] = await Promise.all([
      readMediaFile(organizationId, asset),
      stat(mediaFilePath(organizationId, asset)),
    ]);
    const mimeType = sniffFotoMime(data);
    if (!mimeType) return null;
    return { data, mimeType, version: Math.floor(info.mtimeMs) };
  } catch {
    return null;
  }
}

/** Versión de la foto (para refrescar la vista previa) o null si no tiene. */
export async function versionFoto(organizationId: string, resourceId: string): Promise<number | null> {
  try {
    const info = await stat(mediaFilePath(organizationId, fotoAsset(resourceId)));
    return Math.floor(info.mtimeMs);
  } catch {
    return null;
  }
}

export async function guardarFoto(organizationId: string, resourceId: string, data: Uint8Array): Promise<void> {
  await saveMediaFile(organizationId, fotoAsset(resourceId), data);
}

export async function borrarFoto(organizationId: string, resourceId: string): Promise<void> {
  await rm(mediaFilePath(organizationId, fotoAsset(resourceId)), { force: true });
}

/* ---------- Ubicación del barbero (Kora) ---------- */

/** Dónde atiende el barbero: texto corto + enlace de Google Maps. */
export async function leerUbicacion(organizationId: string, resourceId: string): Promise<Ubicacion> {
  try {
    const raw = JSON.parse((await readMediaFile(organizationId, ubicacionAsset(resourceId))).toString("utf8")) as Partial<Ubicacion>;
    return {
      ubicacion: typeof raw.ubicacion === "string" && raw.ubicacion.trim() ? raw.ubicacion.trim() : null,
      mapsUrl: typeof raw.mapsUrl === "string" && raw.mapsUrl.trim() ? raw.mapsUrl.trim() : null,
    };
  } catch {
    return { ubicacion: null, mapsUrl: null };
  }
}

export async function guardarUbicacion(organizationId: string, resourceId: string, u: Ubicacion): Promise<void> {
  await saveMediaFile(organizationId, ubicacionAsset(resourceId), Buffer.from(JSON.stringify(u), "utf8"));
}
