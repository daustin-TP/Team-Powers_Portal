import { FormEvent, useEffect, useRef, useState } from "react";
import { Camera, Check, FileImage, Upload, X } from "lucide-react";
import type { Profile } from "../types";
import { supabase } from "../lib/supabase";
import { maxPhotoAttachments, photoAccept, photoOrPdfAccept, preparePhotoOrPdf, uploadErrorMessage } from "../lib/photoUpload";

type Store={id:string;name:string;store_number:string|null};
type BillingScope=""|"selected_stores"|"all_stores"|"hq_admin";

export default function Receipts({ profile }: { profile: Profile }) {
  const [files, setFiles] = useState<File[]>([]);
  const [submitted, setSubmitted] = useState(false);
  const confirmation = useRef<HTMLHeadingElement>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [categories,setCategories]=useState<string[]>(["Food and supplies","Repairs and maintenance","Office","Travel","Other"]);
  const [stores,setStores]=useState<Store[]>([]),[billingScope,setBillingScope]=useState<BillingScope>(""),[billingStoreIds,setBillingStoreIds]=useState<string[]>([]);
  useEffect(() => {
    if (submitted) confirmation.current?.focus();
  }, [submitted]);
  useEffect(()=>{if(!supabase)return;void Promise.all([supabase.from("receipt_categories").select("name").eq("active",true).order("name"),supabase.from("stores").select("id,name,store_number").eq("active",true).order("store_number")]).then(([categoriesResult,storesResult])=>{if(categoriesResult.data?.length)setCategories(categoriesResult.data.map(x=>x.name));setStores((storesResult.data??[]) as Store[]);});},[]);
  const chooseFiles = (input: HTMLInputElement) => {
    const selected = Array.from(input.files ?? []);
    input.value = "";
    if (!selected.length) return;
    setFiles([...files, ...selected].slice(0, maxPhotoAttachments));
    setError(files.length + selected.length > maxPhotoAttachments ? `A receipt can have up to ${maxPhotoAttachments} attachments.` : "");
  };
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;
    if (!files.length) {setError("Choose a receipt photo or PDF.");return;}
    if (!billingScope || (billingScope==="selected_stores"&&!billingStoreIds.length)) {setError("Choose where this charge should be billed.");return;}
    setError("");
    setSubmitting(true);
    const form = new FormData(event.currentTarget);
    const uploadedPaths: string[] = [];
    try {
      if (!supabase) throw new Error("DASH could not connect to receipt storage.");
      for (const file of files) {
        const ready = await preparePhotoOrPdf(file);
        const safeName = ready.name.replace(/[^a-zA-Z0-9._-]/g, "-");
        const path = `${profile.id}/${crypto.randomUUID()}-${safeName}`;
        const { error: uploadError } = await supabase.storage.from("receipts")
          .upload(path, ready, { contentType: ready.type, upsert: false });
        if (uploadError) throw uploadError;
        uploadedPaths.push(path);
      }
      const amountText = String(form.get("amount") ?? "").replace(/[$,\s]/g, "");
      const { error: saveError } = await supabase.from("card_receipts").insert({
        employee_id: profile.id,
        purchase_date: form.get("purchase_date"),
        vendor: form.get("vendor"),
        amount: Number(amountText),
        category: form.get("category"),
        business_purpose: form.get("business_purpose"),
        storage_path: uploadedPaths[0],
        additional_storage_paths: uploadedPaths.slice(1),
        status: "submitted",
        billing_scope: billingScope,
        billing_store_ids: billingScope==="selected_stores"?billingStoreIds:[],
      });
      if (saveError) throw saveError;
      setFiles([]);
      setSubmitted(true);
    } catch (cause) {
      if (uploadedPaths.length) await supabase?.storage.from("receipts").remove(uploadedPaths);
      setError(uploadErrorMessage(cause, "The receipt could not be saved. Please try again."));
    } finally {
      setSubmitting(false);
    }
  };
  return (
    <div className="page narrow-page">
      <div className="page-heading">
        <p className="eyebrow">Corporate card</p>
        <h1>Company Credit Charges</h1>
        <p>Upload a clear receipt and tell accounting which store or business area should receive the charge.</p>
      </div>
      {submitted ? (
        <section className="success-card">
          <span><Check size={26} /></span>
          <h2 ref={confirmation} tabIndex={-1} aria-describedby="receipt-confirmation">Receipt accepted</h2>
          <p id="receipt-confirmation">Your receipt is ready for Accounting to review.</p>
          <button className="button secondary" onClick={() => setSubmitted(false)}>Submit another receipt</button>
        </section>
      ) : (
        <form className="panel receipt-form" onSubmit={submit}>
          <label className="upload-zone">
            <input type="file" aria-label="Choose receipt photos or PDFs" accept={photoOrPdfAccept} multiple disabled={submitting || files.length >= maxPhotoAttachments} onChange={(event) => chooseFiles(event.currentTarget)} />
            {files.length ? <FileImage size={32} /> : <Upload size={32} />}
            <strong>Choose receipt photos or PDFs</strong>
            <span>Choose up to {maxPhotoAttachments} attachments from your library or files.</span>
          </label>
          <label className="button secondary receipt-camera">
            <Camera size={16} /> Take a receipt photo
            <input type="file" aria-label="Take a receipt photo" accept={photoAccept} capture="environment" disabled={submitting || files.length >= maxPhotoAttachments} onChange={(event) => chooseFiles(event.currentTarget)}/>
          </label>
          {files.length > 0 && <div className="ticket-selected-photos">{files.map((file, index) => <div key={`${index}-${file.name}`}>
            <span>{file.name}</span><button type="button" className="icon-button" disabled={submitting} aria-label={`Remove ${file.name}`} onClick={() => { setFiles(files.filter((_, i) => i !== index)); setError(""); }}><X size={16}/></button>
          </div>)}</div>}
          <div className="form-grid">
            <label>Purchase date<input name="purchase_date" type="date" required /></label>
            <label>Total amount<input name="amount" inputMode="decimal" placeholder="$0.00" required /></label>
            <label>Vendor<input name="vendor" placeholder="Vendor or store name" required /></label>
            <label>Category<select name="category" required defaultValue=""><option value="" disabled>Select a category</option>{categories.map(category=><option key={category}>{category}</option>)}</select></label>
          </div>
          <label>Business purpose<textarea name="business_purpose" rows={3} placeholder="Briefly explain what was purchased and why" required /></label>
          <fieldset className="receipt-billing"><legend>Where should this charge be billed?</legend><p>Select one company-wide option or choose one or more stores.</p><label className="check-row"><input type="radio" name="billing_scope" checked={billingScope==="all_stores"} onChange={()=>{setBillingScope("all_stores");setBillingStoreIds([]);}}/><span>All stores</span></label><label className="check-row"><input type="radio" name="billing_scope" checked={billingScope==="hq_admin"} onChange={()=>{setBillingScope("hq_admin");setBillingStoreIds([]);}}/><span>HQ / Admin purchase</span></label><label className="check-row"><input type="radio" name="billing_scope" checked={billingScope==="selected_stores"} onChange={()=>setBillingScope("selected_stores")}/><span>Selected store(s)</span></label>{billingScope==="selected_stores"&&<div className="receipt-store-checklist">{stores.map(store=><label key={store.id}><input type="checkbox" checked={billingStoreIds.includes(store.id)} onChange={event=>setBillingStoreIds(current=>event.target.checked?[...current,store.id]:current.filter(id=>id!==store.id))}/><span>{store.store_number?`${store.store_number} — `:""}{store.name}</span></label>)}</div>}</fieldset>
          <div className="security-note"><span>Submitting as <strong>{profile.fullName}</strong> · {profile.location}</span></div>
          {error && <p className="form-error" role="alert">{error}</p>}
          <button className="button primary" disabled={!files.length || submitting || !billingScope || (billingScope==="selected_stores"&&!billingStoreIds.length)}>
            {submitting ? "Uploading…" : "Submit receipt"}
          </button>
        </form>
      )}
    </div>
  );
}
