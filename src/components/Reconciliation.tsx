import { useEffect, useMemo, useState } from "react";
import { CheckCircle2, Clock3, Eye, Search, Trash2, X } from "lucide-react";
import { supabase } from "../lib/supabase";

type Store={id:string;name:string;store_number:string|null};
type Transaction={id:string;purchaseDate:string;person:string;vendor:string;amount:number;category:string;purpose:string;storagePaths:string[];reviewNotes:string;acknowledgedAt:string|null;billingScope:string;billingStoreIds:string[]};

export default function Reconciliation(){
  const today=new Date().toISOString().slice(0,10), start=new Date(Date.now()-30*86400000).toISOString().slice(0,10);
  const [from,setFrom]=useState(start),[to,setTo]=useState(today),[transactions,setTransactions]=useState<Transaction[]>([]),[stores,setStores]=useState<Store[]>([]),[search,setSearch]=useState(""),[selected,setSelected]=useState<Transaction|null>(null),[fileUrls,setFileUrls]=useState<string[]>([]),[fileIndex,setFileIndex]=useState(0),[fileLoading,setFileLoading]=useState(false),[message,setMessage]=useState(""),[reviewNotes,setReviewNotes]=useState(""),[busyId,setBusyId]=useState<string|null>(null);
  const billingLabel=(item:Transaction)=>item.billingScope==="all_stores"?"All stores":item.billingScope==="hq_admin"?"HQ / Admin":item.billingScope==="selected_stores"?item.billingStoreIds.map(id=>{const store=stores.find(entry=>entry.id===id);return store?(store.store_number?`${store.store_number} ${store.name}`:store.name):"Store";}).join(", "):"Not assigned";
  const load=async()=>{if(!supabase)return;setMessage("Loading…");const [receiptResult,storeResult]=await Promise.all([supabase.from("card_receipts").select("id,purchase_date,vendor,amount,category,business_purpose,storage_path,additional_storage_paths,review_notes,acknowledged_at,billing_scope,billing_store_ids,profiles!card_receipts_employee_id_fkey(full_name)").gte("purchase_date",from).lte("purchase_date",to).order("purchase_date",{ascending:false}),supabase.from("stores").select("id,name,store_number").eq("active",true).order("store_number")]);if(receiptResult.error||storeResult.error){setMessage(receiptResult.error?.message||storeResult.error?.message||"Charges could not be loaded.");return;}setStores((storeResult.data??[]) as Store[]);setTransactions((receiptResult.data??[]).map((item:any)=>({id:item.id,purchaseDate:item.purchase_date,person:item.profiles?.full_name??"Team member",vendor:item.vendor,amount:Number(item.amount),category:item.category,purpose:item.business_purpose,storagePaths:[item.storage_path,...(item.additional_storage_paths??[])].filter(Boolean),reviewNotes:item.review_notes??"",acknowledgedAt:item.acknowledged_at,billingScope:item.billing_scope??"unassigned",billingStoreIds:item.billing_store_ids??[]})));setMessage("");};
  useEffect(()=>{void load();},[]);
  const view = (item: Transaction) => {
    setSelected(item);
    setReviewNotes(item.reviewNotes);
    setFileIndex(0);
    setFileUrls([]);
    setFileLoading(true);
  };
  useEffect(() => {
    if (!supabase || !selected) return;
    let active = true;
    const storage = supabase.storage.from("receipts");
    void Promise.all(selected.storagePaths.map(async (path) => {
      try {
        const { data } = await storage.createSignedUrl(path, 900);
        return data?.signedUrl ?? "";
      } catch { return ""; }
    })).then((urls) => {
      if (active) { setFileUrls(urls); setFileLoading(false); }
    });
    return () => { active = false; };
  }, [selected]);
  const fileUrl = fileUrls[fileIndex];
  const acknowledge=async(item:Transaction,close=false)=>{if(!supabase||item.acknowledgedAt)return;setBusyId(item.id);const {data:userData}=await supabase.auth.getUser(),now=new Date().toISOString();const {error}=await supabase.from("card_receipts").update({status:"matched",review_notes:item.id===selected?.id?reviewNotes:item.reviewNotes,reviewed_by:userData.user?.id??null,reviewed_at:now,acknowledged_at:now,acknowledged_by:userData.user?.id??null,updated_at:now}).eq("id",item.id);setBusyId(null);if(error){setMessage(error.message);return;}if(close)setSelected(null);setMessage("Charge received and acknowledged.");await load();};
  const remove=async()=>{if(!supabase||!selected||!window.confirm("Permanently delete this receipt submission? This cannot be undone."))return;const deleted=selected;const{error}=await supabase.from("card_receipts").delete().eq("id",deleted.id);if(error){setMessage(error.message);return;}await supabase.storage.from("receipts").remove(deleted.storagePaths);setSelected(null);setFileUrls([]);setMessage("Credit charge submission deleted.");await load();};
  const filtered=useMemo(()=>transactions.filter(item=>`${item.person} ${item.vendor} ${item.amount} ${item.category} ${item.purpose} ${billingLabel(item)}`.toLowerCase().includes(search.toLowerCase())),[transactions,search,stores]);
  const total=transactions.reduce((sum,item)=>sum+item.amount,0), acknowledged=transactions.filter(item=>item.acknowledgedAt).length;
  return <div className="page"><div className="page-heading"><p className="eyebrow">Accounting</p><h1>Company credit charge review</h1><p>See the billing assignment immediately, open the receipt when needed, or acknowledge it directly from the list.</p></div>
    <section className="panel receipt-filters"><label>From<input type="date" value={from} onChange={event=>setFrom(event.target.value)}/></label><label>Through<input type="date" value={to} onChange={event=>setTo(event.target.value)}/></label><button className="button primary" onClick={()=>void load()}>Apply dates</button><label className="search-field"><Search size={17}/><input value={search} onChange={event=>setSearch(event.target.value)} placeholder="Search charges or stores"/></label></section>
    <div className="metric-grid"><div className="metric-card"><span>Selected period</span><strong>${total.toFixed(2)}</strong><small>{transactions.length} charges</small></div><div className="metric-card"><span>Acknowledged</span><strong>{acknowledged}</strong><small>Received by accounting</small></div><div className="metric-card attention"><span>Waiting</span><strong>{transactions.length-acknowledged}</strong><small>Not yet acknowledged</small></div></div>{message&&<p className="inline-message">{message}</p>}
    <section className="panel table-panel"><div className="responsive-table"><table><thead><tr><th>Date</th><th>Submitted by</th><th>Vendor</th><th>Bill to</th><th>Category</th><th>Amount</th><th>Status</th><th>Receipt</th><th>Acknowledge</th></tr></thead><tbody>{filtered.map(item=><tr key={item.id}><td>{new Date(item.purchaseDate+"T12:00:00").toLocaleDateString()}</td><td>{item.person}</td><td>{item.vendor}</td><td><strong className="billing-destination">{billingLabel(item)}</strong></td><td>{item.category}</td><td><strong>${item.amount.toFixed(2)}</strong></td><td><span className={`table-status ${item.acknowledgedAt?"matched":"review"}`}>{item.acknowledgedAt?<CheckCircle2 size={15}/>:<Clock3 size={15}/>} {item.acknowledgedAt?"Acknowledged":"Waiting"}</span></td><td><button className="text-button" onClick={()=>void view(item)}><Eye size={16}/> View</button></td><td><button className="button secondary compact" disabled={Boolean(item.acknowledgedAt)||busyId===item.id} onClick={()=>void acknowledge(item)}>{item.acknowledgedAt?"Received":busyId===item.id?"Saving…":"Received & acknowledged"}</button></td></tr>)}</tbody></table></div></section>
    {selected&&<div className="modal-backdrop" onClick={()=>setSelected(null)}><section className="receipt-modal" onClick={event=>event.stopPropagation()}><button className="icon-button modal-close" onClick={()=>setSelected(null)}><X/></button><div><p className="eyebrow">Full credit charge entry</p><h2>{selected.vendor}</h2><dl className="receipt-details"><div><dt>Submitted by</dt><dd>{selected.person}</dd></div><div><dt>Purchase date</dt><dd>{new Date(selected.purchaseDate+"T12:00:00").toLocaleDateString()}</dd></div><div><dt>Amount</dt><dd>${selected.amount.toFixed(2)}</dd></div><div><dt>Bill to</dt><dd><strong>{billingLabel(selected)}</strong></dd></div><div><dt>Category</dt><dd>{selected.category}</dd></div><div><dt>Business purpose</dt><dd>{selected.purpose}</dd></div><div><dt>Acknowledged</dt><dd>{selected.acknowledgedAt?new Date(selected.acknowledgedAt).toLocaleString():"Not yet"}</dd></div></dl><label>Accounting notes<textarea rows={4} value={reviewNotes} onChange={event=>setReviewNotes(event.target.value)} placeholder="Optional note for this charge"/></label><div className="receipt-actions"><button className="button primary" disabled={Boolean(selected.acknowledgedAt)||busyId===selected.id} onClick={()=>void acknowledge(selected,true)}>{selected.acknowledgedAt?"Received & acknowledged":"Mark received & acknowledged"}</button></div><div className="request-admin-actions"><button className="button secondary danger" onClick={()=>void remove()}><Trash2 size={17}/> Delete submission</button></div></div><div>{selected.storagePaths.length > 1 && <div className="button-row" aria-label="Receipt attachments">{selected.storagePaths.map((path, index) =>
      <button key={path} className={`button compact ${index === fileIndex ? "primary" : "secondary"}`} aria-pressed={index === fileIndex} onClick={() => setFileIndex(index)}>Attachment {index + 1}</button>
    )}</div>}<div className="receipt-preview">{fileUrl ? (selected.storagePaths[fileIndex]?.toLowerCase().endsWith(".pdf") ?
      <iframe src={fileUrl} title="Receipt PDF"/> : <img src={fileUrl} alt={`Receipt from ${selected.vendor}`}/>) :
      <p>{fileLoading ? "Preparing receipt attachments…" : "This attachment could not be opened."}</p>}</div></div></section></div>}
  </div>;
}
