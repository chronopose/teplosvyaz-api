import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

const origin = process.argv[2] || 'http://127.0.0.1:3210';

let ready = false;
for (let attempt = 0; attempt < 20 && !ready; attempt++) {
  try {
    const response = await fetch(origin + '/api/status', { signal: AbortSignal.timeout(1000) });
    ready = response.ok && (await response.json()).ready === true;
  } catch {
    // The container may still be starting.
  }
  if (!ready) await delay(500);
}
assert.ok(ready, 'API did not load the packaged model');

async function post(route, data, status = 200) {
  const response = await fetch(origin + '/api/' + route, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
  const body = await response.json();
  assert.equal(response.status, status, JSON.stringify(body));
  return body;
}

const { id, start, finish } = await post('round', {}, 201);
const cold = await post('step', { id, index: 0, word: 'фывапролдж' });
assert.equal(cold.accepted, false);
const chain = [start];
for (let index = 0; index < 3; index++) {
  const { word } = await post('hint', { id, index });
  const step = await post('step', { id, index, word });
  assert.equal(step.accepted, true);
  assert.equal(step.complete, index === 2);
  chain.push(word);
}
assert.equal((await post('check', { id, middle: chain.slice(1) })).accepted, true);
console.log('Container round completed: ' + [...chain, finish].join(' → '));
