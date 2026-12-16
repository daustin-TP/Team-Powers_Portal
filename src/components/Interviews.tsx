import { useEffect, useRef, useState, type FormEvent } from "react";
import { CalendarDays, ClipboardCheck, FileDown, Plus } from "lucide-react";
import { supabase } from "../lib/supabase";
import { preparePhotoOrPdf } from "../lib/photoUpload";
import {
  blankInterviewGuide, hiringOutcomes, interviewDate, interviewDayBoundary, interviewDays, interviewQuestionSet, interviewQuestions,
  interviewReadiness, interviewReadinessKeys, interviewRoles, interviewWrapUp,
  interviewStatuses, recommendations, type HiringOutcome, type Interview, type InterviewGuide, type InterviewRole,
} from "../lib/interviewGuide";
import type { Profile } from "../types";
import PhotoPickers from "./PhotoPickers";
import "./Interviews.css";

type Store = { id: string; name: string; store_number: string };
type History = { id: number; action: string; actor_name: string; reason: string | null; previous_start: string | null; new_start: string | null; outcome: HiringOutcome | null; created_at: string };
type Attachment = { name: string };
type InterviewSummary = Omit<Interview,"guide" | "updated_at">;
const labels: Record<string,string> = { scheduled:"Interview scheduled",rescheduled:"Interview rescheduled",no_show:"Marked no-show",completed:"Interview completed",outcome:"Hiring outcome updated" };
const pageSize = 30;
const zone = "America/Chicago";
const storageBucket = "interview-notes";
const starts = new Intl.DateTimeFormat("en-CA",{timeZone:zone,year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
function localInput(value: Date) {
  const parts = Object.fromEntries(starts.formatToParts(value).filter((part)=>part.type!=="literal").map(({type,value})=>[type,value]));
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

export default function Interviews({ profile, initialId }: { profile: Profile; initialId: string | null }) {
  const [stores,setStores] = useState<Store[]>([]);
  const [items,setItems] = useState<InterviewSummary[]>([]);
  const [total,setTotal] = useState(0);
  const [selected,setSelected] = useState<Interview | null>(null);
  const [selectedId,setSelectedId] = useState(initialId);
  const [guide,setGuide] = useState<InterviewGuide>(blankInterviewGuide);
  const [savedGuide,setSavedGuide] = useState<InterviewGuide>(blankInterviewGuide);
  const [history,setHistory] = useState<History[]>([]);
  const [files,setFiles] = useState<Attachment[]>([]);
  const [showForm,setShowForm] = useState(false);
  const [change,setChange] = useState<"rescheduled"|"no_show"|null>(null);
  const [localStart,setLocalStart] = useState("");
  const [reason,setReason] = useState("");
  const [outcome,setOutcome] = useState<HiringOutcome>("pending");
  const [filter,setFilter] = useState({ tab:"upcoming", store:"", role:"", outcome:"", from:"", to:"" });
  const [page,setPage] = useState(0);
  const [revision,setRevision] = useState(0);
  const [busy,setBusy] = useState(false);
  const [submitting,setSubmitting] = useState(false);
  const [listing,setListing] = useState(false);
  const [message,setMessage] = useState("");
  const [error,setError] = useState("");
  const [draftFailed,setDraftFailed] = useState(false);
  const [schedule,setSchedule] = useState({store_id:"",candidate_name:"",job_role:"csr" as InterviewRole,interviewer_name:profile.fullName,local_start:""});
  const draftInFlight = useRef(false);
  const dirty=JSON.stringify(guide)!==JSON.stringify(savedGuide);
  const storeName=(id:string)=>stores.find((store)=>store.id===id)?.name ?? "Store";

  useEffect(()=>{
    const client=supabase;
    if(!client)return;
    let active=true;
    void client.from("stores").select("id,name,store_number").eq("active",true).order("name").then(({data,error})=>{
      if(!active)return;
      if(error){setError(error.message);return;}
      const locations=(data??[]).filter((store)=>/^\d+$/.test(store.store_number??""));
      if(profile.role==="admin"){setStores(locations);return;}
      void client.from("profile_store_assignments").select("store_id").eq("profile_id",profile.id).then(({data,error})=>{
        if(!active)return;
        if(error){setError(error.message);return;}
        const assigned=new Set([profile.storeId,...(data??[]).map((row)=>row.store_id)]);
        setStores(locations.filter((store)=>assigned.has(store.id)));
      });
    });
    return()=>{active=false;};
  },[profile.id,profile.role,profile.storeId]);

  useEffect(()=>{
    if(!supabase)return;
    let active=true;
    setListing(true);
    let query=supabase.from("interviews").select("id,store_id,candidate_name,job_role,interviewer_name,starts_at,status,hiring_outcome",{count:"exact"});
    query=filter.tab==="upcoming"?query.eq("status","scheduled"):query.neq("status","scheduled");
    if(filter.store)query=query.eq("store_id",filter.store);
    if(filter.role)query=query.eq("job_role",filter.role);
    if(filter.outcome&&filter.tab==="history")query=query.eq("hiring_outcome",filter.outcome);
    if(filter.from)query=query.gte("starts_at",interviewDayBoundary(filter.from));
    if(filter.to)query=query.lt("starts_at",interviewDayBoundary(filter.to,true));
    void query.order("starts_at",{ascending:filter.tab==="upcoming"}).order("id").range(page*pageSize,(page+1)*pageSize-1)
      .then(({data,error,count})=>{
        if(!active)return;
        setListing(false);
        if(error){setError(error.message);return;}
        setItems((data??[]) as InterviewSummary[]);setTotal(count??0);
      });
    return()=>{active=false;};
  },[filter,page,revision]);

  useEffect(()=>{
    const client=supabase;
    if(!client||!selectedId)return;
    let active=true;
    void Promise.all([
      client.from("interviews").select("*").eq("id",selectedId).maybeSingle(),
      client.from("interview_history").select("*").eq("interview_id",selectedId).order("created_at",{ascending:false}).order("id",{ascending:false}),
      client.storage.from(storageBucket).list(selectedId,{limit:100}),
    ]).then(([record,events,attachments])=>{
      if(!active)return;
      if(record.error||!record.data){setError(record.error?.message??"This interview is unavailable for your account.");return;}
      const row=record.data as Interview;
      const form={...blankInterviewGuide(),...row.guide,question_set:interviewQuestionSet(row.guide)};
      setSelected(row);setGuide(form);setSavedGuide(form);setOutcome(row.hiring_outcome);
      setHistory((events.data??[]) as History[]);setFiles(attachments.data??[]);
      if(events.error||attachments.error)setError(events.error?.message??attachments.error?.message??"Some interview details could not be loaded.");
    });
    return()=>{active=false;};
  },[selectedId,revision]);

  async function action(name:string, data:Record<string,unknown>, row:Interview|null=selected) {
    if(!supabase)throw Error("Sign in to DASH to manage interviews.");
    const result=await supabase.rpc("interview_action",{
      p_action:name,p_id:row?.id??null,p_data:{...data,expected_updated_at:row?.updated_at},
    });
    if(result.error)throw Error(result.error.message);
    return (Array.isArray(result.data)?result.data[0]:result.data) as Interview;
  }

  // A saved draft updates only the record version. Leave the current input
  // untouched if the interviewer typed again while the save was in flight.
  useEffect(()=>{
    if(!selected||selected.status!=="scheduled"||!dirty||busy||change||draftFailed)return;
    const save=()=>{
      if(draftInFlight.current)return;
      draftInFlight.current=true;
      setBusy(true);
      void action("draft",{guide},selected).then((row)=>{
        setSelected(row);setSavedGuide(guide);
      }).catch((err)=>{setDraftFailed(true);setError((err as Error).message);}).finally(()=>{draftInFlight.current=false;setBusy(false);});
    };
    const timer=window.setTimeout(save,950);
    const saveWhenHidden=()=>{if(document.visibilityState==="hidden"){window.clearTimeout(timer);save();}};
    document.addEventListener("visibilitychange",saveWhenHidden);
    return()=>{window.clearTimeout(timer);document.removeEventListener("visibilitychange",saveWhenHidden);};
  },[selected,guide,dirty,busy,change,draftFailed]);

  useEffect(()=>{
    const warn=(event:BeforeUnloadEvent)=>{if(dirty){event.preventDefault();event.returnValue="";}};
    window.addEventListener("beforeunload",warn);
    return()=>window.removeEventListener("beforeunload",warn);
  },[dirty]);

  function edit<K extends keyof InterviewGuide>(key:K,value:InterviewGuide[K]){setGuide((current)=>({...current,[key]:value}));}
  function editIndexed(key:"answers"|"availability",index:number,value:string){
    setGuide((current)=>{
      const values=Array.from({length:Math.max(index+1,current[key].length)},(_,i)=>i===index?value:(current[key][i]??""));
      return {...current,[key]:values};
    });
  }
  function open(id:string|null){
    if(busy||dirty&&!window.confirm("Discard unsaved interview changes?"))return false;
    setSelected(null);setGuide(blankInterviewGuide());setSavedGuide(blankInterviewGuide());setHistory([]);setFiles([]);
    setChange(null);setDraftFailed(false);setError("");setMessage("");setSelectedId(id);
    return true;
  }
  async function submit(name:string,data:Record<string,unknown>,success:string,row:Interview|null=selected){
    setBusy(true);setSubmitting(true);setError("");setMessage("");
    try{
      const saved=await action(name,data,row);
      const form={...blankInterviewGuide(),...saved.guide,question_set:interviewQuestionSet(saved.guide)};
      setSelected(saved);setSelectedId(saved.id);setSavedGuide(form);setGuide(form);
      setOutcome(saved.hiring_outcome);setShowForm(false);setChange(null);setDraftFailed(false);
      if(name!=="draft")setRevision((current)=>current+1);
      setMessage(success);
    }catch(err){setError((err as Error).message);}
    finally{setBusy(false);setSubmitting(false);}
  }
  async function attach(file:File){
    if(!supabase||!selected)return;
    setBusy(true);setError("");
    try{
      const prepared=await preparePhotoOrPdf(file);
      const filename=`${crypto.randomUUID()}-${prepared.name.replace(/[^a-zA-Z0-9._-]/g,"-").slice(-105)}`;
      const {error}=await supabase.storage.from(storageBucket).upload(`${selected.id}/${filename}`,prepared);
      if(error)throw error;
      setFiles((current)=>[...current,{name:filename}]);setMessage("Paper notes attached.");
    }catch(err){setError((err as Error).message);}
    finally{setBusy(false);}
  }
  async function openFile(name:string){
    if(!supabase||!selected)return;
    const {data,error}=await supabase.storage.from(storageBucket).createSignedUrl(`${selected.id}/${name}`,60);
    if(error||!data){setError(error?.message??"Attachment unavailable.");return;}
    const link=document.createElement("a");
    link.href=data.signedUrl;link.target="_blank";link.rel="noopener noreferrer";link.click();
  }
  async function removeFile(name:string){
    if(!supabase||!selected||!window.confirm("Remove this attachment?"))return;
    const {data,error}=await supabase.storage.from(storageBucket).remove([`${selected.id}/${name}`]);
    if(error||!data?.length){setError(error?.message??"Only the uploader can remove this attachment.");return;}
    setFiles((current)=>current.filter((file)=>file.name!==name));
  }
  function updateFilter(key:keyof typeof filter,value:string){setFilter((current)=>({...current,[key]:value}));setPage(0);}
  function scheduleInterview(event:FormEvent){
    event.preventDefault();
    void submit("schedule",schedule,"Interview scheduled. Store leadership will be notified.",null);
  }

  return <div className="page interviews-page">
    <div className="page-heading">
      <div><p className="eyebrow">Team Powers hiring</p><h1>Interviews</h1></div>
      <button type="button" className="button primary" disabled={busy||!stores.length} onClick={()=>{
        if(!open(null))return;
        setShowForm(true);setSchedule((current)=>({...current,store_id:current.store_id||stores[0]?.id||"",candidate_name:"",local_start:""}));
      }}><Plus size={18}/>Schedule interview</button>
    </div>
    {error&&<p className="inline-message" role="alert">{error}</p>}
    {message&&<p className="inline-message" role="status">{message}</p>}
    {showForm?<form className="panel interview-form" onSubmit={scheduleInterview}>
      <h2>Schedule interview</h2>
      <label>Candidate<input required maxLength={120} value={schedule.candidate_name} onChange={(event)=>setSchedule({...schedule,candidate_name:event.target.value})}/></label>
      <div className="interview-fields">
        <label>Store<select required value={schedule.store_id} onChange={(event)=>setSchedule({...schedule,store_id:event.target.value})}>{stores.map((s)=><option key={s.id} value={s.id}>{s.name} · {s.store_number}</option>)}</select></label>
        <label>Position<select value={schedule.job_role} onChange={(event)=>setSchedule({...schedule,job_role:event.target.value as InterviewRole})}>{Object.entries(interviewRoles).map(([key,role])=><option key={key} value={key}>{role.label}</option>)}</select></label>
        <label>Interviewer<input required maxLength={120} value={schedule.interviewer_name} onChange={(event)=>setSchedule({...schedule,interviewer_name:event.target.value})}/></label>
        <label>Start time (Central)<input required type="datetime-local" value={schedule.local_start} onChange={(event)=>setSchedule({...schedule,local_start:event.target.value})}/></label>
      </div>
      <div className="button-row"><button className="button primary" disabled={busy}><CalendarDays size={17}/>Schedule interview</button><button type="button" className="button secondary" disabled={busy} onClick={()=>setShowForm(false)}>Cancel</button></div>
    </form>:selectedId?<section className="panel interview-form">
      <button type="button" className="button secondary interview-back" disabled={busy} onClick={()=>open(null)}>Back to interviews</button>
      {!selected&&!error&&<p role="status">Loading interview…</p>}
      {selected&&<>
        <div className="interview-record-heading">
          <div><h2>{selected.candidate_name}</h2><p>{storeName(selected.store_id)} · {interviewRoles[selected.job_role].label} · {interviewDate(selected.starts_at)} Central</p><p>Interviewer {selected.interviewer_name}</p></div>
          <div><span className="kpi-status-pill">{interviewStatuses[selected.status]}</span><p>{hiringOutcomes[selected.hiring_outcome]}</p></div>
        </div>
        <div className="button-row">
          <button type="button" className="button secondary" onClick={()=>void import("../lib/interviewPdf").then(({downloadInterviewGuide})=>downloadInterviewGuide(selected,storeName(selected.store_id))).catch((err)=>setError(err.message))}><FileDown size={17}/>Print guide (PDF)</button>
          {selected.status!=="completed"&&<button type="button" disabled={busy} className="button secondary" onClick={()=>{setChange("rescheduled");setLocalStart(localInput(new Date(selected.starts_at)));setReason("");}}>Reschedule</button>}
          {selected.status==="scheduled"&&new Date(selected.starts_at)<=new Date()&&<button type="button" disabled={busy} className="button secondary" onClick={()=>{setChange("no_show");setReason("");}}>Mark no-show</button>}
        </div>
        {change&&<form className="interview-change" onSubmit={(event)=>{
          event.preventDefault();
          if(dirty&&!window.confirm("Discard unsaved guide changes and continue?"))return;
          void submit(change,{reason,local_start:localStart},change==="no_show"?"Interview marked no-show.":"Interview rescheduled. Store leadership will be notified.");
        }}>
          {change==="rescheduled"&&<label>New start time (Central)<input type="datetime-local" required value={localStart} onChange={(event)=>setLocalStart(event.target.value)}/></label>}
          <label>{change==="rescheduled"?"Reason for rescheduling":"No-show notes (optional)"}<textarea maxLength={1000} required={change==="rescheduled"} value={reason} onChange={(event)=>setReason(event.target.value)}/></label>
          <div className="button-row"><button className="button primary" disabled={busy}>{change==="rescheduled"?"Save new time":"Confirm no-show"}</button><button type="button" className="button secondary" onClick={()=>setChange(null)}>Cancel</button></div>
        </form>}
        {selected.status!=="no_show"&&<div className="interview-guide">
          <div className="interview-guide-title"><h3>We only hire GREAT people</h3><span>{interviewRoles[selected.job_role].length}</span></div>
          {selected.status==="scheduled"&&<div className="button-row">
            <button type="button" disabled={submitting} aria-pressed={guide.mode==="mobile"} className={`button ${guide.mode==="mobile"?"primary":"secondary"}`} onClick={()=>edit("mode","mobile")}>Use on mobile</button>
            <button type="button" disabled={submitting} aria-pressed={guide.mode==="paper"} className={`button ${guide.mode==="paper"?"primary":"secondary"}`} onClick={()=>edit("mode","paper")}>Paper + recap</button>
          </div>}
          <fieldset disabled={selected.status==="completed"||Boolean(change)||submitting}>
            {guide.question_set === "readiness" && <details open><summary>Work readiness</summary>
              <div className="interview-fields">{interviewReadinessKeys(selected.job_role).map((key)=><label key={key}>
                {interviewReadiness[key]}
                <select value={guide.readiness?.[key]??""} onChange={(event)=>{
                  const value=event.target.value as "yes"|"no"|"follow_up"|"";
                  const readiness={...guide.readiness};
                  if(value)readiness[key]=value;else delete readiness[key];
                  edit("readiness",readiness);
                }}>
                  <option value="">Choose an answer</option><option value="yes">Yes</option><option value="no">No</option><option value="follow_up">Follow up</option>
                </select>
              </label>)}</div>
            </details>}
            {(guide.mode==="mobile"||guide.answers.some(Boolean))&&<details open><summary>Interview questions</summary>
              {interviewQuestions(selected.job_role,guide.question_set).map((question,i)=><label key={question}>{question}<textarea rows={2} maxLength={2000} value={guide.answers[i]??""} onChange={(event)=>editIndexed("answers",i,event.target.value)}/></label>)}
            </details>}
            <details open><summary>Availability</summary>
              <div className="interview-fields">
                <label>Hours wanted per week<select value={guide.hours} onChange={(event)=>edit("hours",event.target.value)}><option value="">Choose a range</option>{interviewRoles[selected.job_role].hours.map((hours)=><option key={hours}>{hours}</option>)}</select></label>
                {guide.hours==="Other"&&<label>Hours wanted<input maxLength={60} value={guide.other_hours} onChange={(event)=>edit("other_hours",event.target.value)}/></label>}
                <label>Preferred shifts or specific hours<input maxLength={200} value={guide.preferred_shifts} onChange={(event)=>edit("preferred_shifts",event.target.value)}/></label>
              </div>
              <div className="interview-fields">{interviewDays.map((day,i)=><label key={day}>{day}<input placeholder="e.g. 4–9 p.m. or unavailable" maxLength={120} value={guide.availability[i]??""} onChange={(event)=>{editIndexed("availability",i,event.target.value);edit("availability_confirmed",false);}}/></label>)}</div>
              <label className="check-row"><input type="checkbox" checked={guide.availability_confirmed} onChange={(event)=>edit("availability_confirmed",event.target.checked)}/><span>I confirmed when the candidate can work.</span></label>
            </details>
            <details open><summary>Notes and recommendation</summary>
              {selected.job_role==="driver"&&<label>Driver requirements<select value={guide.driver_requirements} onChange={(event)=>edit("driver_requirements",event.target.value as InterviewGuide["driver_requirements"])}><option value="pending">Pending verification</option><option value="verified">Verified</option></select></label>}
              {guide.question_set === "readiness" && <div className="interview-fields">{(Object.keys(interviewWrapUp) as (keyof typeof interviewWrapUp)[]).map((key)=>
                <label className="check-row" key={key}><input type="checkbox" checked={Boolean(guide.wrap_up?.[key])} onChange={(event)=>edit("wrap_up",{...guide.wrap_up,[key]:event.target.checked})}/><span>{interviewWrapUp[key]}</span></label>
              )}</div>}
              <label>What did they say or do that supports your recommendation?<textarea rows={3} maxLength={4000} value={guide.notes} onChange={(event)=>edit("notes",event.target.value)}/></label>
              <label>Recommendation<select value={guide.recommendation} onChange={(event)=>edit("recommendation",event.target.value as InterviewGuide["recommendation"])}><option value="">Choose a recommendation</option>{Object.entries(recommendations).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
              <label>Next step<input maxLength={250} value={guide.next_step} onChange={(event)=>edit("next_step",event.target.value)}/></label>
            </details>
          </fieldset>
          <div className="interview-paper"><h3>Paper notes</h3>
            {selected.status==="scheduled"&&!change&&<PhotoPickers allowPdf disabled={busy} libraryLabel="Attach paper notes" cameraLabel="Photograph notes" onFiles={(chosen)=>{if(chosen[0])void attach(chosen[0]);}}/>}
            {files.map((file)=><div className="button-row" key={file.name}><button type="button" className="button secondary" onClick={()=>void openFile(file.name)}>{file.name.slice(37)}</button>{selected.status==="scheduled"&&<button type="button" className="button secondary" onClick={()=>void removeFile(file.name)}>Remove</button>}</div>)}
          </div>
          {selected.status==="scheduled"&&!change&&<div className="interview-actions">
            <span role="status">{draftFailed?"Draft needs attention":busy?"Saving…":dirty?"Unsaved changes":"Draft up to date"}</span>
            <div className="button-row"><button type="button" className="button secondary" disabled={busy||!dirty} onClick={()=>void submit("draft",{guide},"Draft saved.")}>Save draft</button>
              <button type="button" className="button primary" disabled={busy||!guide.hours||(guide.hours==="Other"&&!guide.other_hours.trim())||!guide.availability.some((v)=>v.trim())||!guide.availability_confirmed||!guide.notes.trim()||!guide.recommendation} onClick={()=>void submit("completed",{guide},"Interview completed. Store leadership will be notified.")}><ClipboardCheck size={16}/>Submit interview</button></div>
          </div>}
        </div>}
        {selected.status==="completed"&&<form className="interview-change" onSubmit={(event)=>{event.preventDefault();void submit("outcome",{outcome},"Hiring outcome saved.");}}>
          <h3>Hiring outcome</h3><label>Decision<select value={outcome} onChange={(event)=>setOutcome(event.target.value as HiringOutcome)}>{Object.entries(hiringOutcomes).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
          <button className="button primary" disabled={busy||outcome===selected.hiring_outcome}>Save hiring outcome</button>
        </form>}
        <details className="interview-history"><summary>Interview timeline</summary>
          {history.map((entry)=><article key={entry.id}><strong>{labels[entry.action]}{entry.outcome&&` · ${hiringOutcomes[entry.outcome]}`}</strong><p>{entry.actor_name} · {interviewDate(entry.created_at)} Central</p>{entry.previous_start&&entry.new_start&&<p>{interviewDate(entry.previous_start)} → {interviewDate(entry.new_start)} Central</p>}{entry.reason&&<p>{entry.reason}</p>}</article>)}
        </details>
      </>}
    </section>:<section className="panel interview-form">
      <div className="button-row" role="group" aria-label="Interview view">
        <button type="button" className={`button ${filter.tab==="upcoming"?"primary":"secondary"}`} aria-pressed={filter.tab==="upcoming"} onClick={()=>updateFilter("tab","upcoming")}>Upcoming</button>
        <button type="button" className={`button ${filter.tab==="history"?"primary":"secondary"}`} aria-pressed={filter.tab==="history"} onClick={()=>updateFilter("tab","history")}>History</button>
      </div>
      <div className="interview-fields">
        <label>Store<select value={filter.store} onChange={(event)=>updateFilter("store",event.target.value)}><option value="">All assigned stores</option>{stores.map((s)=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
        <label>Position<select value={filter.role} onChange={(event)=>updateFilter("role",event.target.value)}><option value="">All positions</option>{Object.entries(interviewRoles).map(([key,role])=><option key={key} value={key}>{role.label}</option>)}</select></label>
        {filter.tab==="history"&&<>
          <label>Hiring outcome<select value={filter.outcome} onChange={(event)=>updateFilter("outcome",event.target.value)}><option value="">All outcomes</option>{Object.entries(hiringOutcomes).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
          <label>From<input value={filter.from} type="date" onChange={(event)=>updateFilter("from",event.target.value)}/></label>
          <label>Through<input value={filter.to} type="date" onChange={(event)=>updateFilter("to",event.target.value)}/></label>
        </>}
      </div>
      {listing?<p>Loading interviews…</p>:items.length?<ul className="interview-list">{items.map((item)=><li key={item.id}><button type="button" onClick={()=>open(item.id)}><strong>{item.candidate_name}</strong><span>{storeName(item.store_id)} · {interviewRoles[item.job_role].label}</span><small>{interviewDate(item.starts_at)} Central · {interviewStatuses[item.status]}{item.status==="completed"&&` · ${hiringOutcomes[item.hiring_outcome]}`}</small></button></li>)}</ul>:<p>No interviews match this view.</p>}
      {total>pageSize&&<div className="button-row"><button type="button" disabled={page===0||listing} className="button secondary" onClick={()=>setPage(page-1)}>Previous</button><span>Page {page+1} of {Math.ceil(total/pageSize)}</span><button type="button" disabled={(page+1)*pageSize>=total||listing} className="button secondary" onClick={()=>setPage(page+1)}>Next</button></div>}
    </section>}
  </div>;
}
