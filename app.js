/* مواصلات مصر — من فين لفين
   كل الحسابات تقديرية على المسافة، ومكتوب معاها إنها تقديرية. */
'use strict';

const FARE_UPDATED = '2026-12-23';
const FARE_UPDATED_AR = '23 ديسمبر 2026';
const LS_FARES = 'mm_fares_v1';

const state = {
  govs: [], routes: null, locCache: {},
  from: null, to: null,
  pickTarget: null, pickStep: null, pickGov: null,
  plans: [], planIdx: 0, editMode: false,
};

/* ---------- helpers ---------- */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const R_EARTH = 6371;
const rad = d => d * Math.PI / 180;

function hav(a, b) {
  if (!a || !b || a.la == null || b.la == null) return 0;
  const dLa = rad(b.la - a.la), dLo = rad(b.lo - a.lo);
  const x = Math.sin(dLa / 2) ** 2 + Math.cos(rad(a.la)) * Math.cos(rad(b.la)) * Math.sin(dLo / 2) ** 2;
  return 2 * R_EARTH * Math.asin(Math.sqrt(x));
}
const roadKm = (a, b) => Math.round(hav(a, b) * 1.22);
const r5 = x => Math.max(5, Math.round(x / 5) * 5);
const fmt = n => new Intl.NumberFormat('en-US').format(n);

function moneyRange(lo, hi) {
  return lo === hi ? `${fmt(lo)} ج` : `${fmt(lo)} لـ ${fmt(hi)} ج`;
}
function durText(mins) {
  mins = Math.round(mins);
  if (mins < 60) return `${mins} دقيقة`;
  const h = Math.floor(mins / 60), m = mins % 60;
  if (h >= 24) { const d = Math.floor(h / 24); return `${d} يوم${d > 2 ? '' : ''} و${h % 24} ساعة`; }
  return m ? `${h} ساعة و${m} د` : `${h} ساعة`;
}

/* fare model */
function microFare(km) {
  let rate = 0.75;
  if (km > 120) rate = Math.max(0.58, 0.75 - 0.0006 * (km - 120));
  return 8 + rate * km;
}
const busFare = km => 15 + 0.58 * km;
const trainFare = km => Math.max(15, 0.30 * km);
function band(f) { return [r5(f * 0.85), r5(f * 1.18)]; }

const microMins = km => Math.round(km / (km > 100 ? 70 : km > 30 ? 55 : 40) * 60) + 8;
const busMins = km => Math.round(km / 65 * 60) + 15;
const trainMins = km => Math.round(km / 72 * 60) + 10;
const localMins = km => Math.round(km / 30 * 60) + 5;

/* fare overrides */
function getOverrides() { try { return JSON.parse(localStorage.getItem(LS_FARES) || '{}'); } catch (e) { return {}; } }
function setOverride(key, val) {
  const o = getOverrides();
  if (val == null || val === '') delete o[key]; else o[key] = Number(val);
  localStorage.setItem(LS_FARES, JSON.stringify(o));
}

/* ---------- data ---------- */
async function loadData() {
  const [govs, routes] = await Promise.all([
    fetch('data/govs.json').then(r => r.json()),
    fetch('data/routes.json').then(r => r.json()),
  ]);
  state.govs = govs;
  state.routes = routes;
}
const govOf = code => state.govs.find(g => g.c === code);
const capitalOf = code => { const g = govOf(code); return g ? g.cities.find(c => c.c === g.cap) : null; };

async function locsFor(govCode) {
  if (!state.locCache[govCode]) {
    state.locCache[govCode] = await fetch(`data/l/${govCode}.json`).then(r => r.json()).catch(() => ({}));
  }
  return state.locCache[govCode];
}

/* adjacency set */
function adjSet() {
  if (!state._adj) {
    state._adj = new Set();
    state.routes.adj.forEach(p => { state._adj.add(p); state._adj.add(p.split('-').reverse().join('-')); });
  }
  return state._adj;
}
function hasDirect(a, b) { return adjSet().has(`${a}-${b}`); }

/* rail lines: cityCode -> [{line, idx}] */
function railIndex() {
  if (!state._rail) {
    state._rail = {};
    state.routes.rail.forEach((line, li) => line.forEach((code, idx) => {
      (state._rail[code] = state._rail[code] || []).push({ line: li, idx });
    }));
  }
  return state._rail;
}
function railLink(aCode, bCode) {
  const ri = railIndex();
  const A = ri[aCode] || [], B = ri[bCode] || [];
  for (const x of A) for (const y of B) if (x.line === y.line) return { line: x.line, d: Math.abs(x.idx - y.idx) };
  return null;
}

/* ---------- place objects ---------- */
function cityPlace(gov, city) {
  return { kind: 'city', gov: gov.c, govName: gov.n, cityCode: city.c, cityName: city.n, name: city.n, la: city.la, lo: city.lo, isCap: !!city.k };
}
function villagePlace(gov, city, loc) {
  return { kind: 'village', gov: gov.c, govName: gov.n, cityCode: city.c, cityName: city.n, name: loc[0], la: loc[1], lo: loc[2], vtype: loc[3] };
}
const placeLabel = p => !p ? '' : (p.kind === 'village' ? `${p.name} — ${p.cityName}` : p.name);
const placeSub = p => !p ? '' : (p.kind === 'village' ? p.govName : p.govName);

/* ---------- leg builders ---------- */
function legAccess(from, hub, dir) {
  const km = Math.max(2, roadKm(from, hub));
  const f = band(microFare(km));
  const certain = from.kind === 'village' ? 'ok' : 'est';
  return {
    key: `acc:${from.cityCode}>${hub.c}`,
    mode: 'micro', icon: 'van',
    from: from.kind === 'village' ? from.name : from.cityName,
    to: `موقف ${hub.n}`,
    mins: localMins(km), km,
    lo: f[0], hi: f[1], certainty: certain,
    note: from.kind === 'village'
      ? `من ${from.name} لموقف ${hub.n}: ميكروباص أو توك توك. المدة والأجرة على حسب المسافة والطريق.`
      : `من ${from.cityName} لموقف ${hub.n} في ${hub.n}: ميكروباص داخلي.`,
  };
}
function legIntercity(a, b, aGov, bGov) {
  const km = roadKm(a, b);
  const mode = km > 220 ? 'bus' : 'micro';
  const f = band(mode === 'bus' ? busFare(km) : microFare(km));
  const stopA = stopNameFor(aGov, bGov.c);
  const stopB = stopNameFor(bGov, aGov.c);
  return {
    key: `main:${aGov.c}>${bGov.c}`,
    mode, icon: mode === 'bus' ? 'bus' : 'van',
    from: `${stopA.name} — ${a.n}`,
    to: `${stopB.name} — ${b.n}`,
    mins: mode === 'bus' ? busMins(km) : microMins(km), km,
    lo: f[0], hi: f[1],
    certainty: 'est',
    stopKnown: stopA.known,
    note: `${mode === 'bus' ? 'أتوبيس سفر' : 'ميكروباص'} على الطريق المباشر، حوالي ${fmt(km)} كم. ${stopA.known ? '' : 'اسم الموقف شائع — أكد مع السواق أو الموقف.'}`,
  };
}
function stopNameFor(govA, govBCode) {
  // Cairo is special: several stops by destination
  if (govA.c === 'EG01') {
    const r = state.routes;
    const pick = name => ({ name, known: true });
    if (r.regions.upper.includes(govBCode) || govBCode === 'EG23') return pick(r.cairoStops.upper[0]);
    if (r.regions.coast.includes(govBCode) && govBCode !== 'EG18') return pick(r.cairoStops.coast[0]);
    if (r.regions.east.includes(govBCode)) return pick(r.cairoStops.east[0]);
    if (r.regions.redsea.includes(govBCode)) return pick(r.cairoStops.redsea[0]);
    return pick(r.cairoStops.delta[0]);
  }
  return { name: govA.stop, known: govA.stopk === 'known' };
}
function legTrain(a, b, aGov, bGov) {
  const km = roadKm(a, b);
  const f = band(trainFare(km));
  return {
    key: `train:${aGov.c}>${bGov.c}`,
    mode: 'train', icon: 'train',
    from: `محطة قطر ${a.n}`, to: `محطة قطر ${b.n}`,
    mins: trainMins(km), km, lo: f[0], hi: f[1], certainty: 'est',
    note: `خط قطر مباشر بين المحطتين، حوالي ${fmt(km)} كم. مواعيد القطر بتتغير — أكد قبل ما تروح.`,
  };
}
function legHub(a, hub, aGov, hubGov, isLast) {
  const km = roadKm(a, hub);
  const mode = km > 220 ? 'bus' : 'micro';
  const f = band(mode === 'bus' ? busFare(km) : microFare(km));
  const stopA = stopNameFor(aGov, hubGov.c);
  return {
    key: `via:${aGov.c}>${hubGov.c}`,
    mode, icon: mode === 'bus' ? 'bus' : 'van',
    from: `موقف ${a.n}`,
    to: `موقف ${hub.n}`,
    mins: mode === 'bus' ? busMins(km) : microMins(km), km,
    lo: f[0], hi: f[1], certainty: 'est',
    note: `من موقف ${a.n} (${stopA.name}) لمحطة التحويل في ${hub.n}.`,
  };
}

/* ---------- plan building ---------- */
function pickHub(aGovCode, bGovCode) {
  const UPPER = new Set(state.routes.regions.upper);
  const DELTA = new Set(state.routes.regions.delta);
  if (aGovCode === 'EG16' || bGovCode === 'EG16') return govOf('EG16');
  if (DELTA.has(aGovCode) && DELTA.has(bGovCode)) return govOf('EG16');
  if (UPPER.has(aGovCode) && UPPER.has(bGovCode)) return govOf('EG21');
  return govOf('EG01');
}

function buildPlans(from, to) {
  const plans = [];
  const aGov = govOf(from.gov), bGov = govOf(to.gov);
  const aCap = capitalOf(from.gov), bCap = capitalOf(to.gov);
  if (!aCap || !bCap) return plans;

  /* same place */
  if (from.gov === to.gov && from.cityCode === to.cityCode && from.name === to.name) {
    return [{ title: 'نفس المكان', legs: [], total: 0, lo: 0, hi: 0, certainty: 'ok', note: 'إنت والوجهة في نفس المكان.' }];
  }

  /* inside one city */
  if (from.gov === to.gov && from.cityCode === to.cityCode) {
    const km = Math.max(1, roadKm(from, to));
    if (km <= 4) {
      plans.push({
        title: 'جوّه نفس المدينة', certainty: 'ok',
        legs: [{ key: 'walk', mode: 'walk', icon: 'walk', from: from.name, to: to.name, mins: Math.max(10, Math.round(km * 13)), km, lo: 0, hi: 0, certainty: 'ok', note: 'المسافة قصيرة — مشي أو توك توك.' }],
      });
    } else {
      const f = band(microFare(km));
      plans.push({
        title: 'جوّه نفس المدينة', certainty: 'ok',
        legs: [{ key: `in:${from.cityCode}`, mode: 'micro', icon: 'van', from: from.name, to: to.name, mins: localMins(km), km, lo: f[0], hi: f[1], certainty: 'est', note: 'ميكروباص أو توك توك جوّه المدينة.' }],
      });
    }
    return finish(plans);
  }

  /* same governorate, different city */
  if (from.gov === to.gov) {
    const km = roadKm(from, to);
    const f = band(microFare(km));
    const legs = [];
    if (from.kind === 'village') legs.push(legAccess(from, { n: from.cityName, c: from.cityCode }, 'out'));
    legs.push({
      key: `gov:${from.cityCode}>${to.cityCode}`, mode: 'micro', icon: 'van',
      from: `موقف ${from.cityName}`, to: `موقف ${to.cityName}`,
      mins: microMins(km), km, lo: f[0], hi: f[1], certainty: 'est',
      note: 'ميكروباص بين المراكز جوّه نفس المحافظة — الأجرة والمدة على حسب المسافة.',
    });
    if (to.kind === 'village') legs.push(legAccess(to, { n: to.cityName, c: to.cityCode }, 'in'));
    plans.push({ title: `جوّه ${aGov.n}`, legs, certainty: 'est' });
    return finish(plans);
  }

  /* different governorates */
  const aBase = from.kind === 'village' ? { ...aCap, kind: 'city', cityCode: aCap.c, cityName: aCap.n } : from;
  const bBase = to.kind === 'village' ? { ...bCap, kind: 'city', cityCode: bCap.c, cityName: bCap.n } : to;

  /* ---- road plan ---- */
  const roadLegs = [];
  if (from.kind === 'village' || from.cityCode !== aCap.c) roadLegs.push(legAccess(from, aCap, 'out'));
  if (hasDirect(aGov.c, bGov.c)) {
    roadLegs.push(legIntercity(aCap, bCap, aGov, bGov));
  } else {
    const hub = pickHub(aGov.c, bGov.c);
    const hubCap = capitalOf(hub.c);
    roadLegs.push(legHub(aCap, hubCap, aGov, hub, false));
    roadLegs.push(legHub(bCap, hubCap, bGov, hub, true));
    roadLegs[roadLegs.length - 1].to = `موقف ${bCap.n}`;
    roadLegs[roadLegs.length - 1].note = `مرحلة تانية من ${hub.n} لـ ${bCap.n}.`;
    roadLegs[roadLegs.length - 1].key = `via:${bGov.c}>${hub.c}`;
  }
  if (to.kind === 'village' || to.cityCode !== bCap.c) roadLegs.push(legAccess(to, bCap, 'in'));
  plans.push({
    title: hasDirect(aGov.c, bGov.c) ? 'خط مباشر' : 'عبر محطة تحويل',
    legs: roadLegs,
    certainty: hasDirect(aGov.c, bGov.c) ? 'est' : 'unk',
    note: hasDirect(aGov.c, bGov.c) ? '' : `مفيش خط مباشر معروف بين ${aGov.n} و${bGov.n}، فالطريق الأقرب عبر ${pickHub(aGov.c, bGov.c).n}.`,
  });

  /* ---- rail plan ---- */
  const rail = railLink(aCap.c, bCap.c);
  if (rail) {
    const railLegs = [];
    if (from.kind === 'village' || from.cityCode !== aCap.c) railLegs.push(legAccess(from, aCap, 'out'));
    railLegs.push(legTrain(aCap, bCap, aGov, bGov));
    if (to.kind === 'village' || to.cityCode !== bCap.c) railLegs.push(legAccess(to, bCap, 'in'));
    plans.push({ title: 'بالقطر', legs: railLegs, certainty: 'est', note: 'القطر أريح في المسافات الطويلة، بس المواعيد محدودة.' });
  }

  return finish(plans);
}

function finish(plans) {
  plans.forEach(p => {
    let mins = 0, lo = 0, hi = 0, worst = 'ok';
    p.legs.forEach((l, i) => {
      mins += l.mins;
      if (i > 0) mins += 15; // وقفة/تحويل
      const ov = getOverrides()[l.key];
      if (ov) { l.lo = ov; l.hi = ov; l.edited = true; }
      lo += l.lo; hi += l.hi;
      if (l.certainty === 'unk') worst = 'unk';
      else if (l.certainty === 'est' && worst === 'ok') worst = 'est';
    });
    p.total = mins; p.lo = lo; p.hi = hi; p.certainty = worst;
    p.km = p.legs.reduce((a, l) => a + (l.km || 0), 0);
    p.modes = [...new Set(p.legs.map(l => l.mode))];
  });
  // في المسافات الطويلة القطر أنسب، فبيتقدم
  const rail = plans.find(p => p.modes.includes('train'));
  const road = plans.find(p => !p.modes.includes('train'));
  if (rail && road && road.km > 400) plans.sort((a, b) => (b.modes.includes('train') ? 1 : 0) - (a.modes.includes('train') ? 1 : 0));
  return plans;
}

/* ---------- rendering ---------- */
function renderChips() {
  const examples = [
    ['طنطا', 'القاهرة'], ['القاهرة', 'الإسكندرية'], ['المنصورة', 'أسيوط'], ['سوهاج', 'الغردقة'], ['الفيوم', 'بنها'],
  ];
  const wrap = $('#quickChips');
  wrap.innerHTML = examples.map(([a, b]) => `<button class="chip" data-a="${a}" data-b="${b}">${a} → ${b}</button>`).join('');
  wrap.querySelectorAll('.chip').forEach(btn => btn.addEventListener('click', () => {
    const from = findCityByName(btn.dataset.a), to = findCityByName(btn.dataset.b);
    if (from && to) { state.from = from; state.to = to; syncFields(); showResult(); }
  }));
}
function findCityByName(name) {
  for (const g of state.govs) {
    const c = g.cities.find(x => x.n === name);
    if (c) return cityPlace(g, c);
  }
  return null;
}

function renderStats() {
  const m = state.routes.meta;
  const items = [
    [m.govs, 'محافظة'], [m.cities, 'مدينة ومركز'], [m.localities, 'قرية ومنطقة'], [m.directLines, 'خط مباشر بين محافظات'],
  ];
  $('#statsStrip').innerHTML = items.map(([v, k]) => `<div class="stat"><b>${fmt(v)}</b><span>${k}</span></div>`).join('');
  $('#coverList').innerHTML = [
    `<li><b>${m.govs} محافظة</b> و${m.cities} مدينة ومركز و<b>${fmt(m.villages)} قرية</b> — تختار «من» و«إلى» بأي مستوى.</li>`,
    `<li><b>${m.directLines} خط مباشر</b> بين عواصم المحافظات + ${m.railLines} خط قطر، والمواقف الرئيسية.</li>`,
    `<li>لأي طريق مفيش فيه خط مباشر معروف، التطبيق بيقول <b>«مش متأكد»</b> ويقترح السفر عبر القاهرة أو طنطا.</li>`,
    `<li>الأجرة نطاق تقديري (مش رقم مؤكد)، وممكن تعدّلها لو عرفت الأجرة الحقيقية.</li>`,
  ].join('');
  $('#fareDate').textContent = FARE_UPDATED_AR;
}

function syncFields() {
  const f = $('#fromLabel'), t = $('#toLabel');
  f.textContent = state.from ? placeLabel(state.from) : 'اختار نقطة البداية';
  f.classList.toggle('placeholder', !state.from);
  t.textContent = state.to ? placeLabel(state.to) : 'اختار الوجهة';
  t.classList.toggle('placeholder', !state.to);
}

const ICONS = { micro: 'van', van: 'van', bus: 'bus', train: 'train', walk: 'walk' };
const CERT = { ok: ['ok', 'مؤكد'], est: ['est', 'تقديري'], unk: ['unk', 'مش متأكد'] };
const MODE_AR = { micro: 'ميكروباص', bus: 'أتوبيس', train: 'قطر', walk: 'مشي' };

function renderResult() {
  const view = $('#view-result');
  if (!state.from || !state.to) return;
  const plans = state.plans;
  const p = plans[state.planIdx] || plans[0];
  if (!p) return;

  const sum = `
    <div class="summary">
      <div class="sum-grid">
        <div><b>${p.total ? durText(p.total) : '—'}</b><span>المدة التقديرية</span></div>
        <div><b>${p.hi ? moneyRange(p.lo, p.hi) : '—'}</b><span>الأجرة التقديرية</span></div>
        <div><b>${p.legs.length}</b><span>${p.legs.length === 1 ? 'مرحلة واحدة' : 'مراحل'}</span></div>
      </div>
      <div class="sum-modes">
        ${p.modes.map(m => `<span class="pill"><svg class="ic"><use href="#i-${ICONS[m]}"/></svg>${MODE_AR[m]}</span>`).join('')}
        <span class="pill"><svg class="ic"><use href="#i-clock"/></svg>آخر تحديث ${FARE_UPDATED_AR}</span>
      </div>
    </div>`;

  const warn = p.note ? `<div class="warn"><svg class="ic"><use href="#i-alert"/></svg><div>${p.note}</div></div>` : '';

  const legs = p.legs.map((l, i) => `
    ${i ? `<div class="transfer">تحويل / وقفة ~15 دقيقة</div>` : ''}
    <div class="leg">
      <div class="leg-ic ${l.mode}"><svg class="ic"><use href="#i-${ICONS[l.mode]}"/></svg></div>
      <div>
        <div class="leg-top">
          <span class="leg-mode">${MODE_AR[l.mode]}${l.km ? ` · ${fmt(l.km)} كم` : ''}</span>
          <span class="leg-eta"><svg class="ic"><use href="#i-clock"/></svg>${durText(l.mins)}</span>
        </div>
        <div class="leg-from"><span class="mk"></span><span>${l.from}</span></div>
        <div class="leg-to"><span class="mk"></span><span>${l.to}</span></div>
        <div class="leg-meta">
          ${l.hi ? `<span class="tag money">${moneyRange(l.lo, l.hi)}${l.edited ? ' · من تعديلك' : ''}</span>` : `<span class="tag ok">من غير أجرة</span>`}
          <span class="tag ${CERT[l.certainty][0]}">${CERT[l.certainty][1]}</span>
        </div>
        ${l.note ? `<div class="leg-note">${l.note}</div>` : ''}
        ${state.editMode && l.hi ? `<div class="edit-row" style="margin-top:8px"><label>الأجرة الحقيقية (جنيه)</label>
          <input type="number" inputmode="numeric" data-legkey="${l.key}" value="${getOverrides()[l.key] ?? ''}" placeholder="${l.lo}–${l.hi}">
        </div>` : ''}
      </div>
    </div>`).join('');

  const alts = plans.map((x, i) => i === state.planIdx ? '' : `
    <div class="alt" data-alt="${i}">
      <div class="leg-ic ${x.modes[0]}"><svg class="ic"><use href="#i-${ICONS[x.modes[0]]}"/></svg></div>
      <div class="alt-body">
        <b>${x.title}</b>
        <small>${x.total ? durText(x.total) : ''}${x.hi ? ` · ${moneyRange(x.lo, x.hi)}` : ''} · ${x.legs.length === 1 ? 'مرحلة واحدة' : x.legs.length + ' مراحل'}</small>
      </div>
      <svg class="ic chev"><use href="#i-back"/></svg>
    </div>`).join('');

  view.innerHTML = `
    <div class="res-head">
      <button class="back" id="resBack"><svg class="ic"><use href="#i-back"/></svg></button>
      <div class="route-line">
        <h2>من ${placeLabel(state.from)} إلى ${placeLabel(state.to)}</h2>
        <p>${p.title}${state.from.gov !== state.to.gov ? ' · بين ' + state.from.govName + ' و' + state.to.govName : ' · ' + state.from.govName}</p>
      </div>
    </div>
    ${sum}
    ${warn}
    <div class="legs">${legs}</div>
    <div style="display:flex;gap:8px;margin-top:12px">
      <button class="mini" id="toggleEdit">${state.editMode ? 'قفل تعديل الأجرة' : 'عدّل الأجرة'}</button>
      <button class="mini" id="againBtn">بحث جديد</button>
    </div>
    ${alts ? `<div class="alt-title">طرق تانية</div>${alts}` : ''}
    <div class="card" style="margin-top:14px">
      <p class="fine">الأرقام دي تقدير على المسافة، مش أجور رسمية. آخر تحديث: ${FARE_UPDATED_AR}. لو الأجرة مختلفة عندك، اضغط «عدّل الأجرة» واكتبها — هتتحفظ على جهازك.</p>
    </div>`;

  $('#resBack').addEventListener('click', goHome);
  $('#againBtn').addEventListener('click', goHome);
  $('#toggleEdit').addEventListener('click', () => { state.editMode = !state.editMode; renderResult(); });
  view.querySelectorAll('[data-alt]').forEach(el => el.addEventListener('click', () => {
    state.planIdx = Number(el.dataset.alt); renderResult(); window.scrollTo({ top: 0, behavior: 'smooth' });
  }));
  view.querySelectorAll('input[data-legkey]').forEach(inp => {
    inp.addEventListener('change', () => {
      setOverride(inp.dataset.legkey, inp.value);
      state.plans = buildPlans(state.from, state.to);
      renderResult();
    });
  });
}

function renderFares() {
  const o = getOverrides();
  const keys = Object.keys(o);
  $('#overrides').innerHTML = keys.length
    ? keys.map(k => `<div class="edit-row"><label>${k}</label><input type="number" data-k="${k}" value="${o[k]}"><button class="mini ghost" data-del="${k}">امسح</button></div>`).join('')
    : `<p class="fine">مفيش تعديلات محفوظة لحد الآن.</p>`;
  $('#overrides').querySelectorAll('[data-del]').forEach(b => b.addEventListener('click', () => {
    setOverride(b.dataset.del, null); renderFares();
  }));
  $('#overrides').querySelectorAll('input[data-k]').forEach(i => i.addEventListener('change', () => {
    setOverride(i.dataset.k, i.value); renderFares();
  }));
}

/* ---------- navigation ---------- */
function setTab(tab) {
  $$('.tabbar button').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
  ['home', 'result', 'ride', 'fares', 'about'].forEach(v => { $('#view-' + v).hidden = v !== tab; });
  if (tab === 'ride') { initRide(); }
  if (tab === 'fares') renderFares();
  document.body.classList.toggle('compact', tab === 'result');
  document.body.classList.toggle('ride-mode', tab === 'ride');
  window.scrollTo({ top: 0 });
  history.replaceState(null, '', '#' + tab);
}
function goHome() { state.plans = []; setTab('home'); }

function showResult() {
  if (!state.from || !state.to) { openPicker(!state.from ? 'from' : 'to'); return; }
  state.plans = buildPlans(state.from, state.to);
  state.planIdx = 0; state.editMode = false;
  renderResult();
  setTab('result');
}

/* ---------- picker ---------- */
function openPicker(target) {
  state.pickTarget = target;
  state.pickGov = null;
  state.pickStep = 'gov';
  $('#sheet').hidden = false;
  $('#sheetInput').value = '';
  renderPicker('');
  setTimeout(() => $('#sheetInput').focus(), 120);
}
function closePicker() { $('#sheet').hidden = true; }

function renderPicker(q) {
  const list = $('#sheetList');
  const back = $('#sheetBack');
  const step = state.pickStep;
  back.hidden = step === 'gov';
  $('#sheetStep').textContent = state.pickTarget === 'from' ? 'نقطة البداية' : (state.pickTarget === 'rideTo' ? 'رايح فين' : 'الوجهة');

  if (step === 'gov') {
    $('#sheetTitle').textContent = 'اختار المحافظة';
    const qq = norm(q);
    const govItems = state.govs.filter(g => !qq || norm(g.n).includes(qq))
      .map(g => `<div class="opt gov" data-gov="${g.c}">
        <svg class="ic pin"><use href="#i-pin"/></svg>
        <div class="o-main"><b>${g.n}</b><small>${g.cities.length} مدينة ومركز · ${g.stop}</small></div>
      </div>`);
    // global city matches when searching
    let cityItems = [];
    if (qq) {
      state.govs.forEach(g => g.cities.forEach(c => {
        if (norm(c.n).includes(qq)) cityItems.push(`<div class="opt" data-gov="${g.c}" data-city="${c.c}">
          <svg class="ic pin"><use href="#i-pin"/></svg>
          <div class="o-main"><b>${c.n}</b><small>${g.n}</small></div>
          ${c.k ? '<span class="badge">عاصمة المحافظة</span>' : ''}
        </div>`);
      }));
    }
    list.innerHTML = [...cityItems.slice(0, 40), ...govItems].join('') || emptyBox();
  } else if (step === 'city') {
    const g = govOf(state.pickGov);
    $('#sheetTitle').textContent = g.n;
    const qq = norm(q);
    list.innerHTML = g.cities.filter(c => !qq || norm(c.n).includes(qq)).map(c => `
      <div class="opt" data-city="${c.c}">
        <svg class="ic pin"><use href="#i-pin"/></svg>
        <div class="o-main"><b>${c.n}</b><small>${c.v} قرية ومنطقة</small></div>
        ${c.k ? '<span class="badge">العاصمة</span>' : ''}
      </div>`).join('') || emptyBox();
  } else if (step === 'vill') {
    const g = govOf(state.pickGov);
    const city = g.cities.find(c => c.c === state.pickCity);
    $('#sheetTitle').textContent = city.n;
    $('#sheetStep').textContent = 'اختار القرية أو المنطقة (اختياري)';
    const items = state._locs || {};
    const arr = items[city.c] || [];
    const qq = norm(q);
    const filtered = arr.filter(x => !qq || norm(x[0]).includes(qq));
    list.innerHTML = `
      <div class="opt" data-cityonly="1"><svg class="ic pin"><use href="#i-route"/></svg>
        <div class="o-main"><b>${city.n} نفسها (من غير قرية)</b><small>الموقف الرئيسي في ${city.n}</small></div></div>
      ${filtered.slice(0, 300).map((x, i) => `<div class="opt" data-vill="${arr.indexOf(x)}">
        <svg class="ic pin"><use href="#i-pin"/></svg>
        <div class="o-main"><b>${x[0]}</b><small>${x[3] === 'v' ? 'قرية' : x[3] === 'n' ? 'منطقة' : 'مدينة'}</small></div>
      </div>`).join('')}` || emptyBox();
  }
}

const norm = s => (s || '').replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/\s+/g, ' ').trim();
const emptyBox = () => `<p class="fine" style="padding:16px;text-align:center">مفيش نتايج بالاسم ده.</p>`;

async function pickGov(code) {
  state.pickGov = code;
  state.pickStep = 'city';
  $('#sheetInput').value = '';
  renderPicker('');
}
async function pickCity(code) {
  const g = govOf(state.pickGov);
  const city = g.cities.find(c => c.c === code);
  state.pickCity = code;
  const locs = await locsFor(state.pickGov);
  state._locs = locs;
  if (!(locs[code] || []).length) { selectPlace(cityPlace(g, city)); return; }
  state.pickStep = 'vill';
  $('#sheetInput').value = '';
  renderPicker('');
}
function selectPlace(place) {
  if (state.pickTarget === 'rideTo') { setRideDest(place); closePicker(); return; }
  state[state.pickTarget] = place;
  syncFields();
  closePicker();
  if (state.from && state.to) showResult();
}

/* ---------- events ---------- */
function wire() {
  $('#fromField').addEventListener('click', () => openPicker('from'));
  $('#toField').addEventListener('click', () => openPicker('to'));
  $('#swapBtn').addEventListener('click', () => { const t = state.from; state.from = state.to; state.to = t; syncFields(); if (state.from && state.to) showResult(); });
  $('#goBtn').addEventListener('click', showResult);
  $('#sheetClose').addEventListener('click', closePicker);
  $('#sheetBack').addEventListener('click', () => {
    if (state.pickStep === 'vill') { state.pickStep = 'city'; renderPicker(''); }
    else if (state.pickStep === 'city') { state.pickStep = 'gov'; state.pickGov = null; renderPicker(''); }
  });
  $('#sheetInput').addEventListener('input', e => renderPicker(e.target.value));
  $('#sheetList').addEventListener('click', async e => {
    const el = e.target.closest('.opt'); if (!el) return;
    const g = govOf(el.dataset.gov || state.pickGov);
    if (el.dataset.city) { if (el.dataset.gov) { state.pickGov = el.dataset.gov; } await pickCity(el.dataset.city); return; }
    if (el.dataset.gov) { await pickGov(el.dataset.gov); return; }
    if (el.dataset.cityonly) { const c = g.cities.find(x => x.c === state.pickCity); selectPlace(cityPlace(g, c)); return; }
    if (el.dataset.vill != null) {
      const arr = state._locs[state.pickCity] || [];
      const loc = arr[Number(el.dataset.vill)];
      const c = g.cities.find(x => x.c === state.pickCity);
      if (loc) selectPlace(villagePlace(g, c, loc));
    }
  });
  $$('.tabbar button').forEach(b => b.addEventListener('click', () => { if (b.dataset.tab === 'home') goHome(); else setTab(b.dataset.tab); }));
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closePicker(); });

  $('#rideToField').addEventListener('click', () => openPicker('rideTo'));
  $('#requestBtn').addEventListener('click', requestRide);
  $('#locateBtn').addEventListener('click', useMyLocation);
  $('#rideFromField').addEventListener('click', useMyLocation);

  let deferredPrompt = null;
  window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferredPrompt = e; $('#installBtn').hidden = false; });
  $('#installBtn').addEventListener('click', async () => { if (deferredPrompt) { deferredPrompt.prompt(); deferredPrompt = null; $('#installBtn').hidden = true; } });
}


/* ================= طبقة العربية (تجريبية) =================
   كل العربيات والسواقين هنا وهميين. مفيش سواق حقيقي، مفيش دفع،
   ومفيش أي اتصال بأي شركة. الغرض عرض الشكل والتدفق بس. */
const ride = {
  map: null, origin: null, dest: null, cars: [], markers: [], meMarker: null, destMarker: null,
  status: 'idle', driver: null, moveTimer: null, etaTimer: null, searchTimer: null, eta: 0,
};

const MOCK_DRIVERS = [
  { name: 'أحمد س.', car: 'تويوتا كورولا', color: 'أبيض', plate: 'ط ن ص 4821', rating: '4.9', trips: '2,140' },
  { name: 'محمود ع.', car: 'هيونداي إلنترا', color: 'رمادي', plate: 'ر ب ل 1273', rating: '4.8', trips: '1,684' },
  { name: 'كريم ف.', car: 'نيسان صني', color: 'أسود', plate: 'ن ط ع 9054', rating: '4.7', trips: '932' },
  { name: 'حسن م.', car: 'شيفروليه أوبترا', color: 'فضي', plate: 'ص ر ن 3310', rating: '4.9', trips: '3,507' },
];

const CAR_ICON = () => L.divIcon({ className: 'car-ico', html: '<div><svg viewBox="0 0 24 24"><use href="#i-car"/></svg></div>', iconSize: [26, 26], iconAnchor: [13, 13] });
const PIN_ICON = cls => L.divIcon({ className: 'pin-ico ' + cls, html: '<div></div>', iconSize: [30, 30], iconAnchor: [15, 15] });

function rideFareEstimate(km, mins) {
  const raw = 10 + 4.5 * km + 0.9 * mins;
  return Math.max(25, Math.round(raw / 5) * 5);
}

function defaultOrigin() {
  const g = govOf('EG16');
  const cap = g ? g.cities.find(c => c.c === g.cap) : null;
  return cap ? { la: cap.la, lo: cap.lo, name: cap.n } : { la: 30.7865, lo: 31.0004, name: 'طنطا' };
}

function initRide() {
  if (typeof L === 'undefined') {
    $('#map').innerHTML = '<div style="padding:18px;font-size:13px;color:#4b5c57">الخريطة محتاجة إنترنت عشان تظهر. باقي الحسابات شغالة عادي.</div>';
    if (!ride.origin) setOrigin(defaultOrigin());
    return;
  }
  if (!ride.origin) setOrigin(defaultOrigin());
  if (!ride.map) {
    ride.map = L.map('map', { zoomControl: false, attributionControl: true }).setView([ride.origin.la, ride.origin.lo], 13);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19, attribution: '© OpenStreetMap',
    }).addTo(ride.map);
    spawnCars();
    ride.moveTimer = setInterval(moveCars, 2600);
  }
  setTimeout(() => ride.map && ride.map.invalidateSize(), 120);
}

function setOrigin(o) {
  ride.origin = o;
  $('#rideFromLabel').textContent = o.name || 'موقعي الحالي';
  if (ride.map) {
    if (ride.meMarker) ride.meMarker.setLatLng([o.la, o.lo]);
    else ride.meMarker = L.marker([o.la, o.lo], { icon: PIN_ICON('me') }).addTo(ride.map);
    ride.map.setView([o.la, o.lo], 13);
  }
}

function useMyLocation() {
  if (!navigator.geolocation) return;
  $('#rideFromLabel').textContent = 'بحدد موقعك…';
  navigator.geolocation.getCurrentPosition(pos => {
    setOrigin({ la: pos.coords.latitude, lo: pos.coords.longitude, name: 'موقعي الحالي' });
    if (ride.map) {
      ride.map.setView([ride.origin.la, ride.origin.lo], 14);
      ride.cars.forEach(c => ride.map.removeLayer(c));
      ride.cars = []; spawnCars();
    }
  }, () => { setOrigin(defaultOrigin()); }, { timeout: 8000, maximumAge: 60000 });
}

function spawnCars() {
  const o = ride.origin;
  ride.cars = [];
  for (let i = 0; i < 7; i++) {
    const dLat = (Math.random() - 0.5) * 0.05;
    const dLo = (Math.random() - 0.5) * 0.06;
    const m = L.marker([o.la + dLat, o.lo + dLo], { icon: CAR_ICON() }).addTo(ride.map);
    ride.cars.push(m);
  }
  $('#carsCount').textContent = `${ride.cars.length} عربية قريبة (تجريبي)`;
}

function moveCars() {
  ride.cars.forEach(m => {
    const p = m.getLatLng();
    m.setLatLng([p.lat + (Math.random() - 0.5) * 0.0016, p.lng + (Math.random() - 0.5) * 0.0016]);
  });
}

function setRideDest(place) {
  ride.dest = place;
  $('#rideToLabel').textContent = place.kind === 'village' ? `${place.name} — ${place.cityName}` : place.name;
  $('#rideToLabel').classList.remove('placeholder');
  const o = ride.origin;
  if (ride.map) {
    if (ride.destMarker) ride.destMarker.setLatLng([place.la, place.lo]);
    else ride.destMarker = L.marker([place.la, place.lo], { icon: PIN_ICON('dest') }).addTo(ride.map);
    ride.map.fitBounds([[o.la, o.lo], [place.la, place.lo]], { padding: [34, 34] });
  }
  const km = Math.max(1, Math.round(hav(o, place) * 1.35));
  const mins = Math.max(6, Math.round(km / 0.45));
  $('#rideKm').textContent = `${fmt(km)} كم`;
  $('#rideMin').textContent = `${mins} دقيقة`;
  $('#rideFare').textContent = `${fmt(rideFareEstimate(km, mins))} ج`;
  $('#rideFareBox').hidden = false;
  $('#rideStatus').innerHTML = '';
  ride.status = 'ready';
}

function requestRide() {
  if (!ride.dest) { openPicker('rideTo'); return; }
  const km = Math.max(1, Math.round(hav(ride.origin, ride.dest) * 1.35));
  const mins = Math.max(6, Math.round(km / 0.45));
  const fare = rideFareEstimate(km, mins);
  ride.status = 'searching';
  $('#rideStatus').innerHTML = `
    <div class="ride-state">
      <div class="spinner"></div>
      <h3>بندور على سواق قريب…</h3>
      <p>ده عرض تجريبي، مفيش سواق حقيقي بيتواصل معاك.</p>
    </div>`;
  $('#requestBtn').disabled = true;
  clearTimeout(ride.searchTimer);
  ride.searchTimer = setTimeout(() => acceptRide(km, mins, fare), 2200);
}

function acceptRide(km, mins, fare) {
  const d = MOCK_DRIVERS[Math.floor(Math.random() * MOCK_DRIVERS.length)];
  const eta = 3 + Math.floor(Math.random() * 6);
  ride.driver = d; ride.eta = eta; ride.status = 'accepted';
  $('#requestBtn').disabled = false;
  renderAccepted(km, mins, fare);
  clearInterval(ride.etaTimer);
  ride.etaTimer = setInterval(() => {
    ride.eta = Math.max(0, ride.eta - 1);
    const el = $('#etaNum'); if (el) el.textContent = ride.eta;
    if (ride.eta === 0) { clearInterval(ride.etaTimer); renderArrived(); }
  }, 4000);
}

function renderAccepted(km, mins, fare) {
  const d = ride.driver;
  $('#rideStatus').innerHTML = `
    <div class="ride-state">
      <h3>السواق قبل الطلب</h3>
      <p style="margin-bottom:10px">عرض تجريبي — السواق ده وهمي.</p>
      <div class="driver">
        <div class="ava">${d.name.slice(0, 1)}</div>
        <div class="info">
          <b>${d.name} · ⭐ ${d.rating}</b>
          <small>${d.car} ${d.color} · ${d.trips} رحلة</small>
          <span class="plate">${d.plate}</span>
        </div>
        <div class="eta"><b><span id="etaNum">${ride.eta}</span> د</b><small>الوصول</small></div>
      </div>
      <div class="fare-split" style="margin-top:12px">
        <div><small>المسافة</small><b>${fmt(km)} كم</b></div>
        <div><small>الوقت</small><b>${mins} د</b></div>
        <div><small>الأجرة</small><b>${fmt(fare)} ج</b></div>
      </div>
      <div class="ride-actions">
        <button class="mini solid" id="callBtn">اتصل بالسواق (تجريبي)</button>
        <button class="mini ghost" id="cancelRide">إلغاء الطلب</button>
      </div>
    </div>`;
  $('#cancelRide').addEventListener('click', resetRide);
  $('#callBtn').addEventListener('click', () => {
    $('#callBtn').textContent = 'ده عرض تجريبي — مفيش رقم حقيقي';
  });
}

function renderArrived() {
  $('#rideStatus').innerHTML = `
    <div class="ride-state">
      <h3>العربية وصلت ✓</h3>
      <p>عرض تجريبي: هنا بتقدر تقيّم السواق وتشوف الفاتورة في التطبيق الحقيقي.</p>
      <div class="ride-actions"><button class="mini solid" id="doneRide">تم</button></div>
    </div>`;
  $('#doneRide').addEventListener('click', resetRide);
}

function resetRide() {
  clearTimeout(ride.searchTimer); clearInterval(ride.etaTimer);
  ride.status = 'idle'; ride.driver = null;
  $('#rideStatus').innerHTML = '';
  if (ride.destMarker && ride.map) { ride.map.removeLayer(ride.destMarker); ride.destMarker = null; }
  ride.dest = null;
  $('#rideToLabel').textContent = 'اختار الوجهة';
  $('#rideToLabel').classList.add('placeholder');
  $('#rideFareBox').hidden = true;
  if (ride.map && ride.origin) ride.map.setView([ride.origin.la, ride.origin.lo], 13);
}

/* ---------- boot ---------- */
(async function boot() {
  await loadData();
  renderChips(); renderStats(); syncFields(); wire();

  // deep link: ?from=EG16T007&to=EG01T003  or ?f=طنطا&t=القاهرة
  const p = new URLSearchParams(location.search);
  if (p.get('f')) state.from = findCityByName(p.get('f'));
  if (p.get('t')) state.to = findCityByName(p.get('t'));
  async function villageFromParam(str) {
    if (!str) return null;
    const [govCode, cityCode, idx] = str.split(':');
    const g = govOf(govCode); if (!g) return null;
    const city = g.cities.find(c => c.c === cityCode); if (!city) return null;
    const locs = await locsFor(govCode);
    const loc = (locs[cityCode] || [])[Number(idx)];
    return loc ? villagePlace(g, city, loc) : null;
  }
  const fv = await villageFromParam(p.get('fromv')); if (fv) state.from = fv;
  const tv = await villageFromParam(p.get('tov')); if (tv) state.to = tv;
  const fc = p.get('from'), tc = p.get('to');
  const find = code => { for (const g of state.govs) { const c = g.cities.find(x => x.c === code); if (c) return cityPlace(g, c); } return null; };
  if (fc) state.from = find(fc) || state.from;
  if (tc) state.to = find(tc) || state.to;
  if (p.get('ride')) {
    setTab('ride');
    const dcode = p.get('dest');
    if (dcode) {
      for (const g of state.govs) { const c = g.cities.find(x => x.c === dcode); if (c) { setRideDest(cityPlace(g, c)); break; } }
    }
    if (p.get('stage') === 'accepted' && ride.dest) {
      const km = Math.max(1, Math.round(hav(ride.origin, ride.dest) * 1.35));
      const mins = Math.max(6, Math.round(km / 0.45));
      acceptRide(km, mins, rideFareEstimate(km, mins));
    }
    if (p.get('stage') === 'searching') { requestRide(); }
  }
  const pick = p.get('pick');
  if (state.from && state.to) { syncFields(); showResult(); }
  else if (pick === 'from' || pick === 'to') { syncFields(); openPicker(pick); }
  else if (location.hash === '#fares') setTab('fares');
  else if (location.hash === '#about') setTab('about');

  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
