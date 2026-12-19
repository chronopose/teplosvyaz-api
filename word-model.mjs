import { randomInt } from 'node:crypto';
import { readFile } from 'node:fs/promises';

export const wordKey = (word) => word.toLowerCase().replaceAll('ё', 'е');
export const threshold = 35;
const chainLength = 5;

export async function loadWordModel(path) {
  const file = await readFile(path);
  if (file.length < 8 || file.toString('ascii', 0, 4) !== 'TV01') {
    throw new Error('Неверный формат локальной модели.');
  }
  const end = 8 + file.readUInt32LE(4);
  const { dimensions, words, nouns } = JSON.parse(file.toString('utf8', 8, end));
  const size = dimensions * words.length;
  if (dimensions !== 300 || file.length - end !== size || nouns.length < chainLength) {
    throw new Error('Неполный файл локальной модели.');
  }
  const matrix = new Int8Array(file.buffer, file.byteOffset + end, size);
  const indexes = new Map(words.map((word, index) => [wordKey(word), index]));
  const inverseLengths = new Float64Array(words.length);
  for (let index = 0; index < words.length; index++) {
    let squares = 0;
    for (let column = index * dimensions; column < (index + 1) * dimensions; column++) {
      squares += matrix[column] * matrix[column];
    }
    if (!squares) throw new Error('В локальной модели найден пустой вектор.');
    inverseLengths[index] = 1 / Math.sqrt(squares);
  }

  function similarity(left, right) {
    let product = 0;
    const leftOffset = left * dimensions;
    const rightOffset = right * dimensions;
    for (let i = 0; i < dimensions; i++) product += matrix[leftOffset + i] * matrix[rightOffset + i];
    return Math.max(0, Math.min(1, product * inverseLengths[left] * inverseLengths[right]));
  }

  const toScore = (cosine) => Math.round(cosine * 100);
  const neighbors = new Map();
  function nearest(index) {
    if (neighbors.has(index)) return neighbors.get(index);
    const best = [];
    for (const candidate of nouns) {
      if (candidate === index) continue;
      const score = toScore(similarity(index, candidate));
      if (score < threshold || (best.length === 16 && score <= best.at(-1).score)) continue;
      const position = best.findIndex((entry) => entry.score < score);
      best.splice(position < 0 ? best.length : position, 0, { candidate, score });
      if (best.length > 16) best.pop();
    }
    if (neighbors.size >= 256) neighbors.delete(neighbors.keys().next().value);
    neighbors.set(index, best);
    return best;
  }

  return {
    rate(left, right) {
      const first = indexes.get(wordKey(left));
      const second = indexes.get(wordKey(right));
      if (first === undefined || second === undefined) {
        return { score: 0, reason: 'Одного из слов нет в локальном словаре.' };
      }
      const cosine = similarity(first, second);
      return {
        score: toScore(cosine),
        reason: 'Косинусная близость по модели «Тайга» — ' + cosine.toFixed(3).replace('.', ',') + '.',
      };
    },
    chain(previous) {
      for (let attempt = 0; attempt < 8; attempt++) {
        const seed = nouns[randomInt(Math.min(nouns.length, 1000))];
        if (words[seed] === previous?.[0]) continue;
        const path = [seed];
        while (path.length < chainLength) {
          const current = path.at(-1);
          const used = new Set(path.map((index) => wordKey(words[index]).slice(0, 4)));
          const options = nearest(current)
            .filter(({ candidate }) => !used.has(wordKey(words[candidate]).slice(0, 4)))
            .slice(0, 6);
          if (!options.length) break;
          path.push(options[randomInt(options.length)].candidate);
        }
        if (path.length === chainLength) return path.map((index) => words[index]);
      }
      return null;
    },
  };
}
