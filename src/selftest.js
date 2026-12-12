// Проверка счётной части на синтетических данных: ключ для этого не нужен.
import { computeMetrics } from './metrics.js';
import { renderReport, score } from './report.js';
import { Quota, BudgetExhausted } from './quota.js';
import { Translator } from './translate.js';
import { explore, snapshot, survey, isMissing } from './collect.js';
import { isBlocked, isAdLimited, promote, stopWords, topicShape, phrases } from './topics.js';
import { conveyorProfile, liveIncome, liveProfile, queryKeywords, seedIndex, videoNiches, wordFrequency, nounEvidence, quantile, titleLanguage, reachable, isFilmUpload } from './metrics.js';
import { Quota as Q2 } from './quota.js';
import { renderBrief } from './brief.js';
import { buildQuery, splitQuery, scoreHarvest, pickFormat } from './formats.js';
import { needFormat } from './tune.js';
import { purifyChannelSeeds, seedDropped } from './purity.js';
import { pullData, pushData, snapshotLocal, remoteConfigured, looksMissing } from './remote.js';
import { buildFocus } from './focus.js';
import { readJson, ROOT, packVideos, unpackVideos, packSeries, unpackSeries, packChannels, unpackChannels, latestBase } from './store.js';
import { join } from 'node:path';
import { median, dominantLang, channelBaseline, targetMonthlyViews } from './metrics.js';

let failed = 0;
const check = (name, cond) => {
  console.log(`${cond ? '  ok  ' : ' FAIL '} ${name}`);
  if (!cond) failed++;
};

// --- квота ---
const q = new Quota(250);
q.spend('search'); q.spend('search');
check('квота считает 2 поиска как 200 юнитов', q.spent === 200);
check('на третий поиск денег нет', !q.canAfford('search'));
check('на videos.list ещё хватает', q.canAfford('videos'));
try { q.spend('search'); check('перерасход кидает BudgetExhausted', false); }
catch (e) { check('перерасход кидает BudgetExhausted', e instanceof BudgetExhausted); }

check('медиана чётной длины', median([1, 2, 3, 4]) === 2.5);
check('медиана игнорирует пустые', median([]) === null);
check('язык канала — по большинству видео', dominantLang([{lang:'en-US'},{lang:'en'},{lang:'de'}]) === 'en');
check('язык не выводится из двух рынков', dominantLang([{}], ['de','en']) === null);

// --- правила по темам ---
// Ограничение теперь по рынку, а не общее: на немецком темы Третьего рейха не
// ищутся, на английском ищутся и помечаются как урезанные по рекламе.
check('военная тематика не идёт в немецкую разведку',
  isBlocked('hitler Doku', 'de') && isBlocked('drittes reich', 'de') && isBlocked('weltkrieg', 'de'));
check('на английском та же тема разрешена',
  !isBlocked('hitler documentary', 'en') && !isBlocked('world war 2 documentary', 'en'));
check('слово ловится по границе, а не по подстроке',
  !isBlocked('erreicht Doku', 'de') && !isAdLimited('warsaw architecture'));
check('обычные темы никуда не попадают',
  !isBlocked('dinosaur documentary', 'de') && !isAdLimited('dinosaur documentary'));
check('военная тематика помечена как урезанная по рекламе',
  isAdLimited('world war 2 documentary') && isAdLimited('hitler documentary') && isAdLimited('ww2 aircraft'));
check('запрещённое для рынка не попадает в разведку даже первым кандидатом',
  promote({ candidates: [{ phrase: 'hitler bunker', channels: 9, lift: 30 },
                         { phrase: 'tiefsee', channels: 4, lift: 5 }],
            seeds: [], limit: 2, lang: 'de' })
    .every((t) => !t.de.includes('hitler')));

// --- разведка вслепую ---
// Чарт mostPopular существует не для всех пар «страна + категория». 404 на
// отсутствующий чарт уронил ночной прогон целиком — это не должно повториться.
{
  const q = { spend() {}, canAfford: () => true };
  const db = { channels: {}, state: {} };
  const markets = { en: { regionCode: 'US' }, de: { regionCode: 'DE' } };
  const api = { quota: q, async trending({ videoCategoryId }) {
    if (videoCategoryId === '27') throw new Error('videos 404: Requested entity was not found.');
    return { items: [{ snippet: { channelId: 'ch' + videoCategoryId } }] };
  } };
  await explore({ api, db, markets, thresholds: { trendingCategories: ['27', '28'] } });
  check('отсутствующий чарт не роняет разведку', Object.keys(db.channels).length === 1);
  check('канал из trending заведён правильно',
    db.channels.ch28?.id === 'ch28' && Array.isArray(db.channels.ch28.seeds));

  const broken = { quota: q, async trending() { throw new Error('внезапная поломка'); } };
  const db2 = { channels: {}, state: {} };
  await explore({ api: broken, db: db2, markets, thresholds: { trendingCategories: ['28'] } });
  check('непредвиденная ошибка в необязательном слое не роняет прогон', true);
}

// --- переводчик ---
const fakeFetch = (body, ok = true) => async () => ({ ok, json: async () => body });
const okBody = { responseData: { translatedText: 'перевод' } };

{
  const t = new Translator({ fetchImpl: fakeFetch(okBody) });
  check('перевод возвращается', await t.translate('Sonnensystem', 'de') === 'перевод');
  check('второй раз берётся из кеша', await t.translate('Sonnensystem', 'de') === 'перевод');
  check('сеть дёрнута ровно один раз', t.stats.fetched === 1 && t.stats.hit === 1);
}
{
  // Предупреждение сервиса о лимите не должно осесть в кеше навсегда.
  const t = new Translator({ fetchImpl: fakeFetch({ responseData: { translatedText:
    'MYMEMORY WARNING: YOU USED ALL AVAILABLE FREE TRANSLATIONS FOR TODAY' } }) });
  check('предупреждение о лимите не выдаётся за перевод', await t.translate('Test', 'de') === null);
  check('после лимита сервис больше не дёргается', t.blocked === true);
  check('мусор не попал в кеш', Object.keys(t.cache).length === 0);
}
{
  const t = new Translator({ fetchImpl: fakeFetch(okBody), charBudget: 5 });
  check('длинное название не переводится сверх бюджета',
    await t.translate('очень длинное название ролика', 'de') === null);
  check('пропуск по бюджету посчитан', t.stats.skipped === 1);
}
{
  const t = new Translator({ fetchImpl: async () => { throw new Error('сеть недоступна'); } });
  check('падение сети не роняет прогон', await t.translate('Test', 'de') === null);
  check('падение сети посчитано как неудача', t.stats.failed === 1);
{
  // Пять неудач подряд — сервис лежит, дальше стучаться бессмысленно.
  const dead = new Translator({ fetchImpl: async () => { throw new Error('нет сети'); } });
  for (let i = 0; i < 5; i++) await dead.translate('текст' + i, 'de');
  check('после пяти неудач подряд переводчик отключается', dead.blocked === true);
  const before = dead.stats.failed;
  await dead.translate('ещё', 'de');
  check('отключённый переводчик больше не ходит в сеть', dead.stats.failed === before);
}
}

// --- синтетическая база ---
const now = '2026-08-18T00:00:00.000Z';
const day = (n) => new Date(Date.parse(now) - n * 86400000).toISOString();

const channels = {};
const videos = {};
const seeds = [{ id: 'open', group: 'Тест', de: 'offen', en: 'open' },
               { id: 'closed', group: 'Тест', de: 'gesperrt', en: 'closed' }];

// Ниша «open»: молодые каналы дают выбросы — дверь открыта.
for (let c = 0; c < 4; c++) {
  const id = `young${c}`;
  channels[id] = { id, title: `Jung ${c}`, seeds: ['open'], markets: ['de'],
                   firstUploadAt: day(200), firstUploadComplete: true, publishedAt: day(200), subscribers: 900 };
  for (let v = 0; v < 12; v++) {
    videos[`${id}v${v}`] = { id: `${id}v${v}`, channelId: id, title: `offen Folge ${v}`,
      publishedAt: day(40 + v * 10), durationSec: 1500, views: 150000, likes: 6000, comments: 600, lang: 'de' };
  }
  // один выброс — ×10 к медиане
  videos[`${id}hit`] = { id: `${id}hit`, channelId: id, title: `offen Treffer ${c}`,
    publishedAt: day(20), durationSec: 1800, views: 1500000, likes: 60000, comments: 4500, lang: 'de' };
}

// Ниша «closed»: выбросы только у старых каналов — дверь закрыта.
for (let c = 0; c < 3; c++) {
  const id = `old${c}`;
  channels[id] = { id, title: `Alt ${c}`, seeds: ['closed'], markets: ['de'],
                   firstUploadAt: day(2000), firstUploadComplete: true, publishedAt: day(2000), subscribers: 1500000 };
  for (let v = 0; v < 12; v++) {
    videos[`${id}v${v}`] = { id: `${id}v${v}`, channelId: id, title: `gesperrt Folge ${v}`,
      publishedAt: day(40 + v * 10), durationSec: 1500, views: 250000, likes: 7500, comments: 600, lang: 'de' };
  }
  videos[`${id}hit`] = { id: `${id}hit`, channelId: id, title: `gesperrt Treffer alt ${c}`,
    publishedAt: day(20), durationSec: 1800, views: 2500000, likes: 75000, comments: 4500, lang: 'de' };
}

const thresholds = { minDurationSec: 480, medianMinVideoAgeDays: 30, velocityMaxVideoAgeDays: 60,
  snapshotMaxAgeDays: 150, medianMinMatureVideos: 5,
  targetMonthlyUsd: 2000, rpmUsd: 5, breakoutViews: 100000, workingViews: 20000,
  outlierRatio: 3, outlierMinViews: 20000, youngChannelDays: 365,
  conveyorMinutesPerWeek: 180 };

const snapshots = [
  { date: day(7), videos: { young0hit: [1000000] } },
  { date: day(0), videos: { young0hit: [1500000] } },
];

const current = {};
for (const [id, v] of Object.entries(videos)) {
  current[id] = [v.views, v.likes, v.comments];
  delete v.views; delete v.likes; delete v.comments;
}

const m = computeMetrics({ db: { channels, videos, current }, seeds, thresholds, snapshots, now, primaryLang: 'de' });

check('база канала — медиана зрелых видео', m.channels.young0.medianViews === 150000);
check('тощая база не даёт медианы',
  channelBaseline([{ publishedAt: day(100), views: 5 }, { publishedAt: day(90), views: 7 }],
                  thresholds, now).medianViews === null);
check('выброс посчитан как ×10', Math.round(m.videos.find((v) => v.id === 'young0hit').outlierRatio) === 10);
check('доход канала оценён в деньгах', m.channels.young0.monthlyUsd > 2000);
check('канал признан состоявшимся', m.channels.young0.earning === true);
check('ниша open полностью проницаема', m.niches.open.permeability === 1);
check('ниша closed непроницаема', m.niches.closed.permeability === 0);
check('выбросы схлопнуты по каналам', m.niches.open.outlierChannels === 4);
check('молодых каналов пробилось 4', m.niches.open.youngOutlierChannels === 4);
check('у старой ниши молодых нет', m.niches.closed.youngOutlierChannels === 0);
check('длина выброса измерена', m.niches.open.medianOutlierMinutes === 30);
// Ниша, где пробился один-единственный канал, в рейтинг попадать не должна:
// это может быть везение конкретного канала, а не открытая дверь.
check('одиночный выброс не считается нишей',
  score({ permeability: 1, outlierChannels: 1, youngOutlierChannels: 1,
          medianOutlierViews: 500000, conveyorShare: 0, medianLikeRate: 0.04 }) === null);
check('скорость роста взята из снапшотов', m.videos.find((v) => v.id === 'young0hit').velocity != null);
check('open ранжируется выше closed', score(m.niches.open) > score(m.niches.closed));
check('доверие честно занижено при 2 снапшотах', /низкая/.test(m.niches.open.confidence));

// Возраст канала на момент выстрела: 200 дней жизни минус 20 дней назад = 180.
check('возраст канала на момент выстрела',
  Math.round(m.videos.find((v) => v.id === 'young0hit').channelAgeAtUploadDays) === 180);

const md = renderReport(m, seeds);
check('отчёт содержит рейтинг', md.includes('## Рейтинг'));
check('отчёт содержит сравнение рынков', md.includes('Немецкий против английского'));
check('отчёт ставит open первым', md.indexOf('**open**') < md.indexOf('**closed**'));

// Недолистанный архив: возраст обязан падать обратно на дату регистрации,
// иначе канал притворится молодым и раздует проницаемость ниши.
const partial = computeMetrics({
  db: {
    channels: { p1: { id: 'p1', seeds: ['open'], markets: ['de'],
                      firstUploadAt: day(30), firstUploadComplete: false, publishedAt: day(3000) } },
    videos: { p1v: { id: 'p1v', channelId: 'p1', title: 'offen p1', publishedAt: day(60), durationSec: 1500, lang: 'de' } },
    current: { p1v: [10000, 100, 10] },
  },
  seeds, thresholds, snapshots: [], now, primaryLang: 'de',
});
check('недолистанный архив не омолаживает канал',
  Math.round(partial.channels.p1.ageDays) === 3000);
check('основа возраста названа честно',
  partial.channels.p1.ageBasis === 'регистрация канала');

// Конвейер: канал, выпускающий больше трёх часов готового видео в неделю.
// Возраст тут ни при чём — важен физически невозможный объём.
const conveyor = { publishedAt: day(400), firstUploadComplete: false, seeds: ['open'], markets: ['de'] };
const cv = {}, ccur = {};
for (let i = 0; i < 60; i++) {            // 60 роликов по два часа за 90 дней
  cv['c' + i] = { id: 'c' + i, channelId: 'c1', title: 'offen c' + i, publishedAt: day(i + 5), durationSec: 7200, lang: 'de' };
  ccur['c' + i] = [30000, 200, 10];
}
const conv = computeMetrics({ db: { channels: { c1: { id: 'c1', ...conveyor } }, videos: cv, current: ccur },
  primaryLang: 'de',
                              seeds, thresholds, snapshots: [], now });
// Лотерейный канал: двести роликов, один выстрел. Он не должен считаться
// пробившимся — иначе ниша выглядит открытой из-за чужого везения.
const lot = computeMetrics({
  db: {
    channels: { L: { id: 'L', seeds: ['open'], markets: ['de'],
                     firstUploadAt: day(200), firstUploadComplete: true, publishedAt: day(200) } },
    videos: Object.fromEntries(Array.from({ length: 40 }, (_, i) =>
      ['L' + i, { id: 'L' + i, channelId: 'L', title: 'offen L' + i, publishedAt: day(40 + i), durationSec: 1500, lang: 'de' }])),
    current: Object.fromEntries(Array.from({ length: 40 }, (_, i) => ['L' + i, [i === 0 ? 90000 : 900, 10, 1]])),
  },
  seeds, thresholds, snapshots: [], now, primaryLang: 'de',
});
check('видео без темы в заголовке в нишу не попадает',
  lot.videos.every((v) => v.seeds.includes('open')));
check('одиночный выстрел не выводит канал на цель', lot.channels.L.earning === false);
check('такой канал помечен как недотягивающий', lot.channels.L.lottery === true);
check('ниша из лотерейных каналов не проницаема', lot.niches.open.permeability === null);
check('доля недотягивающих посчитана', lot.niches.open.lotteryShare === 1);
check('цель в просмотрах выведена из денег', targetMonthlyViews(thresholds) === 400000);

check('конвейер пойман по объёму хронометража', conv.niches.open.conveyorShare === 1);
check('минуты в неделю посчитаны', Math.round(conv.channels.c1.minutesPerWeek) === 560);

// --- бриф для другого чата ---
// Бриф собирается из payload сайта, где часть полей — объекты. Один такой
// в шаблоне даёт [object Object] и незаметно уезжает в файл, который читает
// другой чат. Проверяем, что текст остаётся текстом.
const brief = renderBrief({
  computedAt: now,
  snapshotDays: 5,
  dbSize: { channels: 12, videos: 340 },
  seedsDone: 7, seedsTotal: 9,
  // Пороги берём настоящие: бриф расшифровывает по ним метрики, и на
  // урезанном наборе проверка «нет пустых подстановок» ловила бы фикстуру,
  // а не код.
  thresholds: readJson(join(ROOT, 'config/thresholds.json')),
  headline: 'Заголовок',
  markets: { de: { channels: 5, young: 4, youngEarning: 1, youngRate: 0.25 },
             en: { channels: 7, young: 6, youngEarning: 3, youngRate: 0.5 } },
  verdict: [{
    id: 'open', lang: 'en', market: 'английский', query: 'open documentary', ru: 'открытая тема',
    fresh: 24805, freshOver20k: 0.62, young: 5, usd: 777, nicheChannels: 16, minutes: 42,
    why: 'почему', risk: 'риск',
    effort: { hoursPerWeek: 5.5, hoursPerMonth: 24, minutes: 42 },
    rivals: [{ title: 'Канал', age: 114, exact: true, subs: 18600, usd: 1969, fresh: 32443,
               inNiche: 32, videos: 49, young: true }],
  }],
  examples: { open: { en: [{ title: 'Title', titleRu: 'Заголовок', views: 73506, minutes: 30,
                             channel: 'Канал', channelAge: 74, earning: true, usd: 1969 }] } },
  archetypes: [{ channels: 4, young: 3, fastestDays: 91, medianUsd: 7685, medianCatalog: 63,
                 medianMinutesPerWeek: 102, topics: [{ topic: 'ancient', channels: 4 }],
                 examples: [{ title: 'Mack' }] }],
  pending: [{ query: 'whales documentary', ru: null, lang: 'en', channels: 4, fresh: 32852 }],
});
check('бриф не содержит невыведенных объектов', !brief.includes('[object'));
// Ниша под урезанной рекламой должна нести предупреждение рядом с цифрой
// дохода — иначе оценка по общей ставке читается как обещание.
const briefWar = renderBrief({
  computedAt: now, snapshotDays: 5, dbSize: { channels: 12, videos: 340 },
  seedsDone: 7, seedsTotal: 9, thresholds: readJson(join(ROOT, 'config/thresholds.json')),
  headline: 'Заголовок', markets: {}, examples: {}, archetypes: [], pending: [],
  adLimitedWhy: 'Реклама там ограничена.',
  verdict: [{ id: 'ww2-doku', lang: 'en', market: 'английский', query: 'world war 2 documentary',
              ru: 'Вторая мировая', adLimited: true, fresh: 9000, freshOver20k: 0.2, young: 3,
              usd: 900, nicheChannels: 20, minutes: 40, why: 'почему', risk: 'риск', rivals: [] }],
});
check('ниша с урезанной рекламой предупреждает об этом',
  briefWar.includes('Реклама урезана') && briefWar.includes('завышен'));
check('бриф не содержит пустых подстановок', !brief.includes('undefined') && !brief.includes('NaN'));
check('в брифе есть правила по темам', brief.includes('только на английском') && brief.includes('§86a'));
check('в брифе есть таблица конкурентов', brief.includes('Канал') && brief.includes('32 из 49'));
check('трудозатраты выведены текстом', brief.includes('5.5 ч готового видео в неделю'));
check('в брифе стоит ссылка на свежий срез', brief.includes('docs/brief.md'));

// --- разбор запроса в ключевые слова ---
// Общий список служебных слов съедал содержательные: немецкое «war» (был)
// убивало английское «war» (война), и от «world war 2 documentary» оставалось
// одно «world».
check('английское war переживает разбор', queryKeywords('world war 2 documentary', 'en').includes('war'));
check('немецкое war отсеивается как служебное', !queryKeywords('war Doku', 'de').length);
check('формат вычищается', !queryKeywords('antarctica documentary', 'en').includes('documentary'));
check('голая цифра не становится словом', !queryKeywords('world war 2', 'en').includes('2'));
check('списки служебных слов разные', stopWords('en').has('the') && !stopWords('en').has('war')
      && stopWords('de').has('war'));

// --- привязка видео к теме ---
// Проверка подстрокой засчитывала «world» внутри «underworld».
{
  const idx = seedIndex([{ id: 'ww2', en: 'world war 2 documentary' },
                         { id: 'dino', en: 'dinosaur documentary' }], ['en'], {});
  const hit = (t) => videoNiches(t.toLowerCase(), idx, 'en');
  check('тема ловится, когда слова запроса на месте', hit('The Last Days of World War II').includes('ww2'));
  check('множественное число не мешает', hit('Giant Dinosaurs Explained').includes('dino'));
  check('якорь внутри чужого слова не считается',
    !hit('Vyacheslav Ivankov, King of the Russian Underworld').includes('ww2'));
  check('одного слова из запроса мало',
    !hit('Animals Of The World 4K - Scenic Wildlife Film').includes('ww2'));
}

// --- выбор якорей ---
// Частоты приходили из db.channels, где языка нет вовсе: обе карты выходили
// пустыми, и «два самых редких слова» вырождалось в «первые два». Разные темы
// про засыпание получали одни якоря и один список видео на всех.
{
  const chans = { c1: { lang: 'en' } };
  const wf = wordFrequency([{ channelId: 'c1', title: 'sleep sleep sleep story' }], chans);
  check('частоты слов считаются, когда язык канала известен', wf.en.size > 0);
  check('частоты пусты, когда языка нет', wordFrequency([{ channelId: 'c1', title: 'x yyy' }], { c1: {} }).en.size === 0);
  const idx = seedIndex([{ id: 'a', en: 'documentary to fall asleep to' },
                         { id: 'b', en: 'sleep stories for adults' }], ['en'], {});
  const same = JSON.stringify(idx.en[0].anchors) === JSON.stringify(idx.en[1].anchors);
  check('разные темы не получают одинаковые якоря', !same);
  check('в якоря идут все значимые слова запроса',
    idx.en[1].anchors.length === queryKeywords('sleep stories for adults', 'en').length);
}

// --- броня квоты ---
// Разведка тратит по 100 юнитов и раньше съедала бюджет до снапшота: срез
// обрывался на 72 000 видео из 95 000, и всё найденное за день оставалось
// без цифр.
{
  const q = new Q2(300);
  q.reserve(250);
  check('до брони обычный слой не дотягивается', q.canAfford('search') === false);
  check('броня доступна тому, кто её просил', q.canAfford('search', { useReserve: true }) === true);
  q.spend('search', { useReserve: true });
  check('трата из брони списывается с общего счёта', q.spent === 100);
  check('остаток без брони считается честно', q.remaining() === -50);
  check('остаток с бронёй показывает, сколько ещё можно снять',
        q.remaining({ useReserve: true }) === 200);
  let threw = false;
  try { new Q2(100).reserve(90), (() => { const z = new Q2(100); z.reserve(90); z.spend('search'); })(); }
  catch (e) { threw = e instanceof BudgetExhausted; }
  check('попытка залезть в броню кидает BudgetExhausted', threw);
}

// --- порядок обхода в снапшоте ---
// Срез шёл по базе с начала и обрывался на остатке бюджета всегда в одном и
// том же месте. Новые видео дописываются в конец — и не получали цифр никогда.
{
  const mk = (id, ageDays) => [id, { id, channelId: 'c', title: id,
    publishedAt: new Date(Date.parse(now) - ageDays * 86400000).toISOString(), durationSec: 900 }];
  const vids = Object.fromEntries([
    ...Array.from({ length: 60 }, (_, i) => mk('old' + i, 400)),
    ...Array.from({ length: 40 }, (_, i) => mk('new' + i, 10)),
  ]);
  const asked = [];
  const q = new Q2(1);                      // хватает ровно на один вызов: 50 роликов из 100
  const api = { quota: q, videos: async (ids, opts) => {
    asked.push(...ids);
    q.spend('videos', opts);                // api.call тратит юнит сам
    return { items: ids.map((id) => ({ id, statistics: { viewCount: '100' } })) };
  } };
  const dbs = { videos: vids, current: {}, state: {} };
  const hist = await snapshot({ api, db: dbs, thresholds: { snapshotMaxAgeDays: 150 } });
  check('молодые ролики обходятся первыми', asked.slice(0, 40).every((id) => id.startsWith('new')));
  check('за один вызов ушло ровно 50 роликов', asked.length === 50);
  check('в историю попали только молодые', Object.keys(hist).every((id) => id.startsWith('new')));
  check('старые тоже обходятся, но после молодых', asked.some((id) => id.startsWith('old')));
  check('курсор по старым сдвинулся', (dbs.state.snapshotCursor ?? 0) > 0);

  // Второй прогон должен продолжить с того места, где кончился первый.
  const asked2 = [];
  const q2 = new Q2(1);
  const api2 = { quota: q2, videos: async (ids, opts) => {
    asked2.push(...ids); q2.spend('videos', opts);
    return { items: ids.map((id) => ({ id, statistics: { viewCount: '100' } })) };
  } };
  await snapshot({ api: api2, db: dbs, thresholds: { snapshotMaxAgeDays: 150 } });
  const oldFirst = asked.filter((id) => id.startsWith('old'));
  const oldSecond = asked2.filter((id) => id.startsWith('old'));
  check('второй прогон берёт другие старые ролики',
    oldSecond.length > 0 && oldSecond.some((id) => !oldFirst.includes(id)));
}

// --- ролики, которых YouTube больше не отдаёт ---
// Тринадцать тысяч удалённых и скрытых роликов запрашивались каждый день,
// а лог называл это нехваткой брони.
{
  const mk = (id) => [id, { id, channelId: 'c', title: id,
    publishedAt: new Date(Date.parse(now) - 10 * 86400000).toISOString(), durationSec: 900 }];
  const vids = Object.fromEntries(['live1', 'live2', 'dead1'].map(mk));
  const dbs = { videos: vids, current: {}, state: {} };
  let lastAsked = [];
  const run = async () => {
    const q = new Q2(100);
    lastAsked = [];
    await snapshot({ api: { quota: q, videos: async (ids, opts) => {
      lastAsked.push(...ids); q.spend('videos', opts);
      return { items: ids.filter((id) => id !== 'dead1').map((id) => ({ id, statistics: { viewCount: '5' } })) };
    } }, db: dbs, thresholds: { snapshotMaxAgeDays: 150 } });
  };
  await run();
  check('промах записан', dbs.state.videoMiss?.dead1?.[0] === 1);
  check('живой ролик промахом не считается', !dbs.state.videoMiss?.live1);
  await run(); await run();
  check('после трёх промахов ролик ещё спрашивали', lastAsked.includes('dead1'));
  await run();
  check('потом он отдыхает', !lastAsked.includes('dead1') && lastAsked.includes('live1'));
  dbs.state.videoMiss.dead1[1] = new Date(Date.parse(now) - 31 * 86400000).toISOString().slice(0, 10);
  await run();
  check('через месяц его спрашивают снова', lastAsked.includes('dead1'));
  dbs.state.videoMiss.live2 = [1, now.slice(0, 10)];
  await run();
  check('вернувшийся ролик вычеркнут из промахов', !dbs.state.videoMiss.live2);
}

// --- запрос обязан называть предмет ---
// «documentary to fall asleep to» описывает настроение, а не тему: под него
// подходит дождь, ветер и музыка для медитации. Метрики такой ниши описывают
// весь жанр, а не тему, и квоту на неё тратить незачем.
{
  const shape = (q, l) => topicShape(queryKeywords(q, l));
  check('запрос из одного настроения темой не считается',
    !shape('documentary to fall asleep to', 'en').ok);
  check('аудитория предметом не является', !shape('sleep stories for adults', 'en').ok);
  check('обрывок заголовка предметом не является',
    !shape('found something documentary', 'en').ok && !shape('finish documentary', 'en').ok);
  check('предмет с настроением — это тема', shape('space to fall asleep to', 'en').ok);
  check('предмет выделен из настроения',
    shape('space to fall asleep to', 'en').subjects.join() === 'space');
  check('обычная тема проходит', shape('antarctica documentary', 'en').ok
        && shape('dinosaur documentary', 'en').ok);
  check('немецкая тема с настроением проходит', shape('Weltraum zum Einschlafen', 'de').ok);
  check('у широкого запроса есть объяснение', typeof shape('finish documentary', 'en').reason === 'string');
  check('автопоиск не берёт запрос без предмета',
    promote({ candidates: [{ phrase: 'found something', channels: 9, lift: 30 },
                           { phrase: 'ancient egypt', channels: 4, lift: 5 }],
              seeds: [], limit: 2, lang: 'en' })
      .every((t) => !t.en.includes('found something')));
  // Обрывки кликбейтных заголовков, которые автопоиск заводил темами.
  const junk = ['the truth about sense', 'the truth about beyond', 'happening right documentary',
                'changes full story', 'years ago explained', 'true scale explained',
                'people live documentary', 'thriller action documentary', 'review documentary'];
  check('обрывки кликбейта темой не считаются', junk.every((q) => !shape(q, 'en').ok));
  const real = ['the truth about monks', 'great white shark documentary', 'mount kailash explained',
                'iceberg documentary', 'ancient egypt documentary', 'animal attacks documentary',
                'pharaoh documentary', 'film analysis documentary', 'neutron star supernova',
                'ancient humans documentary'];
  check('настоящие темы рядом с общими словами проходят', real.every((q) => shape(q, 'en').ok));
  check('общие слова из запроса не вычёркиваются',
    shape('great white shark documentary', 'en').subjects.join(' ') === 'great white shark');
}

// --- немецкое слово: существительное или нет ---
// Списком слов немецкий мусор не переберёшь. Зато существительные пишутся
// с большой буквы, и корпус это показывает: Einsatz, Giganten, Weltraum —
// 100% заглавных; gebaut, spannende, grausamste — 13–20%.
{
  const titles = [];
  for (let i = 0; i < 12; i++) {
    titles.push({ title: 'Wie der Einsatz der Maschinen gebaut wurde' });
    titles.push({ title: 'Der grosse Einsatz und die spannende Geschichte' });
  }
  const ev = nounEvidence(titles);
  const share = (w) => (ev.cap.get(w) ?? 0) / (ev.tot.get(w) ?? 1);
  check('существительное распознано по регистру', share('einsatz') > 0.9 && share('maschinen') > 0.9);
  check('глагол и прилагательное — нет', share('gebaut') < 0.2 && share('spannende') < 0.2);
  check('запрос без существительного отсеивается',
    !topicShape(['gebaut'], { lang: 'de', nouns: ev }).ok);
  check('запрос с существительным проходит',
    topicShape(['einsatz'], { lang: 'de', nouns: ev }).ok);
  // «wurde» в фикстуре стоит со строчной, но правило регистра — только для
  // немецкого: в английском Title Case заглавные ни о чём не говорят.
  check('немецкое правило ловит и слово вне списка',
    !topicShape(['wurde'], { lang: 'de', nouns: ev }).ok);
  check('английский этим правилом не судим',
    topicShape(['wurde'], { lang: 'en', nouns: ev }).ok);
  check('слово без набранной статистики не судим',
    topicShape(['zeppelin'], { lang: 'de', nouns: ev }).ok);
}

// --- связка только из соседних слов ---
// Служебные слова схлопывались, и связка перепрыгивала через них: из
// «Most Beautiful Place on Earth» получалось «place earth» — обрывок шаблона
// с высоким подъёмом, уезжавший в разведку как тема.
{
  const p1 = phrases('Most Beautiful Place on Earth');
  check('связка через служебное слово не собирается', !p1.includes('place earth'));
  check('соседние слова связкой остаются', p1.includes('beautiful place'));
  const p2 = phrases('The Great White Shark Hunt');
  check('длинная связка из соседних слов цела', p2.includes('great white shark'));
  check('одиночные слова остаются', p2.includes('shark'));
}

// --- фокусная ниша ---
// Вопрос по своей нише другой, чем по чужим: не «куда идти», а «что сейчас
// происходит». Значит суточный прирост и ускорение, а не медианы за три месяца.
{
  const day = (n) => new Date(Date.parse(now) - n * 86400000).toISOString();
  const chan = { c1: { id: 'c1', title: 'Космо', lang: 'en', ageDays: 100, monthlyUsd: 900,
                       subscribers: 1000, catalogCount: 40 } };
  const mk = (id, t, views, age) => ({ id, channelId: 'c1', title: t, views, ageDays: age,
                                       durationSec: 1800, seeds: ['sp'], publishedAt: day(age) });
  const metrics = {
    thresholds: { youngChannelDays: 365 },
    channels: chan,
    videos: [mk('v1', 'Nebula collapse explained', 10000, 10),
             mk('v2', 'Ancient star map found', 5000, 200)],
  };
  // Три среза: у v1 прирост вчера 100, сегодня 900 — это ускорение в девять раз.
  const snapshots = [
    { date: day(2), videos: { v1: [9000], v2: [4900] } },
    { date: day(1), videos: { v1: [9100], v2: [4950] } },
    { date: day(0), videos: { v1: [10000], v2: [5000] } },
  ];
  const f = buildFocus({
    metrics, snapshots,
    seeds: [{ id: 'sp', group: 'Космос', en: 'space documentary', ru: 'космос' }],
    focus: { id: 'space', label: 'Космос', groups: ['Космос'], lang: 'en',
             breakingMinPerDay: 100, listSize: 10, freshDays: 14 },
  });
  check('фокус собирает ролики своей группы', f.videoCount === 2);
  check('суточный прирост считается по последним двум срезам',
    Math.round(f.rising[0].perDay) === 900);
  check('ускорение считается против предыдущего отрезка',
    f.rising[0].accel === 9);
  check('в «резко пошло» попадает ускорившийся ролик',
    f.breaking.length === 1 && f.breaking[0].id === 'v1');
  check('ролик с малым приростом в «резко пошло» не идёт',
    !f.breaking.some((r) => r.id === 'v2'));
  check('в «только вышло» только свежие', f.fresh.every((r) => r.age <= 14));
  check('старый ролик в свежие не попал', !f.fresh.some((r) => r.id === 'v2'));
  check('канал сведён по роликам темы',
    f.channels.length === 1 && f.channels[0].videos === 2);
  check('без настроенных групп фокуса нет', buildFocus({ metrics, snapshots, seeds: [], focus: {} }) === null);
}

// --- бриф не ломает таблицы чужими заголовками ---
// «Space Odyssey | Discovery Channel» добавляет столбцы в markdown-таблицу.
{
  const b = renderBrief({
    computedAt: now, snapshotDays: 5, dbSize: { channels: 1, videos: 1 },
    seedsDone: 1, seedsTotal: 1, thresholds: readJson(join(ROOT, 'config/thresholds.json')),
    headline: '', markets: {}, examples: {}, archetypes: [], pending: [], verdict: [],
    focus: { label: 'Космос', why: 'зачем', videoCount: 1, measured: 1, channelCount: 1,
             topics: [], hot: [], channels: [], fresh: [], rising: [],
             breaking: [{ id: 'v1', title: 'A | B | C', titleRu: null, channel: 'D | E',
                          young: false, age: 3, views: 10, perDay: 5, accel: 2 }] },
  });
  const line = b.split('\n').find((l) => l.includes('A \\| B'));
  check('вертикальная черта в заголовке экранирована', !!line);
  check('в строке таблицы ровно столько столбцов, сколько в шапке',
    !!line && (line.match(/(?<!\\)\|/g) || []).length === 7);
}

// --- верх распределения, а не только середина ---
// Медиана на степенном распределении описывает поток однотипных роликов, а не
// то, чего можно добиться: в «antarctica» верхний свежий ролик собрал 566 558,
// нижний 7, медиана 2 462. Считаем и верхнюю четверть, и потолок, и — главное —
// повторяемость по РАЗНЫМ каналам.
{
  check('квантиль на краях', quantile([1, 2, 3, 4, 5], 0) === 1 && quantile([1, 2, 3, 4, 5], 1) === 5);
  check('верхняя четверть считается с интерполяцией', quantile([1, 2, 3, 4, 5], 0.75) === 4);
  check('медиана и квантиль сходятся', quantile([1, 2, 3, 4, 5], 0.5) === 3);
  check('пустой массив не ломает', quantile([], 0.5) === null);

  const day = (n) => new Date(Date.parse(now) - n * 86400000).toISOString();
  // 26 свежих роликов: 17 слабых у одного конвейера и 9 сильных у девяти разных
  // новичков. Медиана обязана остаться низкой, верхняя четверть — подняться,
  // а повторяемость считаться по каналам: 8 из 9, а не 8 из 24.
  const channels = { farm: { id: 'farm', seeds: ['open'], markets: ['de'],
                             firstUploadAt: day(100), firstUploadComplete: true, publishedAt: day(100) } };
  const videos = {}, current = {};
  for (let i = 0; i < 17; i++) {
    videos['f' + i] = { id: 'f' + i, channelId: 'farm', title: 'offen f' + i,
                        publishedAt: day(20 + i), durationSec: 1500, lang: 'de' };
    current['f' + i] = [300, 1, 1];
  }
  for (let i = 0; i < 9; i++) {
    const cid = 'good' + i;
    channels[cid] = { id: cid, seeds: ['open'], markets: ['de'], firstUploadAt: day(120),
                      firstUploadComplete: true, publishedAt: day(120) };
    videos['g' + i] = { id: 'g' + i, channelId: cid, title: 'offen g' + i,
                        publishedAt: day(30), durationSec: 1500, lang: 'de' };
    current['g' + i] = [90000, 100, 10];
  }
  const mm = computeMetrics({ db: { channels, videos, current }, seeds, thresholds,
                              snapshots: [], now, primaryLang: 'de' });
  const st = mm.niches.open.byMarket.de;
  check('медиана прижата конвейером', st.freshViews === 300);
  check('верхняя четверть видит сильные ролики', st.freshTop === 90000);
  check('потолок ниши — лучший ролик', st.freshBest === 90000);
  check('каналов в выборке посчитано десять', st.freshChannels === 10);
  check('планку взяли девять РАЗНЫХ каналов, а не девять роликов из 26',
    st.freshWinners === 9);
  check('доля по роликам заметно ниже доли по каналам',
    st.freshOverWorking < st.freshWinners / st.freshChannels);
}

// --- старый канал под видом нового ---
// «Моложе года» меряется от первой загрузки. Аккаунт, заведённый двенадцать лет
// назад и оживший полгода назад, проходит как новичок — хотя у него мог
// остаться прежний зритель. Такие не должны идти в доказательство
// «сюда пускают новичка».
{
  const day = (n) => new Date(Date.parse(now) - n * 86400000).toISOString();
  const chan = (id, first, reg, complete = true) => ({
    id, seeds: ['open'], markets: ['de'],
    firstUploadAt: day(first), firstUploadComplete: complete, publishedAt: day(reg),
  });
  const channels = {
    fresh: chan('fresh', 100, 110),      // завели и сразу начали
    warm: chan('warm', 100, 4000),       // аккаунт простоял одиннадцать лет
    unknown: chan('unknown', 100, 4000, false), // архив не долистан
  };
  const videos = {}, current = {};
  for (const id of ['fresh', 'warm', 'unknown']) {
    for (let i = 0; i < 12; i++) {
      videos[id + i] = { id: id + i, channelId: id, title: 'offen ' + id + i,
                         publishedAt: day(20 + i), durationSec: 1500, lang: 'de' };
      current[id + i] = [90000, 100, 10];
    }
  }
  const mm = computeMetrics({ db: { channels, videos, current }, seeds, thresholds,
                              snapshots: [], now, primaryLang: 'de' });
  check('канал, заведённый перед стартом, — чистый старт',
    mm.channels.fresh.cleanStart === true && mm.channels.fresh.dormantDays < 30);
  check('оживший старый аккаунт помечен перезапуском',
    mm.channels.warm.cleanStart === false && Math.round(mm.channels.warm.dormantDays) === 3900);
  check('оба канала с долистанным архивом считаются молодыми',
    mm.channels.fresh.ageDays <= thresholds.youngChannelDays
    && mm.channels.warm.ageDays <= thresholds.youngChannelDays);
  // Архив не долистан — возраст берётся от регистрации, и канал уходит
  // в старые. Это безопасная сторона ошибки: лучше не засчитать новичка,
  // чем выдать старожила за новичка.
  check('без долистанного архива канал молодым не считается',
    mm.channels.unknown.ageDays > thresholds.youngChannelDays);
  check('без долистанного архива о простое не судим',
    mm.channels.unknown.cleanStart === null && mm.channels.unknown.dormantDays === null);
  const st = mm.niches.open.byMarket.de;
  check('планку взяли оба молодых канала', st.freshWinners === 2);
  check('в доказательство идут только чистые старты', st.freshWinnersClean === 1);
  check('молодые с доходом тоже разделены',
    st.youngOutlierChannels === 2 && st.youngCleanChannels === 1);
}

// --- спрос темы считается по ВСЕМ каналам, а не только по молодым ---
// Одно усреднённое число врало по форме: разброс внутри ниши доходит до
// двадцати пяти раз, и ниша с настоящим трафиком выглядела мёртвой.
{
  const day = (n) => new Date(Date.parse(now) - n * 86400000).toISOString();
  const channels = {
    big: { id: 'big', seeds: ['open'], markets: ['de'], firstUploadAt: day(3000),
           firstUploadComplete: true, publishedAt: day(3000) },
    small: { id: 'small', seeds: ['open'], markets: ['de'], firstUploadAt: day(100),
             firstUploadComplete: true, publishedAt: day(105) },
  };
  const videos = {}, current = {};
  // Старый канал: 10 роликов по 200 000. Новичок: 9 по 100 и один на 150 000.
  for (let i = 0; i < 10; i++) {
    videos['B' + i] = { id: 'B' + i, channelId: 'big', title: 'offen B' + i,
                        publishedAt: day(20 + i), durationSec: 1500, lang: 'de' };
    current['B' + i] = [200000, 100, 10];
    videos['S' + i] = { id: 'S' + i, channelId: 'small', title: 'offen S' + i,
                        publishedAt: day(20 + i), durationSec: 1500, lang: 'de' };
    current['S' + i] = [i === 0 ? 150000 : 100, 10, 1];
  }
  const mm = computeMetrics({ db: { channels, videos, current }, seeds, thresholds,
                              snapshots: [], now, primaryLang: 'de' });
  const st = mm.niches.open.byMarket.de;
  check('спрос считается по всем каналам', st.demandSample === 20);
  check('штуки, а не проценты', st.demandOverWorking === 11 && st.demandOverBreakout === 11);
  check('потолок темы — по всем каналам', st.demandBest === 200000);
  check('ступени покрывают всю выборку',
    st.buckets.reduce((n, b) => n + b.all, 0) === 20);
  check('в ступенях отдельно видны новички',
    st.buckets.find((b) => b.lo === 100000).newcomer === 1
    && st.buckets.find((b) => b.lo === 0).newcomer === 9);
  check('старый канал в счёт новичков не идёт',
    st.buckets.reduce((n, b) => n + b.newcomer, 0) === 10);
  const b = st.freshBestNewcomer;
  check('живой пример — лучший ролик новичка, а не старого канала',
    b && b.views === 150000 && b.channelId === 'small');
  check('в примере есть возраст канала и подписчики',
    b.channelAge != null && 'subs' in b);
}

// --- диапазон и возрастные когорты ---
// «Моложе года» прячет пятикратную разницу между «создан вчера» и «полгода»,
// а одна точка вместо диапазона врёт на степенном распределении.
{
  const day = (n) => new Date(Date.parse(now) - n * 86400000).toISOString();
  const mk = (id, age) => ({ id, seeds: ['open'], markets: ['de'], firstUploadAt: day(age),
                             firstUploadComplete: true, publishedAt: day(age + 5) });
  const channels = { a: mk('a', 40), b: mk('b', 200), c: mk('c', 2000) };
  const videos = {}, current = {};
  for (const [cid, views] of [['a', 500], ['b', 5000], ['c', 50000]]) {
    for (let i = 0; i < 13; i++) {
      videos[cid + i] = { id: cid + i, channelId: cid, title: 'offen ' + cid + i,
                          publishedAt: day(20 + i), durationSec: 1500, lang: 'de' };
      current[cid + i] = [views * (i < 3 ? 60 : 1), 10, 1];
    }
  }
  const mm = computeMetrics({ db: { channels, videos, current }, seeds, thresholds,
                              snapshots: [], now, primaryLang: 'de' });
  const st = mm.niches.open.byMarket.de;
  const co = Object.fromEntries(st.cohorts.map((c) => [c.label, c]));
  check('когорты разложены по возрасту канала',
    co['канал 0–3 мес'].n === 13 && co['канал 6–12 мес'].n === 13 && co['старше года'].n === 13);
  check('типичный ролик растёт с возрастом канала',
    co['канал 0–3 мес'].median < co['канал 6–12 мес'].median
    && co['канал 6–12 мес'].median < co['старше года'].median);
  check('пустая когорта молчит, а не выдумывает',
    co['канал 3–6 мес'].n === 0 && co['канал 3–6 мес'].median === null);
  check('верхние 10% видят выстреливший ролик', co['канал 0–3 мес'].top > co['канал 0–3 мес'].median);
  // Диапазон строится только по молодым с чистым стартом: канал c старше года.
  check('диапазон — это два числа, а не одно',
    st.rangeLo != null && st.rangeHi != null && st.rangeHi > st.rangeLo);
  check('в диапазон идут только молодые каналы', st.rangeN === 26);
  check('нижняя граница ниже верхней', st.rangeLo < st.rangeHi);
  // Верхняя граница — три четверти, а не девять десятых: на два десятка
  // роликов девятая десятая это второе значение сверху, то есть шум.
  const sorted24 = mm.videos.filter((v) => v.seeds.includes('open')
      && mm.channels[v.channelId]?.cleanStart === true
      && mm.channels[v.channelId].ageDays <= thresholds.youngChannelDays
      && v.ageDays >= 7 && v.ageDays <= 60)
    .map((v) => v.views).sort((a, b) => a - b);
  check('верхняя граница — это три четверти выборки',
    st.rangeHi === Math.round(quantile(sorted24, 0.75)));
  check('ниша с тонкой выборкой диапазона не получает',
    computeMetrics({ db: { channels: { one: channels.a },
      videos: Object.fromEntries(Object.entries(videos).filter(([k]) => k.startsWith('a'))),
      current: Object.fromEntries(Object.entries(current).filter(([k]) => k.startsWith('a'))) },
      seeds, thresholds, snapshots: [], now, primaryLang: 'de' })
      .niches.open.byMarket.de.rangeHi === null);
}

// --- исчезнувший канал не должен ронять прогон ---
// Канал могли удалить или закрыть между разведкой и опросом: его плейлист
// загрузок отдаёт 404. Прогоны 25 и 28 августа умерли ровно на этом, потратив
// по четыре тысячи юнитов.
{
  check('404 распознаётся как пропавший ресурс',
    isMissing(new Error('playlistItems 404: not found')));
  check('прочие ошибки пропавшими не считаются',
    !isMissing(new Error('playlistItems 500: server error')) && !isMissing(new Error('сеть')));

  const db = {
    channels: {
      dead: { id: 'dead', uploadsPlaylistId: 'UUdead', videoCount: 10 },
      live: { id: 'live', uploadsPlaylistId: 'UUlive', videoCount: 10 },
    },
    videos: {}, current: {}, state: {},
  };
  const q = new Q2(500);
  const api = {
    quota: q,
    channels: async () => { q.spend('channels'); return { items: [] }; },
    playlistItems: async (pid) => {
      q.spend('playlistItems');
      if (pid === 'UUdead') throw new Error('playlistItems 404: The playlist cannot be found.');
      return { items: [{ contentDetails: { videoId: 'v1', videoPublishedAt: now } }] };
    },
  };
  let threw = null;
  const pending = await survey({ api, db, thresholds: { maxChannelsSurveyedPerRun: 10,
    maxUploadPagesNewChannel: 10, medianSamplePages: 2 } })
    .catch((e) => { threw = e; return null; });
  check('прогон переживает исчезнувший канал', threw === null);
  check('живой канал всё равно опрошен', pending && pending.has('v1'));
  check('исчезнувший помечен датой', typeof db.channels.dead.gone === 'string');
  check('к исчезнувшему больше не ходим', db.channels.dead.uploadsPlaylistId === null);
  check('данные живого канала не пострадали', db.channels.live.firstUploadComplete === true);
}

// --- язык канала по заголовкам, а не по объявленному полю ---
// defaultAudioLanguage заполняет владелец канала и ошибается: у Filmenic там
// стоит «en», а ролики называются «Ek Galat Experiment Ne Bana Diya Khaufnaak
// Dinosaur». Такой канал попадал в английские ниши и портил их цифры.
{
  const t = (...a) => a.map((x) => ({ title: x }));
  check('чужое письмо распознано', titleLanguage(t(
    'अंतरिक्ष की कहानी', 'ब्रह्मांड का रहस्य', 'पृथ्वी और चंद्रमा')) === 'hi');
  check('романизированный хинди распознан', titleLanguage(t(
    'Ek Galat Experiment Ne Bana Diya Khaufnaak Dinosaur',
    'Ye Movie Kya Hai Aur Kaise Bani',
    'Iska Raaz Kya Hai Jo Kisi Ne Nahi Dekha')) === 'hi');
  check('английский вердикта не получает', titleLanguage(t(
    'The Terrifying Scale of the Oort Cloud',
    'What Will Fail First on a 100-Year Starship',
    'How the Solar System Formed')) === null);
  check('немецкий вердикта не получает', titleLanguage(t(
    'Die größten Rätsel des Weltalls', 'Wie das Universum entstand',
    'Was war vor dem Urknall')) === null);
  // Два немецких канала про засыпание разделяют заголовок корейской буквой «ㅣ».
  // Одиночный знак — украшение, а не язык.
  check('одиночный знак чужого письма не считается языком', titleLanguage(t(
    'Gemütlich einschlafenㅣDas Tal der Drachenhirten',
    'In wenigen Minuten einschlafenㅣDas verborgene Gewächshaus',
    'Gemütliche EinschlafgeschichteㅣDie Pilzzüchterin')) === null);
  check('одного маркера хинди мало', titleLanguage(t(
    'The Sea Ka Mystery', 'Deep Ocean Explained', 'What Lives Below')) === null);
  check('на двух заголовках вердикт не выносим',
    titleLanguage(t('अंतरिक्ष की कहानी', 'ब्रह्मांड का रहस्य')) === null);

  // Канал с чужим языком должен выпасть из обоих рынков целиком.
  const day = (n) => new Date(Date.parse(now) - n * 86400000).toISOString();
  const channels = { hi: { id: 'hi', seeds: ['open'], markets: ['de'], firstUploadAt: day(100),
                           firstUploadComplete: true, publishedAt: day(105) } };
  const videos = {}, current = {};
  for (let i = 0; i < 12; i++) {
    videos['h' + i] = { id: 'h' + i, channelId: 'hi', durationSec: 1500, lang: 'de',
                        publishedAt: day(20 + i),
                        title: 'offen Kya Hai Aur Kaise Bana ' + i };
    current['h' + i] = [90000, 100, 10];
  }
  const mm = computeMetrics({ db: { channels, videos, current }, seeds, thresholds,
                              snapshots: [], now, primaryLang: 'de' });
  check('язык из заголовков перебивает объявленный', mm.channels.hi.lang === 'hi');
  check('чужой канал не попадает в немецкую нишу', mm.niches.open.byMarket.de.channels === 0);
  check('и в английскую тоже', mm.niches.open.byMarket.en.channels === 0);
}

// --- недостижимые темы и очередь автопоиска ---
// Тема с запросом только на контрольном рынке не будет найдена никогда:
// контроль ищет лишь опорные темы. Сорок таких считались «ещё не искали»,
// держали очередь выше лимита и держали автопоиск на паузе больше недели.
{
  check('тема с запросом основного рынка достижима',
    reachable({ id: 'a', en: 'whales documentary' }, 'en'));
  check('опорная тема достижима даже без основного запроса',
    reachable({ id: 'b', de: 'wale Doku', control: true }, 'en'));
  check('тема только с контрольным запросом недостижима',
    !reachable({ id: 'c', de: 'wale Doku' }, 'en'));
}

// --- автопоиск не заводит обрывки шаблонов ---
// Разблокировав очередь, автопоиск сразу принёс «say about», «one can»,
// «unfolded», «moments filmed seconds» — снова обвязку заголовков.
{
  const cand = (p) => ({ phrase: p, channels: 5, lift: 5 });
  const out = promote({
    candidates: ['say about', 'one can', 'unfolded', 'moments filmed seconds',
                 'before disasters', 'mariana trench', 'great white shark'].map(cand),
    seeds: [], limit: 20, lang: 'en',
  });
  const queries = out.map((x) => x.en);
  check('обвязка заголовка темой не становится',
    !queries.some((q) => /say about|one can|unfolded|moments filmed/.test(q)));
  check('настоящие связки проходят целиком',
    queries.includes('mariana trench documentary')
    && queries.includes('great white shark documentary'));
  check('лишние слова из запроса вычищены',
    queries.includes('disasters documentary') && !queries.some((q) => q.startsWith('before ')));
  check('идентификатор строится по предмету',
    out.some((x) => x.id === 'disasters') && !out.some((x) => x.id === 'before-disasters'));
}

// --- конфиги должны читаться ---
// Неразрешённый конфликт слияния однажды уехал в config/seeds.json прямо
// в репозиторий: файл перестал быть JSON, и ночной прогон упал бы на первой
// строке. Проверка счётной части идёт в workflow перед прогоном — значит
// сломанный конфиг остановится здесь, а не в бою.
{
  const { readdirSync } = await import('node:fs');
  const cfgDir = join(ROOT, 'config');
  const files = readdirSync(cfgDir).filter((f) => f.endsWith('.json'));
  check('в config есть файлы настроек', files.length >= 4);
  for (const f of files) {
    let ok = false, why = '';
    try { readJson(join(cfgDir, f)); ok = true; }
    catch (e) { why = e.message.slice(0, 60); }
    check(`config/${f} читается как JSON${ok ? '' : ' — ' + why}`, ok);
  }
  const cfg = readJson(join(cfgDir, 'seeds.json'));
  check('в seeds.json есть список тем', Array.isArray(cfg.seeds) && cfg.seeds.length > 0);
  const ids = cfg.seeds.map((x) => x.id);
  check('идентификаторы тем не повторяются', new Set(ids).size === ids.length);
  check('у каждой темы есть идентификатор и хотя бы один запрос',
    cfg.seeds.every((x) => x.id && (x.en || x.de)));
}

// --- чужое кино, выложенное целиком ---
// «movie english documentary» и «movie hindi documentary» вышли на первое
// место рейтинга: 1 398 роликов из 1 562 там были полнометражными фильмами —
// ужастики, пиратский Disney, AI-сгенерированное кино. Повторить это нельзя.
{
  const t = (...a) => a.map((x) => ({ title: x }));
  check('выложенный фильм опознан',
    isFilmUpload('BLOODY MARY - NEW 2021 HORROR MOVIE - FULL HORROR MOVIE')
    && isFilmUpload('Robotropolis (2011 | Abenteuerfilm | Ganzer Film | HD)'));
  check('обычный ролик фильмом не считается',
    !isFilmUpload('The Terrifying Scale of the Oort Cloud')
    && !isFilmUpload('How the Solar System Formed | The Universe'));
  // Потолка по длительности нет намеренно: сонный формат идёт часами.
  check('длинный сонный ролик не задет',
    !isFilmUpload('10 Hours — Space Facts to Fall Asleep To — No Adverts'));

  const idx = seedIndex([{ id: 'mv', en: 'movie documentary' }], ['en'], {});
  check('фильм целиком не попадает ни в одну тему',
    videoNiches('ADRIFT: Beyond Horizon | 2025 Full Movie | English', idx, 'en').length === 0);

  // Язык в заголовке — тоже язык канала, даже когда заголовок английский.
  check('дубляж распознан по прямой пометке', titleLanguage(t(
    'GENZ CHIEF MINISTER Full Movie Hindi Dubbed',
    'Blockbuster South Action Thriller Movie In Hindi Dubbed',
    'Prabhas New Blockbuster South Action HD Movie In Hindi')) === 'hi');
  check('страна в заголовке языком не считается', titleLanguage(t(
    'The Untold Story Of India Space Programme',
    'How India Built Its Rockets', 'India Moon Mission Explained')) === null);

  check('тема не может называться по языку',
    !topicShape(queryKeywords('movie english documentary', 'en')).ok
    && !topicShape(queryKeywords('movie hindi documentary', 'en')).ok);
  check('разбор фильмов темой остаётся',
    topicShape(queryKeywords('film analysis documentary', 'en')).ok);
}

// --- «залетело» считается в разах к норме своего канала ---
// Двести тысяч просмотров у канала, где обычное видео берёт два миллиона, —
// это провал. Абсолютные просмотры на вкладке фокуса обманывали.
{
  const day = (n) => new Date(Date.parse(now) - n * 86400000).toISOString();
  const mk = (id, t, views, age, cid) => ({ id, channelId: cid, title: t, views, ageDays: age,
                                            durationSec: 1800, seeds: ['sp'], publishedAt: day(age) });
  const metrics = {
    thresholds: { youngChannelDays: 365 },
    channels: {
      big: { id: 'big', title: 'Большой', lang: 'en', ageDays: 900, medianViews: 2000000 },
      mid: { id: 'mid', title: 'Средний', lang: 'en', ageDays: 200, medianViews: 5000 },
      dead: { id: 'dead', title: 'Мёртвый', lang: 'en', ageDays: 200, medianViews: 40 },
    },
    videos: [
      mk('flop', 'Провал у большого канала', 200000, 20, 'big'),
      mk('hit', 'Настоящий выстрел', 250000, 20, 'mid'),
      mk('fake', 'Выстрел на мёртвом канале', 60000, 20, 'dead'),
      mk('tiny', 'Мелочь', 900, 20, 'mid'),
    ],
  };
  const snaps = [
    { date: day(2), videos: { flop: [190000], hit: [200000], fake: [50000], tiny: [700] } },
    { date: day(1), videos: { flop: [195000], hit: [220000], fake: [55000], tiny: [800] } },
    { date: day(0), videos: { flop: [200000], hit: [250000], fake: [60000], tiny: [900] } },
  ];
  const f = buildFocus({
    metrics, snapshots: snaps, seeds: [{ id: 'sp', group: 'Космос', en: 'space documentary' }],
    focus: { id: 'space', label: 'Космос', groups: ['Космос'], lang: 'en', listSize: 10,
             hotMinViews: 20000, hotMinVsChannel: 2, hotMinChannelMedian: 2000,
             risingMinViews: 10000, breakingMinPerDay: 1000 },
  });
  const ids = f.hits.map((r) => r.id);
  check('превышение нормы канала посчитано',
    f.rising.concat(f.hits).every((r) => r.vsChannel == null || r.vsChannel > 0));
  check('настоящий выстрел в списке', ids.includes('hit'));
  check('провал у большого канала в список не идёт', !ids.includes('flop'));
  check('выстрел на мёртвом канале не считается выстрелом', !ids.includes('fake'));
  check('мелочь отсечена порогом просмотров', !ids.includes('tiny'));
  check('в списке по приросту нет тех, кто ниже своей нормы',
    !f.rising.some((r) => r.vsChannel != null && r.vsChannel < 1));
  check('норма канала отдана наружу',
    f.hits.every((r) => typeof r.channelMedian === 'number'));
}

// --- живой доход: деньги по НАБРАННЫМ просмотрам ---
{
  const day = (n) => new Date(Date.parse(now) - n * 86400000).toISOString();
  const TL = { liveWindowDays: 14, liveHoldRatio: 0.7, rpmUsd: 5, targetMonthlyUsd: 2000 };
  const db = {
    videos: {
      grow: { channelId: 'up' },   // растёт ровно
      fade: { channelId: 'down' }, // собрал своё раньше и затих
      old:  { channelId: 'ghost' },// не двигается вовсе
    },
    channels: {},
  };
  // Окно 14 дней, половина 7. По «up» прирост одинаковый в обеих половинах,
  // по «down» вся прибавка пришлась на первую неделю.
  const snaps = [
    { date: day(14), videos: { grow: [0],       fade: [0],       old: [500000] } },
    { date: day(7),  videos: { grow: [1400000], fade: [2600000], old: [500000] } },
    { date: day(0),  videos: { grow: [2800000], fade: [2800000], old: [500000] } },
  ];
  const live = liveIncome(snaps, db, TL);
  check('окно живого прироста — две недели', live.windowDays === 14 && live.halfDays === 7);
  check('прирост посчитан по разнице срезов', live.byChannel.up.gain === 2800000);
  check('неподвижный ролик даёт нулевой прирост', live.byChannel.ghost.gain === 0);

  const up = liveProfile(live, 'up', TL);
  const down = liveProfile(live, 'down', TL);
  const ghost = liveProfile(live, 'ghost', TL);
  // 2 800 000 за 14 дней = 200 000/день = 6,08 млн в месяц = $30 400 при RPM $5.
  check('живой доход считается из набранного за окно', Math.round(up.liveUsd) === 30400);
  check('ровный рост держит темп', Math.abs(up.liveTrend - 1) < 0.01);
  check('затухающий канал виден по темпу', down.liveTrend < 0.2);
  check('но по накопленному он неотличим от растущего',
    Math.round(down.liveUsd) === Math.round(up.liveUsd));
  check('затухший канал зарабатывающим не считается', ghost.liveEarning === false);
  check('канал без замеров не получает дохода',
    liveProfile(live, 'nobody', TL).liveUsd === null);
  check('коротких рядов срезов не хватает',
    liveIncome(snaps.slice(0, 2), db, TL).windowDays === 0);
}

// --- шаблонный конвейер ---
{
  const TT = { templateMinVideos: 8, templateScoreFlag: 4 };
  const day = (n) => new Date(Date.parse(now) - n * 86400000).toISOString();
  // Станок: одна рамка, один хронометраж, номера выпусков, поток.
  const farm = [];
  for (let i = 1; i <= 20; i++) {
    farm.push({ title: `Chilling True Crime Stories for Sleep With Rain Sound Black Screen Vol ${700 + i}`,
                durationSec: 14500 + i * 10, publishedAt: day(20 - i) });
  }
  // Настоящий канал: разные темы, разная длина, публикации редкие.
  const real = [
    'The Mongols - Terror of the Steppe', 'Egypt - Fall of the Pharaohs',
    'Carthage - Empire of the Phoenicians', 'Bagan - City of Temples',
    'The Nabataeans - The Last Days Of Petra', 'The Sumerians',
    'Byzantium - Last of the Romans', 'The Maya - Ruins Among the Trees',
    'Easter Island - Where Giants Walked', 'The Aztecs - A Clash of Worlds',
  ].map((title, i) => ({ title, durationSec: 4000 + i * 2200, publishedAt: day(300 - i * 28) }));

  const f = conveyorProfile(farm, TT);
  const r = conveyorProfile(real, TT);
  check('рамка заголовка у станка почти вся', f.templateFrame >= 0.5);
  check('у настоящего канала рамки нет', r.templateFrame < 0.35);
  check('одинаковый хронометраж замечен', f.durationUniform === 1);
  check('разная длина роликов не считается станком', r.durationUniform < 0.7);
  check('порядковые номера посчитаны', f.serialShare === 1);
  check('у настоящего канала номеров нет', r.serialShare < 0.25);
  check('станок помечен', f.templated === true);
  check('настоящий канал не помечен', r.templated === false);

  // Перезалив — отдельный след, и он не должен подменять собой шаблон:
  // один ролик, выложенный дважды, ещё не конвейер.
  const twice = real.concat(real.map((v) => ({ ...v })));
  check('перезаливы видно', conveyorProfile(twice, TT).reuploadShare === 0.5);
  check('но перезалив сам по себе станком не делает',
    conveyorProfile(twice, TT).templateFrame < 0.35);
  check('по короткому каталогу шаблон не считается',
    conveyorProfile(real.slice(0, 5), TT).templateScore === null);
  // Сериальный канал получает балл за номера и не должен проходить порог
  // только из-за них: приговор выносится по сумме следов.
  const serialOnly = real.map((v, i) => ({ ...v, title: `${v.title} — Episode ${i + 1}` }));
  const so = conveyorProfile(serialOnly, TT);
  check('одной нумерации для приговора мало', so.serialShare === 1 && so.templated === false);
}

// --- упаковка данных: то, что уложили, должно вернуться тем же ---
{
  const day = (n) => new Date(Date.parse(now) - n * 86400000).toISOString();
  const src = {
    a: { id: 'a', channelId: 'UC1', title: 'Тест раз', publishedAt: day(10),
         durationSec: 600, lang: 'en', firstSeen: day(9) },
    b: { id: 'b', channelId: 'UC1', title: 'Test two', publishedAt: day(20),
         durationSec: 1200, lang: 'de', firstSeen: day(19) },
    c: { id: 'c', channelId: 'UC2', title: 'Старьё', publishedAt: day(900),
         durationSec: 300, lang: 'en', firstSeen: day(899) },
  };
  const back = unpackVideos(packVideos(src, Date.parse(now)));
  check('ролики пережили упаковку', Object.keys(back).length === 3);
  // Обрезка по возрасту выбивала каналы из ниш: у канала, попавшего в нишу
  // тремя роликами, третий мог оказаться старым, и канал выпадал целиком
  // вместе со своими свежими роликами.
  check('старый ролик не выброшен', back.c !== undefined && back.c.title === 'Старьё');
  check('канал восстановлен из справочника', back.a.channelId === 'UC1' && back.b.channelId === 'UC1');
  check('язык восстановлен', back.a.lang === 'en' && back.b.lang === 'de');
  check('дата не поехала', back.a.publishedAt.slice(0, 16) === src.a.publishedAt.slice(0, 16));
  check('длительность на месте', back.b.durationSec === 1200);
  check('заголовок с кириллицей цел', back.a.title === 'Тест раз');
  // firstSeen не читает никто — он и не должен переживать упаковку.
  check('мёртвое поле не хранится', back.a.firstSeen === undefined);

  const snaps = [
    { date: '2026-09-01', videos: { a: [100, 5, 1], b: [200, 9, 2] } },
    { date: '2026-09-02', videos: { a: [150, 6, 1] } },
    { date: '2026-09-03', videos: { a: [170, 7, 1], c: [50, 0, 0] } },
  ];
  const rows = unpackSeries(packSeries(snaps));
  check('дней в ряду столько же', rows.length === 3);
  check('просмотры целы', rows[0].videos.a[0] === 100 && rows[2].videos.a[0] === 170);
  check('пропуск остался пропуском', rows[1].videos.b === undefined);
  check('поздний ролик подхвачен', rows[2].videos.c[0] === 50);
  check('даты на месте', rows.map((r) => r.date).join() === '2026-09-01,2026-09-02,2026-09-03');
  // Ноль — настоящее значение, а не пропуск: перепутать их значит превратить
  // мёртвый ролик в отсутствующий и потерять его из расчёта прироста.
  const zero = unpackSeries(packSeries([{ date: '2026-09-04', videos: { a: [0] } }]));
  check('ноль просмотров это значение, а не пропуск', zero[0].videos.a[0] === 0);

  // Каналы: мёртвые поля не должны пережить упаковку, живые — должны.
  const chans = {
    UCabc123: { id: 'UCabc123', title: 'Живой', seeds: ['x'], markets: ['en'],
                subscribers: 900, videoCount: 12, surveyed: '2026-09-01',
                uploadsPlaylistId: 'UUabc123',
                firstSeen: '2026-08-01', country: 'US', viaTrending: true },
    UCdead99: { id: 'UCdead99', title: 'Без архива', uploadsPlaylistId: null, gone: '2026-09-02' },
  };
  const ch = unpackChannels(packChannels(chans));
  check('живые поля канала целы',
    ch.UCabc123.title === 'Живой' && ch.UCabc123.subscribers === 900
    && ch.UCabc123.surveyed === '2026-09-01' && ch.UCabc123.videoCount === 12);
  check('мёртвые поля канала не хранятся',
    JSON.stringify(packChannels(chans)).includes('firstSeen') === false
    && JSON.stringify(packChannels(chans)).includes('viaTrending') === false);
  check('плейлист выведен из id', ch.UCabc123.uploadsPlaylistId === 'UUabc123');
  // «Плейлиста нет» вывести неоткуда — этим сбор помечает недоступный архив,
  // и спутать его с выводимым значением значит снова полезть в мёртвый канал.
  check('отсутствие плейлиста сохранено', ch.UCdead99.uploadsPlaylistId === null);
  check('пометка о мёртвом канале цела', ch.UCdead99.gone === '2026-09-02');
  check('id восстановлен из ключа', ch.UCabc123.id === 'UCabc123');
}

// --- хранение вне GitHub ---
{
  // Без переменных окружения всё должно идти по локальным файлам. Это не
  // мелочь: если бы remoteConfigured() врал, самопроверка и локальный запуск
  // полезли бы в сеть за базой, которой там может не быть.
  check('без настроек Supabase хранилище локальное', remoteConfigured() === false);
  const noop = await pullData();
  check('скачивание без настроек ничего не делает', noop.skipped === true);
  const noop2 = await pushData();
  check('заливка без настроек ничего не делает', noop2.skipped === true);

  // Отпечаток должен ловить изменение и не срабатывать на его отсутствии:
  // на нём держится решение, что заливать, а что оставить лежать.
  //
  // Проверяем СВОЙСТВА отпечатка, а не то, что лежит в data/. Прежняя
  // проверка требовала там файлов .gz — и упала на раннере, где база
  // поднялась из истории в старом несжатом формате. Проверка, знающая
  // лишнее про окружение, однажды падает не по делу и останавливает прогон.
  const a = snapshotLocal();
  const b = snapshotLocal();
  check('отпечаток базы воспроизводится', [...a].every(([k, v]) => b.get(k) === v));
  check('отпечаток возвращает пары имя→метка',
    [...a.values()].every((v) => typeof v === 'string' && /^\d+:[0-9a-z]+$/.test(v)));

  // «Файла нет» против «сервис сломался». На этом прогон и упал: Supabase
  // отвечает на отсутствующий объект кодом 400, а не 404, и пустое хранилище
  // выглядело как поломка. Путать эти два случая нельзя в обе стороны —
  // принять поломку за пустоту значит затереть хорошую базу пустой.
  check('404 — файла нет', looksMissing(404, '') === true);
  check('400 с «Object not found» — файла нет',
    looksMissing(400, '{"error":"not_found","message":"Object not found"}') === true);
  check('400 с «NoSuchKey» — файла нет', looksMissing(400, '{"message":"NoSuchKey"}') === true);
  check('400 по другой причине — это ошибка',
    looksMissing(400, '{"message":"Invalid request body"}') === false);
  check('401 — не «нет файла», а неверный ключ', looksMissing(401, '') === false);
  check('403 — не «нет файла», а нет прав', looksMissing(403, '') === false);
  check('500 — не «нет файла», а сбой сервиса', looksMissing(500, '') === false);
}

// --- вес готовой страницы ---
{
  // Страницу переписывает каждый прогон. Пока она весила 1,7 МБ открытым
  // JSON, это давало 0,6 ГБ в год в историю репозитория — ту же болезнь, за
  // которую аккаунт блокировали, только медленнее. Данные теперь едут внутри
  // страницы сжатыми, и эта проверка сторожит, чтобы так и осталось.
  const { readFileSync, existsSync } = await import('node:fs');
  const page = join(ROOT, 'index.html');
  if (existsSync(page)) {
    const html = readFileSync(page, 'utf8');
    const size = Buffer.byteLength(html);
    check(`страница весит ${(size / 1048576).toFixed(2)} МБ, порог 1`, size < 1048576);
    check('данные в странице сжаты, а не открытым текстом',
      html.includes('type="application/gzip;base64"'));
    // Открытый JSON внутри означал бы, что сжатие отвалилось и вес вернётся.
    check('открытого JSON-полотна в странице нет',
      !html.includes('<script type="application/json" id="payload">'));
  }
}

// --- тема и формат ---
{
  // Разделение появилось из наблюдения: все ниши назывались «X documentary»,
  // и казалось, что на YouTube ничего другого нет. Тема — это предмет,
  // формат — способ её найти.
  check('запрос собирается из темы и формата',
    buildQuery('ancient egypt', 'documentary') === 'ancient egypt documentary');
  check('пустой формат оставляет голый предмет',
    buildQuery('village life', '') === 'village life');
  // «the truth about pyramids», а не «pyramids the truth about».
  check('предлог встаёт впереди',
    buildQuery('pyramids', 'the truth about') === 'the truth about pyramids');
  check('без темы запроса нет', buildQuery('', 'documentary') === '');

  // Обратный разбор нужен темам, заведённым до разделения: у них в конфиге
  // лежит только склеенная строка.
  const a = splitQuery('deep sea documentary', 'en');
  check('предмет вынимается из старого запроса', a.subject === 'deep sea' && a.format === 'documentary');
  const b = splitQuery('the truth about atlantis', 'en');
  check('формат-предлог тоже вынимается', b.subject === 'atlantis' && b.format === 'the truth about');
  const c = splitQuery('village life', 'en');
  check('запрос без формата остаётся собой', c.subject === 'village life' && c.format === '');
  // «documentary» внутри предмета — не формат: «film analysis documentary»
  // это тема «разборы фильмов», а не «documentary» с хвостом.
  check('разбор не съедает слова из середины',
    splitQuery('film analysis documentary', 'en').subject === 'film analysis');

  // Оценка улова. Просмотры намеренно не участвуют: по ним выигрывал бы
  // голый запрос, потому что MrBeast перевесит любую нишу, куда мы можем войти.
  const good = Array.from({ length: 40 }, (_, i) => ({ channelId: 'c' + i, sec: 1800, subs: 5000 }));
  const bad = Array.from({ length: 40 }, (_, i) => ({ channelId: 'c' + (i % 3), sec: 300, subs: 9000000 }));
  check('длинные ролики у маленьких каналов ценятся выше',
    scoreHarvest(good).score > scoreHarvest(bad).score);
  check('пустой улов не получает балла', scoreHarvest([]).score === 0);
  check('вотчина из трёх каналов заметна', scoreHarvest(bad).channels === 3);

  // Ничья решается в пользу первого: базовый формат проверен, менять его
  // ради сотых долей незачем.
  const tie = [{ format: 'documentary', score: 0.70, n: 40 }, { format: 'explained', score: 0.72, n: 40 }];
  check('при почти равных баллах остаётся базовый', pickFormat(tie).format === 'documentary');
  const clear = [{ format: 'documentary', score: 0.50, n: 40 }, { format: 'explained', score: 0.80, n: 40 }];
  check('явно лучший формат выигрывает', pickFormat(clear).format === 'explained');
  check('тонкая выборка в расчёт не идёт',
    pickFormat([{ format: 'explained', score: 0.9, n: 3 }]) === null);

  // Очередь на подбор: только автонайденные и только те, где его ещё не было.
  const seeds = [
    { id: 'a', en: 'pharaoh documentary', source: 'auto', addedAt: '2026-09-18' },
    { id: 'b', en: 'iceberg documentary', source: 'auto', addedAt: '2026-09-10', formatTried: [] },
    { id: 'c', en: 'whales documentary' },
    { id: 'd', en: 'sense documentary', subject: 'sense', source: 'auto', addedAt: '2026-09-26' },
  ];
  const q = needFormat(seeds, 'en');
  check('в очередь идут только неподобранные', q.length === 1 && q[0].id === 'a');
  check('темы, заданные руками, не трогаются', !q.some((x) => x.id === 'c'));
  check('на обрывок заголовка квоту не тратим', !q.some((x) => x.id === 'd'));
  const q2 = needFormat([...seeds,
    { id: 'e', en: 'book summary documentary', subject: 'book summary', source: 'list80', addedAt: '2026-09-11' }], 'en');
  check('темы из списков Кати подбираются, и первыми', q2[0]?.id === 'e');
}

// --- чистота привязки канала к теме ---
// Канал, у которого космос случаен, не должен числиться космическим.
{
  const mk = (cid, titles) => titles.map((title, i) => [cid + i, { id: cid + i, channelId: cid, title }]);
  const db = {
    channels: { sp: { id: 'sp', title: 'Space', seeds: ['blackhole'] },
                gta: { id: 'gta', title: 'Joe', seeds: ['blackhole', 'heist'] },
                few: { id: 'few', title: 'Few', seeds: ['blackhole'] } },
    videos: Object.fromEntries([
      ...mk('sp', ['Black Holes Explained', 'Journey to Saturn', 'Inside a Neutron Star', 'The Size of the Universe', 'Mariana Trench', 'Ice Age']),
      ...mk('gta', ['GTA 6 Leak', 'I Toured a Factory in China', 'Old YouTube Was Better', 'Why Black Holes Are Scary', 'My Car Collection', 'Pizza Test']),
      ...mk('few', ['Ocean Caves', 'Deep Sea']),
    ]),
  };
  const seeds = [{ id: 'blackhole', channel: 'afterlight' }, { id: 'heist' }];
  const out = purifyChannelSeeds(db, seeds);
  check('космический канал остаётся космическим', db.channels.sp.seeds.includes('blackhole'));
  check('случайный канал от космоса отвязан', !db.channels.gta.seeds.includes('blackhole'));
  check('темы без метки канала не трогаются', db.channels.gta.seeds.includes('heist'));
  check('по двум заголовкам не судим', db.channels.few.seeds.includes('blackhole'));
  check('снятая привязка помнит причину', seedDropped(db.channels.gta, 'blackhole') && out.length === 1);
}

console.log(failed ? `\n${failed} проверок не прошло` : '\nВсе проверки прошли');
process.exit(failed ? 1 : 0);
