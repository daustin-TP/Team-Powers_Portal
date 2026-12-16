import { FormEvent, useEffect, useMemo, useState } from "react";
import { MailPlus, MoreHorizontal, Plus, Search, ShieldCheck, Trash2, UserCheck, UserX } from "lucide-react";
import type { Profile, Role } from "../types";
import { supabase } from "../lib/supabase";

const OWNER_EMAIL = "daustin@powerspizza.com";
type Store={id:string;name:string;store_number:string|null;active:boolean};
type Member=Profile&{storeId?:string|null;capabilities?:string[];assignedStoreIds?:string[];permissions?:string[]};
type Invitation={id:string;email:string;fullName:string;role:Role;location:string;storeId:string|null;active:boolean};
const roleLabel=(role:Role)=>role==="supervisor"?"Area Supervisor":role==="admin"?"Administrator":role.charAt(0).toUpperCase()+role.slice(1);

export default function Team({ currentProfile }: { currentProfile: Profile }) {
  const [members, setMembers] = useState<Member[]>([]);
  const [pendingInvites,setPendingInvites]=useState<Invitation[]>([]);
  const [directoryLoading,setDirectoryLoading]=useState(Boolean(supabase));
  const [directoryError,setDirectoryError]=useState("");
  const [directoryWarning,setDirectoryWarning]=useState("");
  const [stores,setStores]=useState<Store[]>([]); const [newStore,setNewStore]=useState(""); const [newStoreNumber,setNewStoreNumber]=useState("");
  const [showInvite, setShowInvite] = useState(false);
  const [email, setEmail] = useState("");
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [role, setRole] = useState<Role>("employee");
  const [location, setLocation] = useState("");
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const [removingInvite, setRemovingInvite] = useState<string | null>(null);
  const [nameSaving, setNameSaving] = useState<string | null>(null);
  const [nameDrafts, setNameDrafts] = useState<Record<string, string>>({});
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const [directorySearch, setDirectorySearch] = useState("");
  const [directoryRole, setDirectoryRole] = useState<"all" | Role>("all");
  const [directoryLocation, setDirectoryLocation] = useState("all");
  const [directoryStatus, setDirectoryStatus] = useState<"all" | "active" | "disabled">("all");
  const [groupSupervisor, setGroupSupervisor] = useState("");
  const [assignmentSaving, setAssignmentSaving] = useState(false);
  const supervisors = members.filter((member) => member.role === "supervisor" && member.active);
  const selectedGroupSupervisor = supervisors.find((member) => member.id === groupSupervisor) ?? supervisors[0];
  const directoryLocations = useMemo(() => Array.from(new Set(members.map((member) => member.location || "Unassigned"))).sort((a, b) => a.localeCompare(b)), [members]);
  const filteredMembers = useMemo(() => {
    const search = directorySearch.trim().toLowerCase();
    return members.filter((member) => {
      const matchesSearch = !search || [member.fullName, member.email, roleLabel(member.role), member.location || "Unassigned"]
        .some((value) => value.toLowerCase().includes(search));
      const matchesRole = directoryRole === "all" || member.role === directoryRole;
      const matchesLocation = directoryLocation === "all" || (member.location || "Unassigned") === directoryLocation;
      const matchesStatus = directoryStatus === "all" || (directoryStatus === "active" ? member.active : !member.active);
      return matchesSearch && matchesRole && matchesLocation && matchesStatus;
    });
  }, [directoryLocation, directoryRole, directorySearch, directoryStatus, members]);
  const directoryFiltersActive = Boolean(directorySearch.trim()) || directoryRole !== "all" || directoryLocation !== "all" || directoryStatus !== "all";
  const clearDirectoryFilters = () => {
    setDirectorySearch("");
    setDirectoryRole("all");
    setDirectoryLocation("all");
    setDirectoryStatus("all");
  };

  const loadDirectory=async()=>{
    if(!supabase)return;
    setDirectoryLoading(true);
    setDirectoryError("");
    setDirectoryWarning("");
    const[profileResult,inviteResult,capabilitiesResult,assignmentsResult,permissionsResult]=await Promise.all([
      supabase.from("profiles").select("id,email,full_name,role,location,active,store_id").order("full_name"),
      supabase.from("invited_employees").select("id,email,full_name,role,location,active,store_id").eq("active",true).order("full_name"),
      supabase.from("profile_capabilities").select("profile_id,capability"),
      supabase.from("profile_store_assignments").select("profile_id,store_id"),
      supabase.from("profile_permissions").select("profile_id,permission"),
    ]);
    setDirectoryLoading(false);
    if(profileResult.error){
      setMembers([]);
      setPendingInvites([]);
      setDirectoryError(profileResult.error.message);
      return;
    }
    const optionalErrors=[inviteResult.error,capabilitiesResult.error,assignmentsResult.error,permissionsResult.error]
      .filter(error=>error!==null);
    if(optionalErrors.length) setDirectoryWarning("Some invitations or access details could not be loaded. The employee directory is still shown; retry before editing access.");
    const capabilitiesByProfile=new Map<string,string[]>();
    for(const row of capabilitiesResult.data??[]) capabilitiesByProfile.set(row.profile_id,[...(capabilitiesByProfile.get(row.profile_id)??[]),row.capability]);
    const assignmentsByProfile=new Map<string,string[]>();
    for(const row of assignmentsResult.data??[]) assignmentsByProfile.set(row.profile_id,[...(assignmentsByProfile.get(row.profile_id)??[]),row.store_id]);
    const permissionsByProfile=new Map<string,string[]>();
    for(const row of permissionsResult.data??[]) permissionsByProfile.set(row.profile_id,[...(permissionsByProfile.get(row.profile_id)??[]),row.permission]);
    const profileEmails=new Set((profileResult.data??[]).map(member=>member.email.toLowerCase()));
    setMembers((profileResult.data??[]).map((member) => ({
          id: member.id,
          email: member.email,
          fullName: member.full_name,
          role: member.role,
          location: member.location,
          active: member.active,
          storeId:member.store_id,
          capabilities:capabilitiesByProfile.get(member.id)??[],
          assignedStoreIds:assignmentsByProfile.get(member.id)??[],
          permissions:permissionsByProfile.get(member.id)??[],
        })));
    setPendingInvites((inviteResult.data??[]).filter(invite=>!profileEmails.has(invite.email.toLowerCase())).map(invite=>({id:invite.id,email:invite.email,fullName:invite.full_name,role:invite.role,location:invite.location,storeId:invite.store_id,active:invite.active})));
  };
  useEffect(() => {loadDirectory()}, []);
  const loadStores=()=>supabase?.from("stores").select("id,name,store_number,active").order("name").then(({data})=>setStores(data??[])); useEffect(()=>{loadStores()},[]);
  const addStore=async()=>{if(!supabase||!newStore.trim()||!/^\d{4}$/.test(newStoreNumber.trim())){setMessage("Enter a four-digit store number and store name.");return}const{error}=await supabase.from("stores").insert({name:newStore.trim(),store_number:newStoreNumber.trim()});if(error)setMessage(error.message);else{setNewStore("");setNewStoreNumber("");loadStores()}};
  const renameStore=async(s:Store)=>{const name=window.prompt("Store name",s.name)?.trim();if(!name||!supabase)return;const storeNumber=window.prompt("Four-digit store number",s.store_number??"")?.trim();if(!storeNumber||!/^\d{4}$/.test(storeNumber)){setMessage("A four-digit store number is required for report imports.");return}await supabase.from("stores").update({name,store_number:storeNumber,updated_at:new Date().toISOString()}).eq("id",s.id);loadStores()};
  const toggleStore=async(s:Store)=>{if(!supabase)return;await supabase.from("stores").update({active:!s.active}).eq("id",s.id);loadStores()};
  const assignStore=async(m:Member,id:string)=>{if(!supabase)return;const s=stores.find(x=>x.id===id),{error}=await supabase.from("profiles").update({store_id:id||null,location:s?.name??"Unassigned"}).eq("id",m.id);if(error){setMessage(error.message);return}if(id)await supabase.from("profile_store_assignments").upsert({profile_id:m.id,store_id:id,assigned_by:currentProfile.id});setMembers(v=>v.map(x=>x.id===m.id?{...x,storeId:id,location:s?.name??"Unassigned",assignedStoreIds:id?Array.from(new Set([...(x.assignedStoreIds??[]),id])):x.assignedStoreIds}:x))};
  const setStoreAssignment = async (member: Member, storeId: string, enabled: boolean) => {
    if (!supabase || assignmentSaving || directoryWarning) return;
    setAssignmentSaving(true); setMessage("");
    try {
      const result = enabled
        ? await supabase.from("profile_store_assignments").upsert({ profile_id: member.id, store_id: storeId, assigned_by: currentProfile.id })
        : await supabase.from("profile_store_assignments").delete().eq("profile_id", member.id).eq("store_id", storeId);
      if (result.error) throw result.error;
      if (!enabled && member.storeId === storeId) {
        const primary = await supabase.from("profiles").update({ store_id: null, location: "Unassigned" }).eq("id", member.id);
        if (primary.error) throw primary.error;
      }
      await loadDirectory();
      setMessage("Store assignments saved. Refresh the KPI dashboard to see the updated group.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "The assignment could not be saved. Please retry.");
      await loadDirectory();
    } finally { setAssignmentSaving(false); }
  };
  const setPermission=async(m:Member,permission:"kpi_view"|"kpi_edit_goals"|"kpi_view_all",enabled:boolean)=>{if(!supabase)return;const result=enabled?await supabase.from("profile_permissions").upsert({profile_id:m.id,permission,granted_by:currentProfile.id}):await supabase.from("profile_permissions").delete().eq("profile_id",m.id).eq("permission",permission);if(result.error){setMessage(result.error.message);return}setMembers(v=>v.map(x=>x.id===m.id?{...x,permissions:enabled?Array.from(new Set([...(x.permissions??[]),permission])):(x.permissions??[]).filter(item=>item!==permission)}:x))};
  const setKpiAccess=async(m:Member,enabled:boolean)=>{await setPermission(m,"kpi_view",enabled);if(!enabled){await setPermission(m,"kpi_edit_goals",false);await setPermission(m,"kpi_view_all",false)}};
  const setCapability=async(m:Member,c:"maintenance"|"technology",enabled:boolean)=>{if(!supabase)return;const r=enabled?await supabase.from("profile_capabilities").insert({profile_id:m.id,capability:c}):await supabase.from("profile_capabilities").delete().eq("profile_id",m.id).eq("capability",c);if(r.error)setMessage(r.error.message);else setMembers(v=>v.map(x=>x.id===m.id?{...x,capabilities:enabled?[...(x.capabilities??[]),c]:(x.capabilities??[]).filter(y=>y!==c)}:x))};
  const changeRole=async(m:Member,nextRole:Role)=>{if(m.email.toLowerCase()===OWNER_EMAIL){setMessage("The portal owner must remain an administrator.");return}if(!supabase)return;const {error}=await supabase.from("profiles").update({role:nextRole,updated_at:new Date().toISOString()}).eq("id",m.id);if(error){setMessage(error.message);return}await supabase.from("invited_employees").update({role:nextRole}).eq("email",m.email.toLowerCase());await loadDirectory();setMessage(`${m.fullName} is now assigned the ${nextRole} role.`)};
  const saveMemberName=async(m:Member)=>{
    const fullName=(nameDrafts[m.id]??m.fullName).trim().replace(/\s+/g," ");
    if(fullName.split(" ").length<2){setMessage("Enter both a first and last name.");return}
    if(!supabase)return;
    setNameSaving(m.id);setMessage("");
    const {error}=await supabase.from("profiles").update({full_name:fullName,updated_at:new Date().toISOString()}).eq("id",m.id);
    if(error){setMessage(error.message);setNameSaving(null);return}
    const inviteUpdate=await supabase.from("invited_employees").update({full_name:fullName}).eq("email",m.email.toLowerCase());
    if(inviteUpdate.error){setMessage(`The profile name was saved, but the invitation record could not be updated: ${inviteUpdate.error.message}`)}else setMessage(`${fullName}'s name was saved.`);
    setMembers(current=>current.map(member=>member.id===m.id?{...member,fullName}:member));
    setNameDrafts(current=>{const next={...current};delete next[m.id];return next});
    setNameSaving(null);
  };

  const invite = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setMessage("");
    const normalizedEmail = email.trim().toLowerCase();
    const fullName = `${firstName.trim()} ${lastName.trim()}`.trim().replace(/\s+/g, " ");
    if (supabase) {
      const { error } = await supabase.from("invited_employees").upsert(
        {
          email: normalizedEmail,
          full_name: fullName,
          role,
          location: location || "Unassigned",
          store_id:stores.find(s=>s.name===location)?.id??null,
          active: true,
        },
        { onConflict: "email" },
      );
      if (error) {
        setMessage(`This email could not be authorized: ${error.message}`);
        setSaving(false);
        return;
      }
      await loadDirectory();
    } else {
      setMembers((current) => [...current, {
        id: crypto.randomUUID(),
        email: normalizedEmail,
        fullName,
        role,
        location: location || "Unassigned",
        active: true,
      }]);
    }
    setMessage(`${normalizedEmail} is authorized and can request a sign-in link.`);
    setEmail("");
    setFirstName("");
    setLastName("");
    setLocation("");
    setShowInvite(false);
    setSaving(false);
  };

  const removePendingInvite = async (invitation: Invitation) => {
    if (!supabase || removingInvite || currentProfile.role !== "admin" || invitation.role !== "manager") return;
    if (!window.confirm(`Remove the pending Manager invitation for ${invitation.fullName} (${invitation.email})?`)) return;
    setRemovingInvite(invitation.id);
    setMessage("");
    try {
      const { data, error } = await supabase.rpc("remove_pending_manager_invite", { invite_id: invitation.id });
      await loadDirectory();
      if (error) throw error;
      setMessage(data ? `Removed the pending invitation for ${invitation.fullName}.` : "This invitation had already been removed.");
    } catch (error) {
      setMessage((error as { message: string }).message);
    } finally {
      setRemovingInvite(null);
    }
  };

  const toggle = async (id: string) => {
    const member = members.find((item) => item.id === id);
    if (!member) return;
    if (member.email.toLowerCase() === OWNER_EMAIL) {
      setMessage("The portal owner account is protected and cannot be deactivated.");
      setOpenMenu(null);
      return;
    }
    if (supabase) {
      const { error } = await supabase
        .from("profiles")
        .update({ active: !member.active, updated_at: new Date().toISOString() })
        .eq("id", id);
      if (error) {
        setMessage("Access could not be changed. Please try again.");
        return;
      }
    }
    setMembers((current) => current.map((item) => item.id === id ? { ...item, active: !item.active } : item));
    setMessage(`${member.fullName} is now ${member.active ? "deactivated" : "active"}.`);
    setOpenMenu(null);
  };

  return (
    <div className="page">
      <div className="page-heading heading-with-action">
        <div><p className="eyebrow">Administrator</p><h1>Team Access</h1><p>Invite work emails, assign roles and stores, and control KPI visibility for each person.</p></div>
        <button className="button primary" onClick={() => setShowInvite(true)}><MailPlus size={18} /> Invite team member</button>
      </div>
      <div className="admin-note"><ShieldCheck size={20} /><div><strong>Invitation-only access</strong><p>A valid work Gmail address is not enough by itself. Only people in this directory can enter the portal.</p></div></div>
      <section className="panel store-admin"><div><h2>Stores</h2><p>Add, rename, deactivate, and assign stores. Store numbers connect untouched Wizardline reports to the correct location.</p></div><div className="store-add"><input value={newStoreNumber} onChange={e=>setNewStoreNumber(e.target.value)} placeholder="Store #" inputMode="numeric" maxLength={4}/><input value={newStore} onChange={e=>setNewStore(e.target.value)} placeholder="New store name"/><button className="button secondary" onClick={addStore}><Plus/> Add store</button></div><div className="store-chips">{stores.map(s=><span className={!s.active?"inactive":""} key={s.id}>{s.store_number ? `${s.store_number} · ` : ""}{s.name}<button onClick={()=>renameStore(s)}>Edit</button><button onClick={()=>toggleStore(s)}>{s.active?"Remove":"Restore"}</button></span>)}</div></section>
      <section className="panel supervisor-store-admin"><div><p className="eyebrow">KPI groups</p><h2>Area Supervisor store groups</h2><p>Assign the stores each Area Supervisor manages. Area Supervisors can still compare the whole company; their Area Supervisor view shows only their group.</p></div>
        {supervisors.length ? <><label>Area Supervisor<select value={selectedGroupSupervisor?.id ?? ""} disabled={assignmentSaving} onChange={(event) => setGroupSupervisor(event.target.value)}>{supervisors.map((member) => <option key={member.id} value={member.id}>{member.fullName}</option>)}</select></label>
        <fieldset disabled={assignmentSaving || directoryLoading || Boolean(directoryWarning)} className="supervisor-store-grid"><legend>Assigned stores</legend>{selectedGroupSupervisor && stores.filter((store) => store.active).map((store) => <label className="menu-check" key={store.id}><input type="checkbox" checked={selectedGroupSupervisor.storeId === store.id || Boolean(selectedGroupSupervisor.assignedStoreIds?.includes(store.id))} onChange={(event) => void setStoreAssignment(selectedGroupSupervisor, store.id, event.target.checked)} />{store.name} {store.store_number}</label>)}</fieldset><small>{assignmentSaving ? "Saving assignments…" : "Changes save immediately. Primary stores are included in the group."}</small></>
        : <p>{directoryLoading ? "Loading Area Supervisors…" : "No active Area Supervisors yet. Set a team member’s primary role to Area Supervisor in the directory below, then assign their stores here."}</p>}
      </section>
      {message && <p className="inline-message">{message}</p>}
      {showInvite && (
        <form className="invite-card" onSubmit={invite}>
          <div><p className="eyebrow">New team member</p><h2>Send an invitation</h2></div>
          <label>First name<input value={firstName} onChange={(event) => setFirstName(event.target.value)} autoComplete="given-name" required /></label>
          <label>Last name<input value={lastName} onChange={(event) => setLastName(event.target.value)} autoComplete="family-name" required /></label>
          <label>Work email<input type="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="name@powerspizza.com" required /></label>
          <label>Portal role<select value={role} onChange={(event) => setRole(event.target.value as Role)}><option value="employee">Employee</option><option value="supervisor">Area Supervisor</option><option value="manager">Manager</option><option value="accounting">Accounting</option><option value="admin">Administrator</option></select></label>
          <label>Store<select value={location} onChange={e=>setLocation(e.target.value)}><option value="">Unassigned</option>{stores.filter(s=>s.active).map(s=><option key={s.id}>{s.name}</option>)}</select></label>
          <div className="button-row"><button type="button" className="button secondary" onClick={() => setShowInvite(false)}>Cancel</button><button className="button primary" disabled={saving}>{saving ? "Authorizing…" : "Authorize email"}</button></div>
        </form>
      )}
      {directoryError&&<div className="panel" role="alert"><h2>Team directory could not be loaded</h2><p>{directoryError}</p><button type="button" className="button secondary" onClick={loadDirectory}>Retry</button></div>}
      {directoryWarning&&<div className="panel" role="status"><p>{directoryWarning}</p><button type="button" className="button secondary" onClick={loadDirectory}>Retry</button></div>}
      {!directoryError&&pendingInvites.length>0&&<section className="panel pending-invitations">
        <div><h2>Pending invitations</h2><p>Invitations awaiting first sign-in to the staff portal.</p></div>
        <div className="pending-invite-list">{pendingInvites.map(invitation=><div key={invitation.id}>
          <div><strong>{invitation.fullName}</strong><small>{invitation.email}</small></div>
          <span className="role-pill">{roleLabel(invitation.role)}</span>
          <div className="pending-invite-actions">
            <span>{invitation.location}</span>
            {currentProfile.role==="admin"&&invitation.role==="manager"&&<button type="button" className="button secondary danger" disabled={removingInvite!==null} onClick={()=>void removePendingInvite(invitation)}>
              <Trash2 size={16} aria-hidden="true"/>{removingInvite===invitation.id?"Removing…":"Remove invite"}
            </button>}
          </div>
        </div>)}</div>
      </section>}
      <section className="panel table-panel">
        <div className="table-toolbar team-directory-toolbar"><div><h2>Employee directory</h2><p>{directoryLoading ? "Loading team accounts…" : directoryError ? "Directory unavailable" : directoryFiltersActive ? `${filteredMembers.length} of ${members.length} accounts shown` : `${members.filter((member) => member.active).length} active accounts`}</p></div><label className="search-field"><span className="sr-only">Search by team member name or email</span><Search size={17} /><input value={directorySearch} onChange={(event) => setDirectorySearch(event.target.value)} placeholder="Search name or email" /></label></div>
        <div className="team-directory-filters" aria-label="Employee directory column filters">
          <label>Role<select value={directoryRole} onChange={(event) => setDirectoryRole(event.target.value as "all" | Role)}><option value="all">All roles</option><option value="employee">Employee</option><option value="manager">Manager</option><option value="supervisor">Area Supervisor</option><option value="accounting">Accounting</option><option value="admin">Administrator</option></select></label>
          <label>Location<select value={directoryLocation} onChange={(event) => setDirectoryLocation(event.target.value)}><option value="all">All locations</option>{directoryLocations.map((locationName) => <option key={locationName} value={locationName}>{locationName}</option>)}</select></label>
          <label>Status<select value={directoryStatus} onChange={(event) => setDirectoryStatus(event.target.value as "all" | "active" | "disabled")}><option value="all">All statuses</option><option value="active">Active</option><option value="disabled">Disabled</option></select></label>
          <button type="button" className="button secondary team-directory-clear" disabled={!directoryFiltersActive} onClick={clearDirectoryFilters}>Clear filters</button>
        </div>
        <div className="responsive-table">
          <table>
            <thead><tr><th>Team member</th><th>Role</th><th>Location</th><th>Access</th><th></th></tr></thead>
            <tbody>{filteredMembers.map((member) => (
              <tr key={member.id}>
                <td><div className="person-cell"><span className="avatar small">{member.fullName.slice(0, 1).toUpperCase()}</span><span><strong>{member.fullName}</strong><small>{member.email}</small></span></div></td>
                <td><span className="role-pill">{roleLabel(member.role)}{member.email.toLowerCase() === OWNER_EMAIL ? " · Owner" : ""}</span></td><td>{member.location}</td>
                <td><span className={`access-status ${member.active ? "active" : "inactive"}`}>{member.active ? <UserCheck size={15} /> : <UserX size={15} />}{member.active ? "Active" : "Disabled"}</span></td>
                <td className="member-actions"><button className="icon-button" aria-label={`Open options for ${member.fullName}`} aria-expanded={openMenu === member.id} onClick={() => setOpenMenu(openMenu === member.id ? null : member.id)}><MoreHorizontal size={18} /></button>
                  {openMenu === member.id && <div className="member-menu">
                    <strong>{member.fullName}</strong>
                    <label>First and last name<div className="member-name-editor"><input value={nameDrafts[member.id]??member.fullName} onChange={e=>setNameDrafts(current=>({...current,[member.id]:e.target.value}))}/><button type="button" className="button secondary" disabled={nameSaving===member.id||(nameDrafts[member.id]??member.fullName).trim()===member.fullName} onClick={()=>void saveMemberName(member)}>{nameSaving===member.id?"Saving…":"Save name"}</button></div></label>
                    {member.email.toLowerCase() === OWNER_EMAIL || member.id === currentProfile.id
                      ? <span>This administrator account is protected.</span>
                      : <button type="button" onClick={() => toggle(member.id)}>{member.active ? <><UserX size={15}/> Deactivate access</> : <><UserCheck size={15}/> Reactivate access</>}</button>}
                    <label>Primary store<select value={member.storeId??""} onChange={e=>assignStore(member,e.target.value)}><option value="">Unassigned</option>{stores.filter(s=>s.active).map(s=><option value={s.id} key={s.id}>{s.name}</option>)}</select></label>
                    <label>Primary role<select value={member.role} disabled={member.email.toLowerCase()===OWNER_EMAIL} onChange={e=>changeRole(member,e.target.value as Role)}><option value="employee">Employee</option><option value="supervisor">Area Supervisor</option><option value="manager">Manager</option><option value="accounting">Accounting</option><option value="admin">Administrator</option></select></label>
                    <fieldset className="menu-access-group"><legend>KPI store assignments</legend>{stores.filter(s=>s.active).map(store=><label className="menu-check" key={store.id}><input type="checkbox" disabled={assignmentSaving || Boolean(directoryWarning)} checked={member.storeId===store.id || (member.assignedStoreIds?.includes(store.id)??false)} onChange={e=>setStoreAssignment(member,store.id,e.target.checked)}/>{store.name}</label>)}</fieldset>
                    <fieldset className="menu-access-group"><legend>KPI Dashboard</legend><label className="menu-check"><input type="checkbox" disabled={member.role==="admin"} checked={member.role==="admin"||(member.permissions?.includes("kpi_view")??false)||(member.permissions?.includes("kpi_view_all")??false)} onChange={e=>setKpiAccess(member,e.target.checked)}/> Dashboard access</label><label className="menu-check"><input type="checkbox" disabled={member.role==="admin"||!(member.permissions?.includes("kpi_view")||member.permissions?.includes("kpi_view_all"))} checked={member.role==="admin"||(member.permissions?.includes("kpi_edit_goals")??false)} onChange={e=>setPermission(member,"kpi_edit_goals",e.target.checked)}/> Edit assigned-store goals</label><label className="menu-check"><input type="checkbox" disabled={member.role==="admin"||!(member.permissions?.includes("kpi_view")||member.permissions?.includes("kpi_view_all"))} checked={member.role==="admin"||(member.permissions?.includes("kpi_view_all")??false)} onChange={e=>setPermission(member,"kpi_view_all",e.target.checked)}/> Company &amp; Area Supervisor comparison</label>{member.role==="supervisor"&&<small>Area Supervisors receive all three KPI view levels by default.</small>}</fieldset>
                    <label className="menu-check"><input type="checkbox" checked={member.capabilities?.includes("maintenance")??false} onChange={e=>setCapability(member,"maintenance",e.target.checked)}/> Maintenance responder</label>
                    <label className="menu-check"><input type="checkbox" checked={member.capabilities?.includes("technology")??false} onChange={e=>setCapability(member,"technology",e.target.checked)}/> Technology responder</label>
                  </div>}
                </td>
              </tr>
            ))}{!directoryLoading&&!directoryError&&members.length===0&&<tr><td colSpan={5}>No portal profiles found. Active invitations, if any, are shown above.</td></tr>}{!directoryLoading&&!directoryError&&members.length>0&&filteredMembers.length===0&&<tr><td colSpan={5} className="team-directory-empty">No team members match these filters. Clear or change a filter to see more accounts.</td></tr>}</tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
