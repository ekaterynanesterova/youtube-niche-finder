// Чистота привязки канала к теме.
//
// Канал попадает в тему одним роликом: поиск «space documentary» нашёл у него
// один фильм, и с этого дня весь канал числится космическим. Так в кандидатах
// AFTERLIGHT первыми оказались Доггерленд, Марианская впадина, саблезубые и
// даже Joe Bartolozzi с GTA6 — каналы, у которых космос случаен.
//
// Правило простое: у канала, привязанного к теме канала-получателя (seed с
// полем channel), должна быть заметная доля роликов по этой теме. Если её нет,
// привязка снимается и записывается, почему. Ролики канала из базы никуда не
// деваются, меняется только то, к какой теме он причислен.
//
// Словари по заголовкам — грубо, но других признаков у нас нет: содержимое
// ролика API не отдаёт. Порог низкий намеренно: канал, где космос — треть,
// космическим остаётся; снимаются только те, где он случаен.

const VOCAB = {
  afterlight: new RegExp('\\b(' + [
    'space', 'universe', 'cosmos', 'cosmic', 'galax\\w*', 'planet\\w*', 'stars?', 'stellar', 'sun', 'solar',
    'moons?', 'lunar', 'mars', 'martian', 'jupiter', 'saturn', 'venus', 'mercury', 'uranus', 'neptune', 'pluto',
    'asteroids?', 'comets?', 'meteor\\w*', 'black holes?', 'neutron', 'pulsars?', 'magnetars?', 'quasars?',
    'nebula\\w*', 'supernova\\w*', 'nasa', 'spacex', 'webb', 'hubble', 'telescopes?', 'astronaut\\w*',
    'astronom\\w*', 'orbit\\w*', 'light[- ]years?', 'interstellar', 'exoplanets?', 'aliens?', 'extraterrestrial',
    'voyager', 'apollo', 'rockets?', 'europa', 'titan', 'enceladus', 'kuiper', 'oort', 'betelgeuse', 'andromeda',
    'milky way', 'big bang', 'dark matter', 'dark energy', 'wormholes?', 'multiverse', 'spacetime', 'relativity',
    'weltraum', 'universum', 'galaxien?', 'sterne?', 'schwarze\\w* l[oö]ch\\w*', 'sonnensystem', 'planeten?',
    'kosmos', 'raumfahrt', 'mond',
  ].join('|') + ')\\b', 'i'),
};

export const PURITY = { minTitles: 5, minShare: 0.3 };

// Каналы, привязку которых к темам с меткой channel стоит проверить.
// Возвращает список снятых привязок — для лога и для проверки.
export function purifyChannelSeeds(db, seeds, opts = PURITY) {
  const owner = new Map(seeds.filter((s) => s.channel && VOCAB[s.channel]).map((s) => [s.id, s.channel]));
  if (!owner.size) return [];

  const titles = new Map();
  for (const v of Object.values(db.videos)) {
    if (!v?.channelId) continue;
    let a = titles.get(v.channelId);
    if (!a) titles.set(v.channelId, (a = []));
    a.push(v.title ?? '');
  }

  const dropped = [];
  for (const ch of Object.values(db.channels)) {
    const mine = (ch.seeds ?? []).filter((id) => owner.has(id));
    if (!mine.length) continue;
    const t = titles.get(ch.id) ?? [];
    if (t.length < opts.minTitles) continue;            // мало заголовков — не судим
    const share = {};
    for (const id of mine) {
      const target = owner.get(id);
      share[target] ??= t.filter((x) => VOCAB[target].test(x)).length / t.length;
      if (share[target] >= opts.minShare) continue;
      ch.seeds = ch.seeds.filter((x) => x !== id);
      (ch.seedsDropped ??= {})[id] = `${target}: ${Math.round(share[target] * 100)}% роликов по теме`;
      dropped.push({ channel: ch.title ?? ch.id, seed: id, share: share[target] });
    }
  }
  return dropped;
}

// Не возвращать снятую привязку на следующем поиске.
export const seedDropped = (ch, id) => !!ch?.seedsDropped?.[id];
