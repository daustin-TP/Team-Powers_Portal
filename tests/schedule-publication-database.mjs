import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { Client } = createRequire(import.meta.url)('pg');
const connectionString = process.env.SCHEDULER_TEST_DATABASE_URL;
assert.match(connectionString ?? '', /^postgres(?:ql)?:\/\/[^/]*@(?:127\.0\.0\.1|localhost):\d+\//,
  'Use a disposable local PostgreSQL cluster.');
const open = async () => {
  const client = new Client({ connectionString });
  await client.connect();
  await client.query("set statement_timeout = '8s'");
  return client;
};

const db = await open();
const first = await open();
const second = await open();
const outsider = await open();
const migration = readFileSync(new URL('../supabase/migrations/20261205161422_atomic_schedule_publication.sql', import.meta.url), 'utf8');
const schema = readFileSync(new URL('../supabase/migrations/202610010016_kpi_and_labor_operating_system.sql', import.meta.url), 'utf8');
const table = (name) => schema.match(new RegExp(`create table if not exists public.${name} \\(.*?\\n\\);`, 's'))[0];

try {
  await db.query(`
    do $$ begin
      if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
      if not exists (select 1 from pg_roles where rolname='anon') then create role anon; end if;
    end $$;
    create schema auth;
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
    grant usage on schema auth to authenticated;
    create type public.portal_role as enum ('employee','manager','supervisor','admin');
    create table public.stores (id uuid primary key, name text not null);
    create table public.profiles (id uuid primary key, store_id uuid, full_name text, role public.portal_role, active boolean);
    create table public.labor_team_members (id uuid primary key);
    create function public.current_portal_role() returns public.portal_role language sql stable security definer
      as $$ select role from public.profiles where id=auth.uid() and active $$;
    create function public.can_access_store(target uuid) returns boolean language sql stable security definer
      as $$ select exists(select 1 from public.profiles where id=auth.uid() and active and (store_id=target or role='admin')) $$;
    ${['labor_week_plans','labor_daily_projections','labor_shifts','labor_schedule_publications'].map(table).join('\n')}
    grant select, insert, update, delete on public.labor_week_plans, public.labor_daily_projections,
      public.labor_shifts, public.labor_schedule_publications to authenticated;
    alter table public.labor_week_plans enable row level security;
    create policy store_access on public.labor_week_plans to authenticated
      using (public.can_access_store(store_id));
  `);
  const store = randomUUID();
  const otherStore = randomUUID();
  const manager = randomUUID();
  const otherManager = randomUUID();
  const employee = randomUUID();
  const assigned = randomUUID();
  const plan = randomUUID();
  const legacy = randomUUID();
  const legacyHistory = randomUUID();
  await db.query("insert into stores values ($1,'Test Store'),($2,'Other Test Store')", [store, otherStore]);
  await db.query("insert into profiles values ($1,$3,'Manager','manager',true),($2,$4,'Manager Two','manager',true),($5,$3,'Staff','employee',true)",
    [manager, otherManager, store, otherStore, employee]);
  await db.query('insert into labor_team_members values ($1)', [assigned]);
  await db.query("insert into labor_week_plans(id,store_id,week_start) values($1,$3,'2026-12-07'),($2,$3,'2026-12-14')", [plan, legacy, store]);
  await db.query(`insert into labor_schedule_publications(id,week_plan_id,store_id,week_start,published_by,snapshot)
    values($1,$2,$3,'2026-12-14',$4,'{"legacy":true}')`, [legacyHistory, legacy, store, manager]);
  await db.query('begin');
  await db.query(migration);
  await db.query('commit');
  const role = async (client, actor) => {
    await client.query('set role authenticated');
    await client.query("select set_config('test.uid',$1,false)", [actor]);
  };
  await role(first, manager);
  await role(second, manager);
  await role(outsider, otherManager);
  const view = async (week = plan) => ({
    shifts: (await db.query(`select id,week_plan_id,day_of_week,role,start_time,end_time,assigned_member_id,notes,source
      from labor_shifts where week_plan_id=$1`, [week])).rows,
    projections: (await db.query('select day_of_week,projected_sales from labor_daily_projections where week_plan_id=$1', [week])).rows
      .map((row) => ({ ...row, projected_sales: Number(row.projected_sales) })),
  });
  const publish = async (client, key, snapshot, week = plan) =>
    (await client.query('select publish_labor_schedule($1,$2,$3) as result', [week, key, snapshot])).rows[0].result;
  const shift = (await first.query(`insert into labor_shifts(week_plan_id,day_of_week,role,start_time,end_time,assigned_member_id)
    values($1,0,'driver','15:00','21:00',$2) returning id`, [plan, assigned])).rows[0].id;
  await first.query('insert into labor_daily_projections(week_plan_id,day_of_week,projected_sales) values($1,0,2450.73)', [plan]);
  const visible = await view();
  visible.shifts[0].start_time = '15:00';

  // Hold the first publication open while two real sessions contend for the week.
  const firstKey = randomUUID();
  const concurrentKey = randomUUID();
  await first.query('begin');
  const initial = await publish(first, firstKey, visible);
  assert.equal(initial.revision, 1);
  assert.equal(initial.created, true);
  const concurrent = publish(second, concurrentKey, visible);
  await new Promise((resolve) => setTimeout(resolve, 150));
  const { rows: [{ blocked }] } = await db.query('select cardinality(pg_blocking_pids($1)) > 0 as blocked', [second.processID]);
  assert.equal(blocked, true);
  assert.equal((await db.query('select status from labor_week_plans where id=$1', [plan])).rows[0].status, 'draft');
  await first.query('commit');
  assert.deepEqual(await concurrent, { ...initial, created: false });
  assert.deepEqual(await publish(first, firstKey, visible), { ...initial, created: false });
  console.log('PASS first publication, simultaneous requests, duplicate request');

  // Discard the response after commit, and then recover it after the schedule changes.
  await first.query("update labor_shifts set end_time='22:00' where id=$1", [shift]);
  assert.equal((await db.query('select status from labor_week_plans where id=$1', [plan])).rows[0].status, 'draft');
  assert.deepEqual(await publish(second, concurrentKey, null), { ...initial, current: false, created: false });
  await assert.rejects(publish(first, randomUUID(), visible), { code:'PT409', message:'schedule_publish_stale' });
  const updated = await view();
  const revised = await publish(first, randomUUID(), updated);
  assert.equal(revised.revision, 2);
  assert.equal(revised.created, true);
  const { rows: versions } = await db.query(`select revision, snapshot->'shifts'->0->>'end_time' as shift_end,
    snapshot->'shifts'->0->>'assigned_member_id' as assigned_member from labor_schedule_publications where week_plan_id=$1 order by revision`, [plan]);
  assert.deepEqual(versions, [
    { revision:1, shift_end:'21:00:00', assigned_member:assigned },
    { revision:2, shift_end:'22:00:00', assigned_member:assigned },
  ]);
  assert.equal((await publish(first, randomUUID(), await view(legacy), legacy)).revision, 2);
  assert.deepEqual((await db.query('select snapshot from labor_schedule_publications where id=$1', [legacyHistory])).rows[0].snapshot, { legacy:true });
  console.log('PASS lost response, stale view, republication, existing draft with history, unchanged assignments/history');

  // Verify a failure after the history insert rolls back the publication and keeps the key reusable.
  await first.query("update labor_daily_projections set projected_sales=2500 where week_plan_id=$1", [plan]);
  await db.query(`create function reject_test_status() returns trigger language plpgsql as $$
    begin raise exception 'test write failed'; end $$;
    create trigger reject_test_status before update on labor_week_plans
      for each row when (new.status='published') execute function reject_test_status();`);
  const retryKey = randomUUID();
  const target = await view();
  await assert.rejects(publish(first, retryKey, target), /test write failed/);
  const { rows: [uncommitted] } = await db.query(`select status,published_at,
    (select count(*)::int from labor_schedule_publications where week_plan_id=$1) as count
    from labor_week_plans where id=$1`, [plan]);
  assert.deepEqual(uncommitted, { status:'draft', published_at:null, count:2 });
  await db.query('drop trigger reject_test_status on labor_week_plans');
  assert.equal((await publish(first, retryKey, target)).revision, 3);
  await assert.rejects(publish(outsider, randomUUID(), target), { code:'42501' });
  await role(outsider, employee);
  await assert.rejects(publish(outsider, randomUUID(), target), { code:'42501' });
  await assert.rejects(first.query("insert into labor_schedule_publications(week_plan_id) values($1)", [plan]), { code:'42501' });
  console.log('PASS transactional rollback and retry, store/role boundaries');

  // An edit that already has the week lock wins. The publisher must not
  // record the old view, even though it was valid when the request started.
  await first.query('begin');
  await first.query("update labor_shifts set end_time='23:00' where id=$1", [shift]);
  const staleRequest = assert.rejects(publish(second, randomUUID(), target), {
    code:'PT409', message:'schedule_publish_stale',
  });
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal((await db.query('select cardinality(pg_blocking_pids($1)) > 0 as blocked', [second.processID])).rows[0].blocked, true);
  await first.query('commit');
  await staleRequest;

  // An interrupted write that never committed can publish with the same key.
  const interrupted = randomUUID();
  const newest = await view();
  await first.query('begin');
  assert.equal((await publish(first, interrupted, newest)).revision, 4);
  await first.query('rollback');
  assert.equal((await publish(second, interrupted, newest)).revision, 4);
  console.log('PASS edit racing publish, interruption before commit');
} finally {
  await Promise.all([db.end(), first.end(), second.end(), outsider.end()]);
}
