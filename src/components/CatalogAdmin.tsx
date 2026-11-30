import { FormEvent, useEffect, useState } from "react";
import { ImagePlus, Package, Pencil, Plus } from "lucide-react";
import { catalogImageUrl } from "../lib/catalog";
import { supabase } from "../lib/supabase";
import { photoAccept, preparePhoto, uploadErrorMessage } from "../lib/photoUpload";
import type { CatalogCategory, CatalogItem, Profile } from "../types";

const blank = { name: "", description: "", price: "", sizes: "S, M, L, XL", category: "uniform" as CatalogCategory, subcategory: "General", supplierItemNumber: "", unitLabel: "Each", active: true };
export default function CatalogAdmin({ profile }: { profile: Profile }) {
  const [items, setItems] = useState<CatalogItem[]>([]), [form, setForm] = useState(blank), [editing, setEditing] = useState<string | null>(null), [file, setFile] = useState<File | null>(null), [message, setMessage] = useState("");
  const [receiptCategories, setReceiptCategories] = useState<{ id: string; name: string; active: boolean }[]>([]), [newReceiptCategory, setNewReceiptCategory] = useState("");
  const load = () => supabase?.from("catalog_items").select("*").order("category").order("subcategory").order("name").then(({ data }) => setItems((data ?? []).map((x: any) => ({ id: x.id, category: x.category, subcategory: x.subcategory ?? "General", supplierItemNumber: x.supplier_item_number ?? null, unitLabel: x.unit_label ?? "Each", name: x.name, description: x.description, price: Number(x.price), imagePath: x.image_path, imageUrl: catalogImageUrl(x.image_path), sizes: x.sizes ?? [], active: x.active }))));
  useEffect(() => { load(); }, []);
  const loadReceiptCategories = () => supabase?.from("receipt_categories").select("id,name,active").order("name").then(({ data }) => setReceiptCategories(data ?? []));
  useEffect(() => { loadReceiptCategories(); }, []);
  const addReceiptCategory = async () => { if (!supabase || !newReceiptCategory.trim()) return; const { error } = await supabase.from("receipt_categories").insert({ name: newReceiptCategory.trim() }); if (error) setMessage(error.message); else { setNewReceiptCategory(""); loadReceiptCategories(); } };
  const renameReceiptCategory = async (x: { id: string; name: string }) => { const name = window.prompt("Receipt category name", x.name)?.trim(); if (!name || !supabase) return; const { error } = await supabase.from("receipt_categories").update({ name, updated_at: new Date().toISOString() }).eq("id", x.id); if (error) setMessage(error.message); else loadReceiptCategories(); };
  const toggleReceiptCategory = async (x: { id: string; active: boolean }) => { if (!supabase) return; const { error } = await supabase.from("receipt_categories").update({ active: !x.active, updated_at: new Date().toISOString() }).eq("id", x.id); if (error) setMessage(error.message); else loadReceiptCategories(); };
  const edit = (x: CatalogItem) => { setEditing(x.id); setForm({ name: x.name, description: x.description, price: String(x.price), sizes: x.sizes.join(", "), category: x.category, subcategory: x.subcategory, supplierItemNumber: x.supplierItemNumber ?? "", unitLabel: x.unitLabel, active: x.active }); window.scrollTo({ top: 0, behavior: "smooth" }); };
  const save = async (event: FormEvent) => {
    event.preventDefault(); if (!supabase) return; setMessage("Saving…");
    let imagePath = items.find((item) => item.id === editing)?.imagePath ?? null;
    if (file) {
      try {
        const ready = await preparePhoto(file, { allowGif: true });
        imagePath = `${crypto.randomUUID()}-${ready.name.replace(/[^a-z0-9.]/gi, "-")}`;
        const { error } = await supabase.storage.from("catalog-images").upload(imagePath, ready, { contentType: ready.type, upsert: false });
        if (error) throw error;
      } catch (error) {
        setMessage(uploadErrorMessage(error, "The product picture could not be uploaded."));
        return;
      }
    }
    const payload = { name: form.name, description: form.description, price: Number(form.price), sizes: form.sizes.split(",").map((value) => value.trim()).filter(Boolean), category: form.category, subcategory: form.category === "smallware" ? form.subcategory.trim() || "General" : "General", supplier_item_number: form.supplierItemNumber.trim() || null, unit_label: form.unitLabel.trim() || "Each", active: form.active, image_path: imagePath, created_by: profile.id, updated_at: new Date().toISOString() };
    const result = editing ? await supabase.from("catalog_items").update(payload).eq("id", editing) : await supabase.from("catalog_items").insert(payload);
    if (result.error) { setMessage(`Product save failed: ${result.error.message}`); return; }
    setForm(blank); setEditing(null); setFile(null); setMessage("Product saved."); load();
  };
  return <div className="page"><div className="page-heading"><p className="eyebrow">Admin control panel</p><h1>Catalog Management</h1><p>Control uniform and smallwares pricing, photos, descriptions, categories, and availability.</p></div>
    <form className="panel catalog-editor" onSubmit={save}><div className="form-grid"><label>Catalog<select value={form.category} onChange={(event) => setForm({ ...form, category: event.target.value as CatalogCategory })}><option value="uniform">Uniforms</option><option value="smallware">Smallwares</option></select></label><label>Product name<input required value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })}/></label><label>Price<input required min="0" step="0.01" type="number" value={form.price} onChange={(event) => setForm({ ...form, price: event.target.value })}/></label><label>Sizes (comma separated)<input value={form.sizes} onChange={(event) => setForm({ ...form, sizes: event.target.value })} placeholder="Leave blank if not applicable"/></label>{form.category === "smallware" && <><label>Smallwares category<input required value={form.subcategory} onChange={(event) => setForm({ ...form, subcategory: event.target.value })} placeholder="Pizza Tools & Accessories"/></label><label>Supplier item number<input value={form.supplierItemNumber} onChange={(event) => setForm({ ...form, supplierItemNumber: event.target.value })}/></label><label>Price unit<input value={form.unitLabel} onChange={(event) => setForm({ ...form, unitLabel: event.target.value })} placeholder="Each, Pack, or Case"/></label></>}</div><label>Description<textarea required rows={3} value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })}/></label><label className="file-field"><ImagePlus/> Product picture<input type="file" accept={photoAccept} onChange={(event) => setFile(event.target.files?.[0] ?? null)}/></label><label className="check-row"><input type="checkbox" checked={form.active} onChange={(event) => setForm({ ...form, active: event.target.checked })}/><span>Available for ordering</span></label><div className="button-row"><button className="button primary">{editing ? "Update product" : "Add product"}</button>{editing && <button type="button" className="button secondary" onClick={() => { setEditing(null); setForm(blank); }}>Cancel</button>}</div>{message && <p className="inline-message">{message}</p>}</form>
    <section className="panel catalog-admin-list"><h2>Current products</h2>{items.map((item) => <article key={item.id}><div className="catalog-thumb">{item.imageUrl ? <img src={item.imageUrl} alt=""/> : <Package/>}</div><div><strong>{item.name}</strong><small>{item.category} · {item.subcategory} · ${item.price.toFixed(2)}/{item.unitLabel} · {item.active ? "Active" : "Hidden"}</small></div><button className="button secondary" onClick={() => edit(item)}><Pencil size={15}/> Edit</button></article>)}</section>
    <section className="panel receipt-category-admin"><div><p className="eyebrow">Accounting settings</p><h2>Receipt categories</h2><p>These options appear on every receipt submission.</p></div><div className="category-add"><input value={newReceiptCategory} onChange={(event) => setNewReceiptCategory(event.target.value)} placeholder="New receipt category"/><button className="button secondary" onClick={addReceiptCategory}><Plus/> Add category</button></div><div className="category-list">{receiptCategories.map((item) => <div key={item.id} className={!item.active ? "inactive" : ""}><strong>{item.name}</strong><span>{item.active ? "Active" : "Hidden"}</span><button className="text-button" onClick={() => renameReceiptCategory(item)}>Rename</button><button className="text-button" onClick={() => toggleReceiptCategory(item)}>{item.active ? "Hide" : "Restore"}</button></div>)}</div></section></div>;
}
