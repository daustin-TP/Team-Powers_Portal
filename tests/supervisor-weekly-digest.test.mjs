import assert from "node:assert/strict";
import test from "node:test";
import { digestEmail, digestSummary } from "../supabase/functions/supervisor-weekly-digest/model.ts";

const stores = [
  {id:"s1",name:"Example North",store_number:"1001"},
  {id:"s2",name:"Example South",store_number:"1002"},
];
const area = {id:"a",name:"Example Supervisor",stores};
const visit = (type, store_id = "s1", visit_date = "2026-12-07", wins = []) => ({
  id:type.replaceAll(" ","-"), supervisor_id:"a", store_id, visit_date, type, wins,
});

test("General Supervisor and Game Day are required for each store", () => {
  const payload = { areas:[area], unassigned:[{id:"s3",name:"Unassigned Store",store_number:null}], notes:{}, visits:[
    visit("General Supervisor Visit"), visit("Game Day visit"),
    visit("General Supervisor Visit","s2"), visit("Rush observation"), visit("Rush observation","s2","2026-12-10"),
    visit("Opening visit"), visit("Closing visit"), visit("Closed visit"), visit("Feel-good visit"),
    visit("General Supervisor Visit","s3"),
  ] };
  const result = digestSummary(payload);
  assert.equal(result.total,9);
  assert.equal(result.storeCount,2);
  assert.equal(result.missingCount,1);
  assert.deepEqual(result.areas[0].stores.map(store=>store.missing), [[],["Game Day visit"]]);
  assert.deepEqual(result.areas[0].missing, []);
  payload.visits.push(visit("Rush observation","s2","2026-12-12"),visit("Game Day visit","s2"));
  assert.deepEqual(digestSummary(payload).areas[0].missing, []);
  assert.equal(digestSummary(payload).missingCount,0);
  const copy = digestEmail("2026-12-07",payload,"https://example.com/");
  assert.doesNotMatch(copy.html,/Unassigned Store/);
  assert.doesNotMatch(copy.text,/Unassigned Store/);
});

test("the recap flags each planned tracked visit that lacks its own submitted log", () => {
  const plan = (id, type, store_id = "s1") => ({
    id, type, store_id, supervisor_id:"a", store_name:"Example North", visit_date:"2026-12-07", start_time:"17:00:00",
  });
  const payload = {areas:[area],unassigned:[],notes:{}, visits:[
    {...visit("Opening visit","s1","2026-12-08"),schedule_id:"open"},
    visit("Rush observation"),
    {...visit("Closing visit"),schedule_id:"different-plan"},
  ], planned:[
    plan("open","Opening visit"), plan("rush-1","Rush observation"), plan("rush-2","Rush observation"),
    plan("closed","Closed visit"), plan("closing","Closing visit"), plan("feel-good","Feel-good visit"),
    plan("unassigned","Closing visit","s3"),
  ]};
  const summary = digestSummary(payload).areas[0];
  assert.equal(summary.planned,5);
  assert.deepEqual(summary.missing.map(visit=>visit.id),["rush-2","closed","closing"]);
  const copy = digestEmail("2026-12-07",payload,"https://example.com/");
  assert.match(copy.html,/3 of 5 planned rush/);
  assert.match(copy.text,/Example North · Closing visit · Mon, Dec 7, 5:00 p.m./);
  assert.doesNotMatch(copy.text,/Feel-good visit/);
});

test("both email formats call out missing visits and escape supervisor-entered text", () => {
  const payload = {areas:[area],unassigned:[],notes:{a:"Worked on <dispatch> coverage."},visits:[
    visit("General Supervisor Visit","s1","2026-12-07",["Good <coaching>"]),
  ]};
  const copy = digestEmail("2026-12-07",payload,"https://example.com/");
  assert.match(copy.subject,/Dec 7, 2026.*Dec 13, 2026/);
  assert.match(copy.html,/2 of 2 stores missing/);
  assert.match(copy.html,/Good &lt;coaching&gt;/);
  assert.doesNotMatch(copy.html,/<dispatch>/);
  assert.match(copy.text,/Missing: General Supervisor Visit, Game Day visit/);
  assert.match(copy.text,/Worked on <dispatch> coverage/);
});

test("the recap includes what leadership assigned and the supervisor’s response", () => {
  const assignment = {
    supervisor_id:"a",store_id:"s1",store_name:"Example North",metric:"food",
    assigned_by:"Example Director",assigned_at:"2026-12-07T16:00:00Z",
  };
  const payload = {areas:[area],visits:[],notes:{},followups:[
    {...assignment,note:"Review prep <labels>.",outcome:"Ran a coaching shift and corrected labels.",responded_at:"2026-12-09T16:00:00Z"},
    {...assignment,metric:"adt",note:"Check dispatch coverage.",outcome:null,responded_at:null},
    {...assignment,store_id:"unassigned",note:"Exclude this store.",outcome:null,responded_at:null},
  ]};
  const summary = digestSummary(payload).areas[0];
  assert.deepEqual(summary.followups.map(action=>action.metric),["adt","food"]);
  const copy = digestEmail("2026-12-07",payload,"https://example.com/");
  assert.match(copy.text,/1 awaiting action · 1 action taken/);
  assert.match(copy.text,/Assigned by Example Director · Dec 7/);
  assert.match(copy.text,/Requested: Review prep <labels>\.\nAction taken · Dec 9\nRan a coaching shift and corrected labels/);
  assert.match(copy.html,/Review prep &lt;labels&gt;\./);
  assert.match(copy.html,/Check dispatch coverage\..*Awaiting action/s);
  assert.doesNotMatch(copy.text,/Exclude this store/);
});
