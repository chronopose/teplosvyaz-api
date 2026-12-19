import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { gameServer } from './server.mjs';

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'teplosvyaz-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const words = ['снег', 'сугроб', 'лёд', 'мороз', 'вьюга', 'иней', 'кактус'];
  const header = Buffer.from(JSON.stringify({ dimensions: 300, words, nouns: [0, 1, 2, 3, 4, 5] }));
  const prefix = Buffer.alloc(8);
  prefix.write('TV01');
  prefix.writeUInt32LE(header.length, 4);
  const vectors = Buffer.alloc(words.length * 300);
  for (let index = 0; index < words.length - 1; index++) vectors[index * 300] = 100;
  vectors[6 * 300 + 1] = 100;
  const path = join(dir, 'tayga.tv');
  await writeFile(path, Buffer.concat([prefix, header, vectors]));
  return path;
}

async function listen(t, path) {
  const server = gameServer(path);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return 'http://127.0.0.1:' + server.address().port;
}

async function post(origin, route, body, expectedStatus = 200) {
  const response = await fetch(origin + '/api/' + route, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const result = await response.json();
  assert.equal(response.status, expectedStatus, JSON.stringify(result));
  return result;
}

test('сервер сообщает об отсутствии файла весов', async (t) => {
  const url = await listen(t, join(tmpdir(), 'missing-teplosvyaz-model.tv'));
  const status = await (await fetch(url + '/api/status')).json();
  assert.equal(status.ready, false);
  assert.match((await post(url, 'round', {}, 503)).error, /Не найден файл модели/);
});

test('API игры работает с локальными весами', async (t) => {
  const origin = await listen(t, await fixture(t));

  await t.test('API публикует контракт и показывает статус модели', async () => {
    assert.equal((await fetch(origin)).status, 404);
    const response = await fetch(origin + '/api/openapi.json');
    assert.equal(response.status, 200);
    const spec = await response.json();
    assert.equal(spec.openapi, '3.1.1');
    assert.deepEqual(Object.keys(spec.paths).sort(), [
      '/api/check', '/api/hint', '/api/openapi.json', '/api/round', '/api/status', '/api/step',
    ]);
    const status = await (await fetch(origin + '/api/status')).json();
    assert.deepEqual(status, { ready: true, model: 'Тайга', threshold: 35, middleCount: 3 });
  });

  await t.test('разрешённый клиент получает CORS-заголовки', async () => {
    const allowed = await fetch(origin + '/api/step', {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://chronopose.github.io',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Private-Network': 'true',
      },
    });
    assert.equal(allowed.status, 204);
    assert.equal(allowed.headers.get('access-control-allow-origin'), 'https://chronopose.github.io');
    assert.equal(allowed.headers.get('access-control-allow-private-network'), 'true');
    const local = await fetch(origin + '/api/status', { headers: { Origin: 'http://127.0.0.1:3200' } });
    assert.equal(local.headers.get('access-control-allow-origin'), 'http://127.0.0.1:3200');
    const denied = await fetch(origin + '/api/status', { headers: { Origin: 'https://example.com' } });
    assert.equal(denied.status, 403);
  });

  await t.test('холодный шаг можно заменить, а готовая цепочка принимается', async () => {
    const round = await post(origin, 'round', {}, 201);
    assert.notEqual(round.start, round.finish);
    const cold = await post(origin, 'step', { id: round.id, index: 0, word: 'кактус' });
    assert.equal(cold.accepted, false);
    assert.equal(cold.links[0].score, 0);
    const unknown = await post(origin, 'step', { id: round.id, index: 0, word: 'абвгджщзз' });
    assert.match(unknown.links[0].reason, /нет в локальном словаре/);
    await post(origin, 'step', { id: round.id, index: 1, word: 'иней' }, 409);

    const chain = [round.start];
    for (const index of [0, 1, 2]) {
      const { word } = await post(origin, 'hint', { id: round.id, index });
      const step = await post(origin, 'step', { id: round.id, index, word });
      assert.equal(step.accepted, true);
      assert.equal(step.complete, index === 2);
      assert.equal(step.links.length, index === 2 ? 2 : 1);
      assert.deepEqual(await post(origin, 'step', { id: round.id, index, word }), step);
      chain.push(word);
    }
    const result = await post(origin, 'check', { id: round.id, middle: chain.slice(1) });
    assert.equal(result.accepted, true);
    assert.equal(result.links.length, 4);
    const next = await post(origin, 'round', { previousId: round.id }, 201);
    assert.notEqual(next.start, round.start);
  });
});
