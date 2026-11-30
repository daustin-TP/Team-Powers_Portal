import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const context={exports:{},Set};
vm.runInNewContext(ts.transpileModule(readFileSync(new URL('../supabase/functions/support-notifications/model.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,context);
const model=context.exports;
const supportSource=readFileSync(new URL('../src/components/SupportTickets.tsx',import.meta.url),'utf8');
const notificationSource=readFileSync(new URL('../supabase/functions/support-notifications/index.ts',import.meta.url),'utf8');
const multiplePhotosMigration=readFileSync(new URL('../supabase/migrations/20261124131923_support_ticket_multiple_photos.sql',import.meta.url),'utf8');

test('maintenance and technology requests accept and preserve multiple photos',()=>{
  assert.match(supportSource,/MAX_REQUEST_PHOTOS = 6/);
  assert.match(supportSource,/<PhotoPickers multiple/);
  const picker = readFileSync(new URL("../src/components/PhotoPickers.tsx", import.meta.url), "utf8");
  assert.match(picker, /aria-label=\{libraryLabel\}[^>]*multiple=\{multiple\}/);
  assert.match(picker, /aria-label=\{cameraLabel\}[^>]*capture="environment"/);
  assert.match(supportSource,/image_paths: uploaded\.paths/);
  assert.match(supportSource,/support_ticket_updates\(id,note,status,image_path,image_paths/);
  assert.match(multiplePhotosMigration,/add column if not exists image_paths text\[\]/i);
  assert.match(multiplePhotosMigration,/cardinality\(image_paths\) <= 6/i);
  assert.match(multiplePhotosMigration,/name = any\(t\.image_paths\)/i);
  assert.match(notificationSource,/Array\.isArray\(ticket\.image_paths\)/);
  assert.match(notificationSource,/maxCombinedBytes = 12 \* 1024 \* 1024/);
});

test('support email identifies the request, store, and lifecycle event',()=>{
  const submitted=model.supportNotificationCopy({event:'submitted',area:'technology',storeName:'Smithville 5491',severity:'red',description:'Internet is down <script>alert(1)</script>',stepsTaken:'Restarted equipment',externalTicketNumber:'ISP-123',equipmentType:'Powers Router',equipmentLabel:'Office Router',photoAttached:true,photoAvailableInDash:true,submittedBy:'Store Manager',actedBy:'Responder',portalUrl:'https://dash.example/'});
  assert.equal(submitted.subject,'[Technology] New request — Smithville 5491');
  assert.match(submitted.text,/Submitted by: Store Manager/);
  assert.match(submitted.text,/Internet is down/);
  assert.match(submitted.text,/ISP-123/);
  assert.match(submitted.text,/Powers Router/);
  assert.match(submitted.html,/Office Router/);
  assert.match(submitted.html,/DASH-OS/);
  assert.match(submitted.html,/submitted photo is attached/i);
  assert.match(submitted.html,/too large to attach/i);
  assert.match(submitted.text,/available inside DASH-OS/i);
  assert.doesNotMatch(submitted.html,/<script>/);

  const completed=model.supportNotificationCopy({event:'completed',area:'maintenance',storeName:'Baxter 1443',severity:'green',description:'Repair complete',submittedBy:'Manager',actedBy:'District Manager',portalUrl:'https://dash.example/'});
  assert.equal(completed.subject,'[Maintenance] Request completed — Baxter 1443');
  assert.match(completed.text,/Completed by: District Manager/);
});

test('responder recipients are active-email-safe and deduplicated',()=>{
  const recipients=model.uniqueRecipients([
    {id:'1',email:'Responder@powerspizza.com'},
    {id:'2',email:'responder@powerspizza.com'},
    {id:'3',email:null},
    {id:'4',email:'second@powerspizza.com'},
  ]);
  assert.deepEqual(Array.from(recipients,entry=>entry.id),['1','4']);
});
