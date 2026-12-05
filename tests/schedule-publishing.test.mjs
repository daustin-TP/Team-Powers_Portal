import assert from 'node:assert/strict';
import test from 'node:test';
import { createSchedulePublisher } from '../src/lib/schedulePublishing.ts';

const sessionStorage = new Map();
globalThis.window = {
  sessionStorage: {
    getItem: (key) => sessionStorage.get(key) ?? null,
    setItem: (key, value) => sessionStorage.set(key, value),
    removeItem: (key) => sessionStorage.delete(key),
  },
};
const confirmed = (created = true) => ({ data: { revision: 1, current: true, created }, error: null, status: 200 });
const stale = { data: null, error: { code: 'PT409', message: 'schedule_publish_stale' }, status: 409 };
const offline = { data: null, error: { message: 'Connection interrupted' }, status: 0 };

test('a second click while publishing starts no additional request', async () => {
  const publish = createSchedulePublisher();
  let calls = 0;
  let resolveResponse;
  const response = new Promise((resolve) => { resolveResponse = resolve; });
  const send = () => { calls++; return response; };
  const first = publish('manager/week-1', 'visible shifts', send);
  assert.deepEqual(await publish('manager/week-1', 'visible shifts', send), { kind: 'duplicate' });
  resolveResponse(confirmed());
  assert.equal((await first).kind, 'published');
  assert.equal(calls, 1);
});

test('a lost response retries with the exact same key and clears it after confirmation', async () => {
  const key = 'manager/week-2';
  const publish = createSchedulePublisher();
  const requests = [];
  const result = await publish(key, 'visible shifts', async (request, includeSnapshot) => {
    assert.equal(includeSnapshot, true);
    requests.push(request);
    if (requests.length === 1) throw new Error('Response lost after commit');
    return confirmed(false);
  });
  assert.equal(result.kind, 'published');
  assert.equal(requests.length, 2);
  assert.equal(requests[0], requests[1]);
  assert.equal(sessionStorage.has(key), false);
});

test('a retry after reload keeps its key and only checks for a receipt when the schedule has changed', async () => {
  const key = 'manager/week-3';
  let pending;
  const first = await createSchedulePublisher()(key, 'old shifts', async (id) => {
    pending = id;
    return offline;
  });
  assert.equal(first.kind, 'unconfirmed');
  assert.equal(sessionStorage.get(key).includes('old shifts'), false);
  const afterReload = createSchedulePublisher();
  const result = await afterReload(key, 'new shifts', async (id, includeSnapshot) => {
    assert.equal(id, pending);
    assert.equal(includeSnapshot, false);
    return stale;
  });
  assert.equal(result.kind, 'stale');
  const afterReview = await afterReload(key, 'new shifts', async (id, includeSnapshot) => {
    assert.notEqual(id, pending);
    assert.equal(includeSnapshot, true);
    return confirmed();
  });
  assert.equal(afterReview.kind, 'published');
});
