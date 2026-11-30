import { useCallback, useEffect, useState } from "react";
import { Camera } from "lucide-react";
import { supabase } from "../lib/supabase";
import { maxPhotoAttachments, photoAccept, preparePhoto, uploadErrorMessage } from "../lib/photoUpload";

const bucket = "supervisor-training-photos";
export const isTrainingVisit = (purpose: string) => purpose === "Training" || purpose === "Training / coaching";

export default function TrainingVisitPhoto({ visitId }: { visitId: string }) {
  const [photos, setPhotos] = useState<{ path: string; url: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  const loadPhotos = useCallback(async () => {
    if (!supabase) return [];
    const storage = supabase.storage.from(bucket);
    const { data, error } = await storage.list(visitId, { limit: maxPhotoAttachments, sortBy: { column: "name", order: "asc" } });
    if (error) throw error;
    const paths = (data ?? []).filter(file => /^photo(-[1-5])?$/.test(file.name)).map(file => `${visitId}/${file.name}`);
    return Promise.all(paths.map(async (path) => {
      const { data } = await storage.createSignedUrl(path, 900);
      return { path, url: data?.signedUrl ?? "" };
    }));
  }, [visitId]);

  useEffect(() => {
    let active = true;
    void loadPhotos().then((next) => { if (active) setPhotos(next); })
      .catch((error) => { if (active) setMessage(uploadErrorMessage(error, "Training photos could not be loaded.")); });
    return () => { active = false; };
  }, [loadPhotos]);

  async function savePhotos(files: File[], replacementPath?: string) {
    if (!supabase || !files.length || busy) return;
    setBusy(true);
    setMessage("");
    try {
      const storage = supabase.storage.from(bucket);
      const existing = await loadPhotos();
      const slots = Array.from({ length: maxPhotoAttachments }, (_, index) => `${visitId}/photo${index ? `-${index}` : ""}`);
      const available = replacementPath ? [replacementPath] : slots.filter(path => !existing.some(photo => photo.path === path));
      const messages: string[] = [];
      if (files.length > available.length) messages.push(`A training visit can have up to ${maxPhotoAttachments} photos.`);
      let saved = 0;
      for (const [index, file] of files.slice(0, available.length).entries()) {
        try {
          const ready = await preparePhoto(file, { allowGif: true });
          const { error } = await storage.upload(available[index], ready, { upsert: Boolean(replacementPath), contentType: ready.type, cacheControl: "0" });
          if (error) throw error;
          saved += 1;
        } catch (error) {
          messages.push(`${file.name}: ${uploadErrorMessage(error, "The photo could not be saved.")}`);
        }
      }
      setPhotos(await loadPhotos());
      if (saved) messages.unshift(`${saved} training ${saved === 1 ? "photo" : "photos"} saved.`);
      setMessage(messages.join(" "));
    } catch (error) {
      setMessage(uploadErrorMessage(error, "The training photo could not be saved."));
    } finally { setBusy(false); }
  }

  return <section className="training-visit-photo">
    <h3>Training photos <small>(optional)</small></h3>
    {photos.map(({ path, url }, index) => <div key={path}>
      {url && <a href={url} target="_blank" rel="noreferrer"><img src={url} alt={`Training visit photo ${index + 1}`}/><span>Open photo {index + 1}</span></a>}
      <label>Replace photo {index + 1}
        <input type="file" accept={photoAccept} disabled={busy} onChange={event => {
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = "";
          void savePhotos(files, path);
        }}/>
      </label>
    </div>)}
    <label><Camera size={16}/> {busy ? "Saving photos…" : "Add photos"}
      <input aria-label="Choose training photos" type="file" accept={photoAccept} multiple
        disabled={busy || photos.length >= maxPhotoAttachments} onChange={event => {
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = "";
          void savePhotos(files);
        }}/>
    </label>
    {message && <p role="status">{message}</p>}
  </section>;
}
