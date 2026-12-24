"use client";

import { useEffect, useMemo, useState } from "react";
import { createClient } from "../../lib/supabase/client";
import type { Database } from "../../lib/supabase/database.types";

const BUCKET = "tenant-photos";
const MAX_PHOTOS = 5;

type TenantPhoto = Database["public"]["Tables"]["tenant_photos"]["Row"];

function formatBytes(bytes: number) {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function compressImage(file: File) {
  return new Promise<Blob>((resolve, reject) => {
    const image = new Image();
    const sourceUrl = URL.createObjectURL(file);

    image.onload = () => {
      URL.revokeObjectURL(sourceUrl);
      try {
        const scale = Math.min(1, 1200 / image.naturalWidth);
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));

        const context = canvas.getContext("2d");
        if (!context) {
          reject(new Error("No se pudo preparar la imagen para comprimir."));
          return;
        }

        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        canvas.toBlob((blob) => {
          if (!blob) {
            reject(new Error("No se pudo convertir la imagen a WebP."));
          } else if (blob.type !== "image/webp") {
            reject(new Error("Este navegador no pudo generar imágenes WebP."));
          } else {
            resolve(blob);
          }
        }, "image/webp", 0.8);
      } catch {
        reject(new Error("No se pudo procesar la imagen seleccionada."));
      }
    };

    image.onerror = () => {
      URL.revokeObjectURL(sourceUrl);
      reject(new Error("No se pudo leer la imagen seleccionada."));
    };
    image.src = sourceUrl;
  });
}

export default function TenantGalleryManager({ tenantId }: { tenantId: string }) {
  const supabase = useMemo(() => createClient(), []);
  const [photos, setPhotos] = useState<TenantPhoto[]>([]);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState("");
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    let active = true;
    const loadPhotos = async () => {
      setLoading(true);
      const { data, error: loadError } = await supabase
        .from("tenant_photos")
        .select("*")
        .eq("tenant_id", tenantId)
        .order("created_at");

      if (!active) return;
      if (loadError) setError(loadError.message);
      else setPhotos(data);
      setLoading(false);
    };

    void loadPhotos();
    return () => {
      active = false;
    };
  }, [supabase, tenantId]);

  useEffect(() => {
    if (!selectedFile) {
      setPreviewUrl("");
      return;
    }

    const url = URL.createObjectURL(selectedFile);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [selectedFile]);

  async function uploadPhoto() {
    if (!selectedFile || uploading) return;
    setError("");
    setNotice("");

    if (photos.length >= MAX_PHOTOS) {
      setError("Este negocio ya tiene el máximo de 5 fotos.");
      return;
    }

    setUploading(true);
    try {
      const compressed = await compressImage(selectedFile);
      const objectPath = `${tenantId}/${crypto.randomUUID()}.webp`;
      const { data: reservedPhoto, error: reserveError } = await supabase
        .from("tenant_photos")
        .insert({ tenant_id: tenantId, object_path: objectPath })
        .select("*")
        .single();

      if (reserveError) {
        if (reserveError.code === "23514") {
          throw new Error("Este negocio ya tiene el máximo de 5 fotos.");
        }
        throw new Error(reserveError.message);
      }

      const { error: uploadError } = await supabase.storage
        .from(BUCKET)
        .upload(objectPath, compressed, {
          contentType: "image/webp",
          upsert: false,
        });

      if (uploadError) {
        const { error: cleanupError } = await supabase
          .from("tenant_photos")
          .delete()
          .eq("id", reservedPhoto.id)
          .eq("tenant_id", tenantId);
        if (cleanupError) {
          setPhotos((current) => [...current, reservedPhoto]);
          throw new Error(
            `Falló la subida: ${uploadError.message}. También falló la limpieza de la reserva: ${cleanupError.message}`,
          );
        }
        throw new Error(uploadError.message);
      }

      setPhotos((current) => [...current, reservedPhoto]);
      setNotice(`Foto optimizada de ${formatBytes(selectedFile.size)} a ${formatBytes(compressed.size)}.`);
      setSelectedFile(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "No se pudo comprimir y subir la foto.");
    } finally {
      setUploading(false);
    }
  }

  async function deletePhoto(photo: TenantPhoto) {
    if (deletingId || !window.confirm("¿Eliminar esta foto de la galería?")) return;
    setError("");
    setNotice("");
    setDeletingId(photo.id);

    try {
      const { error: storageError } = await supabase.storage
        .from(BUCKET)
        .remove([photo.object_path]);
      if (storageError) throw new Error(storageError.message);

      const { error: databaseError } = await supabase
        .from("tenant_photos")
        .delete()
        .eq("id", photo.id)
        .eq("tenant_id", tenantId);
      if (databaseError) {
        throw new Error(
          `El archivo se borró de Storage, pero no se pudo quitar su referencia: ${databaseError.message}`,
        );
      }

      setPhotos((current) => current.filter((item) => item.id !== photo.id));
      setNotice("Foto eliminada.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "No se pudo eliminar la foto.");
    } finally {
      setDeletingId(null);
    }
  }

  const full = photos.length >= MAX_PHOTOS;

  return (
    <section className="management-card tenant-gallery-manager">
      <header className="tenant-gallery-heading">
        <div>
          <h3>Galería de fotos</h3>
          <p>{photos.length} / {MAX_PHOTOS} fotos</p>
        </div>
      </header>

      <label className="tenant-gallery-file">
        <span>Elegí una imagen para previsualizarla</span>
        <input
          type="file"
          accept="image/*"
          disabled={loading || full || uploading}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0] ?? null;
            setError("");
            setNotice("");
            if (file && !file.type.startsWith("image/")) {
              setSelectedFile(null);
              setError("Seleccioná un archivo de imagen.");
              event.currentTarget.value = "";
              return;
            }
            setSelectedFile(file);
          }}
        />
      </label>

      {previewUrl && selectedFile && (
        <div className="tenant-gallery-preview">
          <img src={previewUrl} alt="Vista previa de la foto seleccionada" />
          <span>{formatBytes(selectedFile.size)} originales</span>
        </div>
      )}

      <button
        className="tenant-gallery-upload"
        type="button"
        onClick={() => void uploadPhoto()}
        disabled={loading || full || !selectedFile || uploading}
      >
        {uploading ? "Comprimiendo y subiendo…" : "Comprimir y subir"}
      </button>
      {full && <p className="tenant-gallery-hint">Ya alcanzaste el máximo de fotos.</p>}
      {error && <p className="tenant-gallery-message error" role="alert">{error}</p>}
      {notice && <p className="tenant-gallery-message" role="status">{notice}</p>}

      {loading ? (
        <p className="tenant-gallery-hint">Cargando galería…</p>
      ) : photos.length > 0 ? (
        <div className="tenant-gallery-admin-grid">
          {photos.map((photo, index) => {
            const imageUrl = supabase.storage.from(BUCKET).getPublicUrl(photo.object_path).data.publicUrl;
            return (
              <article className="tenant-gallery-admin-item" key={photo.id}>
                <img src={imageUrl} alt={`Foto ${index + 1} del negocio`} />
                <button
                  type="button"
                  onClick={() => void deletePhoto(photo)}
                  disabled={deletingId !== null}
                  aria-label={`Eliminar foto ${index + 1}`}
                >
                  {deletingId === photo.id ? "Eliminando…" : "Eliminar"}
                </button>
              </article>
            );
          })}
        </div>
      ) : (
        <p className="tenant-gallery-hint">Todavía no hay fotos en la galería.</p>
      )}
    </section>
  );
}
