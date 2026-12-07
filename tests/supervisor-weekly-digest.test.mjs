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

test("required visits are assessed per store and rush observations cover distinct parts of the week", () => {
  const payload = { areas:[area], unassigned:[{id:"s3",name:"Unassigned Store",store_number:null}], notes:{}, visits:[
    visit("General Supervisor Visit"), visit("Game Day visit"),
    visit("General Supervisor Visit","s2"), visit("Rush observation"), visit("Rush observation","s2","2026-12-10"),
    visit("Opening visit"), visit("Closing visit"), visit("Closed visit"), visit("Feel-good visit"),
  ] };
  const result = digestSummary(payload);
  assert.equal(result.total,9);
  assert.equal(result.storeCount,3);
  assert.equal(result.missingCount,2);
  assert.deepEqual(result.areas[0].stores.map(store=>store.missing), [[],["Game Day visit"]]);
  assert.deepEqual(result.areas[0].missing, ["Weekend rush observation (Fri/Sat)"]);
  payload.visits.push(visit("Rush observation","s2","2026-12-12"),visit("Game Day visit","s2"));
  assert.deepEqual(digestSummary(payload).areas[0].missing, []);
  assert.equal(digestSummary(payload).missingCount,1);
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
