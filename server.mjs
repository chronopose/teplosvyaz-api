import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { loadWordModel, threshold, wordKey } from './word-model.mjs';

const middleCount = 3;
const clientOrigins = new Set([
  'https://chronopose.github.io',
  'http://127.0.0.1:3200',
  'http://localhost:3200',
  ...(process.env.CLIENT_ORIGIN || '').split(',').map((origin) => origin.trim()).filter(Boolean),
]);
const defaultModelPath = new URL('./models/tayga.tv', import.meta.url);
const wordPattern = /^[а-яё]+(?:-[а-яё]+)*$/iu;
const validWord = (word) =>
  typeof word === 'string' && word.length <= 32 && wordPattern.test(word);
const uniqueWords = (words) => new Set(words.map(wordKey)).size === words.length;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function scoreLinks(words, model) {
  return words.slice(0, -1).map((from, index) => {
    const to = words[index + 1];
    return { ...model.rate(from, to), from, to };
  });
}

function send(response, status, data, type = 'application/json; charset=utf-8') {
  response.writeHead(status, {
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  response.end(type.startsWith('application/json') ? JSON.stringify(data) : data);
}

async function readJson(request) {
  if (!request.headers['content-type']?.startsWith('application/json')) {
    request.resume();
    throw new HttpError(415, 'Ожидаются данные в формате JSON.');
  }
  const chunks = [];
  let size = 0;
  let tooLarge = false;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 4096) tooLarge = true;
    if (!tooLarge) chunks.push(chunk);
  }
  if (tooLarge) throw new HttpError(413, 'Слишком большой запрос.');
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
    return body;
  } catch {
    throw new HttpError(400, 'Не удалось прочитать запрос.');
  }
}

export function gameServer(modelPath = process.env.LOCAL_VECTORS_PATH || defaultModelPath) {
  const rounds = new Map();
  const loading = loadWordModel(modelPath).then(
    (model) => ({ model }),
    (error) => ({ error }),
  );
  function getRound(id) {
    const round = rounds.get(id);
    if (!round || round.expiresAt <= Date.now()) {
      rounds.delete(id);
      throw new HttpError(404, 'Раунд истёк. Начните новый раунд.');
    }
    return round;
  }

  return createServer(async (request, response) => {
    try {
      const path = new URL(request.url, 'http://localhost').pathname;
      if (path.startsWith('/api/')) {
        response.setHeader('Vary', 'Origin');
        const origin = request.headers.origin;
        const sameOrigin = origin === 'http://' + request.headers.host
          || origin === 'https://' + request.headers.host;
        if (origin && !sameOrigin && !clientOrigins.has(origin)) {
          return send(response, 403, { error: 'Клиенту с этого адреса доступ запрещён.' });
        }
        if (clientOrigins.has(origin)) {
          response.setHeader('Access-Control-Allow-Origin', origin);
          if (request.method === 'OPTIONS') {
            response.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
            response.setHeader('Access-Control-Allow-Headers', 'Content-Type');
            if (request.headers['access-control-request-private-network'] === 'true') {
              response.setHeader('Access-Control-Allow-Private-Network', 'true');
            }
            response.writeHead(204).end();
            return;
          }
        }
      }
      if (request.method === 'GET' && path === '/api/openapi.json') {
        const specification = await readFile(new URL('./docs/openapi.json', import.meta.url), 'utf8');
        return send(response, 200, JSON.parse(specification));
      }
      if (request.method === 'GET' && path === '/api/status') {
        const { model } = await loading;
        return send(response, 200, { ready: Boolean(model), model: 'Тайга', threshold, middleCount });
      }
      if (request.method === 'POST' && path === '/api/round') {
        const { previousId } = await readJson(request);
        const { model, error } = await loading;
        if (!model) {
          const message = error.code === 'ENOENT'
            ? 'Не найден файл модели «Тайга». Подготовьте его по инструкции в README.'
            : 'Не удалось прочитать модель «Тайга». Проверьте файл весов.';
          throw new HttpError(503, message);
        }
        const previous = rounds.get(previousId);
        const words = model.chain(previous?.words);
        if (!words) throw new HttpError(503, 'Не удалось подобрать цепочку. Попробуйте ещё раз.');
        const now = Date.now();
        for (const [id, round] of rounds) if (round.expiresAt <= now) rounds.delete(id);
        if (rounds.size >= 300) rounds.delete(rounds.keys().next().value);
        const id = randomUUID();
        rounds.set(id, { words, steps: [], expiresAt: now + 60 * 60 * 1000 });
        return send(response, 201, { id, start: words[0], finish: words.at(-1) });
      }
      if (request.method === 'POST' && path === '/api/hint') {
        const { id, index } = await readJson(request);
        const { words } = getRound(id);
        if (!Number.isInteger(index) || index < 0 || index >= middleCount) {
          throw new HttpError(400, 'Нет подсказки для этой позиции.');
        }
        return send(response, 200, { word: words[index + 1] });
      }
      if (request.method === 'POST' && path === '/api/step') {
        const { id, index, word } = await readJson(request);
        const { model } = await loading;
        const round = getRound(id);
        const { words, steps } = round;
        if (!validWord(word)) throw new HttpError(400, 'Введите одно русское слово.');
        const candidate = word.toLowerCase();
        if (Number.isInteger(index) && steps[index]?.word === candidate) {
          return send(response, 200, steps[index].result);
        }
        if (index !== steps.length || index >= middleCount) {
          throw new HttpError(409, 'Этот шаг недоступен или уже завершён.');
        }
        const acceptedWords = steps.map((step) => step.word);
        if (!uniqueWords([words[0], ...acceptedWords, candidate, words.at(-1)])) {
          throw new HttpError(400, 'Это слово уже есть в цепочке.');
        }
        const neighbors = [acceptedWords.at(-1) ?? words[0], candidate];
        if (index === middleCount - 1) neighbors.push(words.at(-1));
        const links = scoreLinks(neighbors, model);
        const accepted = links.every(({ score }) => score >= threshold);
        const result = { accepted, links, complete: accepted && index === middleCount - 1 };
        if (accepted) steps.push({ word: candidate, result });
        return send(response, 200, result);
      }
      if (request.method === 'POST' && path === '/api/check') {
        const { id, middle } = await readJson(request);
        const { words } = getRound(id);
        if (!Array.isArray(middle) || middle.length !== middleCount || !middle.every(validWord)) {
          throw new HttpError(400, 'Введите три русских слова. В каждом поле должно быть одно слово.');
        }
        const chain = [words[0], ...middle.map((word) => word.toLowerCase()), words.at(-1)];
        if (!uniqueWords(chain)) throw new HttpError(400, 'Все пять слов цепочки должны быть разными.');
        const { model } = await loading;
        const links = scoreLinks(chain, model);
        return send(response, 200, { accepted: links.every(({ score }) => score >= threshold), links });
      }
      return send(response, 404, { error: 'Страница не найдена.' });
    } catch (error) {
      if (!(error instanceof HttpError)) console.error(error);
      return send(response, error.status ?? 500, {
        error: error instanceof HttpError ? error.message : 'Ошибка сервера. Повторите попытку.',
      });
    }
  });
}

export function startServer() {
  const port = Number(process.env.PORT ?? 3210);
  return gameServer().listen(port, process.env.HOST || '127.0.0.1', () => {
    console.log('API «Теплосвязь»: http://127.0.0.1:' + port + '/api/status');
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startServer();
}
