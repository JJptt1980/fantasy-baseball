// MLB 官方公開數據（statsapi.mlb.com，允許跨網域、免登入）
// 備援：抓不到時退回手機裡任何一份舊快取（不管哪天抓的）；連舊快取都沒有，就用 App 內建的 data/weekly-<年>.json 加總。
// 用的是哪一份、幾點的資料，記在 datatime.js（畫面上的「資料時間」小標籤會顯示）。
import { noteSource } from './datatime.js';
const BASE = 'https://statsapi.mlb.com/api/v1/stats';
const HIT_FIELDS = 'age,gamesPlayed,atBats,plateAppearances,runs,hits,homeRuns,rbi,stolenBases,baseOnBalls,strikeOuts,ops';
const PIT_FIELDS = 'age,gamesPlayed,gamesStarted,inningsPitched,wins,losses,saves,holds,baseOnBalls,strikeOuts,earnedRuns,hits';
const CACHE_VER = 'v1';

function url(group, extra) {
  const fields = `stats,splits,player,id,fullName,position,abbreviation,team,name,stat,${group === 'hitting' ? HIT_FIELDS : PIT_FIELDS}`;
  return `${BASE}?sportId=1&limit=3000&playerPool=ALL&group=${group}&${extra}&fields=${fields}`;
}

export function ipToFloat(s) {
  const [whole, frac] = String(s ?? '0').split('.');
  return Number(whole || 0) + (frac ? Number(frac) / 3 : 0);
}

// 季中轉隊會有多筆 → 合併
function merge(splits) {
  const out = new Map();
  for (const s of splits ?? []) {
    const id = s.player.id;
    const st = { ...s.stat };
    if ('inningsPitched' in st) st._ip = ipToFloat(st.inningsPitched);
    const prev = out.get(id);
    if (prev) {
      for (const [k, v] of Object.entries(st)) {
        if (typeof v === 'number' && k !== 'age') prev.stat[k] = (prev.stat[k] ?? 0) + v;
      }
      continue;
    }
    out.set(id, { id, name: s.player.fullName, pos: s.position?.abbreviation ?? '', team: s.team?.name ?? '', stat: st });
  }
  return out;
}

function cacheGet(key) {
  try {
    const v = JSON.parse(localStorage.getItem(key));
    return v && v.ver === CACHE_VER ? v : null;
  } catch {
    return null;
  }
}
function cacheSet(key, data) {
  try {
    localStorage.setItem(key, JSON.stringify({ ver: CACHE_VER, at: Date.now(), data }));
  } catch { /* 空間不足就不快取 */ }
}

async function getJson(u) {
  const r = await fetch(u);
  if (!r.ok) throw new Error(`MLB 數據讀取失敗（${r.status}）`);
  return r.json();
}

// 抓的頻率：一天最多一次（同一天內一律用手機裡存好的，不重抓）
const sameDay = (t) => t && new Date(t).toDateString() === new Date().toDateString();

// 最近一次真的去 MLB 抓整季數據的時間（給畫面顯示用）
export function lastFetched(season) {
  return cacheGet(`mlb.season.${season}`)?.at ?? null;
}

// App 內建的逐週數據（目前有 2026）→ 加總成跟 MLB API 一樣的 splits；沒有這一年就回 null
const bundledCache = new Map();
function bundledWeekly(year) {
  if (!bundledCache.has(year)) {
    bundledCache.set(year, fetch(`data/weekly-${year}.json`).then((r) => (r.ok ? r.json() : null)).catch(() => null));
  }
  return bundledCache.get(year);
}
const outsToIp = (o) => `${Math.floor(o / 3)}.${o % 3}`;
// start／end（YYYY-MM-DD）有給就只加總跟這段日期重疊的週
export function weeklyToSplits(wk, start, end) {
  const use = wk.weeks.map((w) => (!start || (w.end >= start && w.start <= end)));
  const hit = [];
  const pit = [];
  for (const [key, p] of Object.entries(wk.players)) {
    const side = key[0];
    const id = Number(key.slice(1));
    const rows = p.w.filter((r, i) => use[i] && Array.isArray(r));
    if (!rows.length) continue;
    const sum = (i) => rows.reduce((t, r) => t + (r[i] ?? 0), 0);
    const base = { player: { id, fullName: p.n }, position: { abbreviation: p.pos }, team: { name: '' } };
    if (side === 'B') {
      const pa = sum(1);
      const ops = pa ? rows.reduce((t, r) => t + r[9] * r[1], 0) / pa / 1000 : 0;
      hit.push({ ...base, stat: { gamesPlayed: rows.length * 6, atBats: sum(0), plateAppearances: pa, hits: sum(2), runs: sum(3), homeRuns: sum(4), rbi: sum(5), stolenBases: sum(6), baseOnBalls: sum(7), strikeOuts: sum(8), ops: ops.toFixed(3) } });
    } else {
      pit.push({ ...base, stat: { gamesPlayed: rows.length * 3, gamesStarted: sum(9), inningsPitched: outsToIp(sum(0)), wins: sum(1), losses: sum(2), saves: sum(3), holds: sum(4), baseOnBalls: sum(5), strikeOuts: sum(6), earnedRuns: sum(7), hits: sum(8) } });
    }
  }
  return { hit, pit };
}

// 先用快取、要抓就抓；抓失敗 → 舊快取 → App 內建檔 → 都沒有才丟錯
async function withFallback(key, c, fetchNew, bundled) {
  try {
    const data = await fetchNew();
    cacheSet(key, data);
    noteSource('mlb', { at: Date.now(), stale: false });
    return data;
  } catch (e) {
    if (c) { noteSource('mlb', { at: c.at, stale: true }); return c.data; }
    const b = await bundled();
    if (b) { noteSource('mlb', { bundled: b.year, stale: true }); return b.data; }
    throw e;
  }
}

// 整季數據：已結束的球季抓一次就永久存著；進行中的球季一天最多抓一次
export async function seasonStats(season) {
  const key = `mlb.season.${season}`;
  const c = cacheGet(key);
  const finished = season < new Date().getFullYear() || new Date().getMonth() >= 10;
  if (c && (finished || sameDay(c.at))) { noteSource('mlb', { at: c.at, stale: false }); return c.data; }
  return withFallback(key, c, async () => {
    const [h, p] = await Promise.all([
      getJson(url('hitting', `stats=season&season=${season}`)),
      getJson(url('pitching', `stats=season&season=${season}`)),
    ]);
    return { hit: h.stats?.[0]?.splits ?? [], pit: p.stats?.[0]?.splits ?? [] };
  }, async () => {
    const wk = await bundledWeekly(season);
    return wk ? { year: season, data: weeklyToSplits(wk) } : null;
  });
}

// 一段日期內的數據（近況用），YYYY-MM-DD
export async function rangeStats(start, end) {
  const key = `mlb.range.${start}.${end}`;
  let c = cacheGet(key);
  if (c && sameDay(c.at)) { noteSource('mlb', { at: c.at, stale: false }); return c.data; }
  // 日期不同的舊近況也比沒有好：找最近一次存的 mlb.range.*
  if (!c) c = latestRange();
  return withFallback(key, c, async () => {
    const extra = `stats=byDateRange&startDate=${start}&endDate=${end}&season=${start.slice(0, 4)}`;
    const [h, p] = await Promise.all([getJson(url('hitting', extra)), getJson(url('pitching', extra))]);
    return { hit: h.stats?.[0]?.splits ?? [], pit: p.stats?.[0]?.splits ?? [] };
  }, async () => {
    const year = Number(start.slice(0, 4));
    const wk = await bundledWeekly(year);
    return wk ? { year, data: weeklyToSplits(wk, start, end) } : null;
  });
}

function latestRange() {
  let best = null;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k?.startsWith('mlb.range.')) continue;
      const v = cacheGet(k);
      if (v && (!best || v.at > best.at)) best = v;
    }
  } catch { /* 讀不到就算了 */ }
  return best;
}

export function toMaps(data) {
  return { hit: merge(data.hit), pit: merge(data.pit) };
}
