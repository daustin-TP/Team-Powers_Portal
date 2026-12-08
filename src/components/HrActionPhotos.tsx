import { useEffect, useRef, useState } from "react";
import { supabase } from "../lib/supabase";
import { preparePhoto, uploadErrorMessage } from "../lib/photoUpload";
import PhotoPickers from "./PhotoPickers";

const bucket = "hr-action-photos";
type Photo = { id: string | null; name: string; created_at: string | null };

export default function HrActionPhotos({ actionId, canAttach }: { actionId: string; canAttach: boolean }) {
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [opening, setOpening] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [preview, setPreview] = useState("");
  const uploadingRef = useRef(false);
  const previewRef = useRef("");
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (previewRef.current) URL.revokeObjectURL(previewRef.current);
    };
  }, []);

  useEffect(() => {
    if (!supabase) { setLoading(false); return; }
    let active = true;
    setLoading(true);
    void supabase.storage.from(bucket).list(actionId, {
      limit: 1000, sortBy: { column: "created_at", order: "desc" },
    }).then(({ data, error }) => {
      if (!active) return;
      setLoading(false);
      if (error) setError("Attached photos could not be loaded.");
      else setPhotos((data ?? []).filter(photo => photo.id));
    });
    return () => { active = false; };
  }, [actionId, revision]);

  async function attach(file: File) {
    if (!supabase || !canAttach || uploadingRef.current) return;
    uploadingRef.current = true;
    setUploading(true);
    setError("");
    setMessage("");
    try {
      const photo = await preparePhoto(file, { forceJpeg: true, maxEdge: 2800 });
      const path = `${actionId}/${crypto.randomUUID()}.jpg`;
      const { error } = await supabase.storage.from(bucket).upload(path, photo, { contentType: photo.type, upsert: false });
      if (error) throw error;
      setMessage("Photo attached to this HR record.");
      setRevision(value => value + 1);
    } catch (cause) {
      setError(uploadErrorMessage(cause, "The photo could not be attached. Try again."));
    } finally {
      uploadingRef.current = false;
      setUploading(false);
    }
  }

  function closePreview() {
    if (previewRef.current) URL.revokeObjectURL(previewRef.current);
    previewRef.current = "";
    setPreview("");
  }

  async function openPhoto(photo: Photo) {
    if (!supabase || opening) return;
    setOpening(true);
    setError("");
    try {
      const { data, error } = await supabase.storage.from(bucket).download(`${actionId}/${photo.name}`);
      if (!mounted.current) return;
      if (error || !data) { setError("The photo could not be opened."); return; }
      closePreview();
      previewRef.current = URL.createObjectURL(data);
      setPreview(previewRef.current);
    } catch {
      if (mounted.current) setError("The photo could not be opened.");
    } finally {
      if (mounted.current) setOpening(false);
    }
  }

  return <section className="hr-record-photos">
    <h3>Supporting photos</h3>
    {canAttach && <PhotoPickers libraryLabel="Attach a photo" disabled={uploading} onFiles={([file]) => { if (file) void attach(file); }} />}
    <div role="status">{uploading ? "Attaching photo…" : message}</div>
    {error && <p className="form-error" role="alert">{error}</p>}
    {loading && <small>Loading photos…</small>}
    {!!photos.length && <ul>{photos.map(photo => <li key={photo.id}>
      <button className="button secondary compact" type="button" disabled={opening} onClick={() => void openPhoto(photo)}>
        View photo{photo.created_at && ` · ${new Date(photo.created_at).toLocaleString()}`}
      </button>
    </li>)}</ul>}
    {preview && <div className="hr-record-photo-preview">
      <button className="button secondary compact" type="button" onClick={closePreview}>Close photo</button>
      <img src={preview} alt="Supporting photo for this HR record" />
    </div>}
  </section>;
}
