// 資料來源備援：抓不到時退回舊快取／內建檔，並回報是幾點的資料
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

// 假的 localStorage（測試環境沒有）
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
  key: (i) => [...store.keys()][i] ?? null,
  get length() { return store.size; },
};

const { dataTimeText, sourceInfo, resetSources } = await import('../docs/advisor/js/datatime.js');
const mlb = await import('../docs/advisor/js/mlb.js');
const Y = await import('../docs/advisor/js/yahoo-source.js');

const realFetch = globalThis.fetch;
const offline = () => { globalThis.fetch = async () => { throw new TypeError('fetch failed'); }; };
const online = (body) => { globalThis.fetch = async () => ({ ok: true, json: async () => body }); };
const split = (id) => ({ player: { id, fullName: `P${id}` }, position: { abbreviation: 'SS' }, team: { name: 'T' }, stat: { hits: 1 } });

beforeEach(() => { store.clear(); resetSources(); globalThis.fetch = realFetch; });

test('MLB：抓不到時退回舊快取（不管哪天存的），並標成舊資料、記下時間', async () => {
  const at = Date.now() - 3 * 86400e3; // 三天前存的
  // 用近況（整季數據在 11、12 月會當成「球季已結束、永久有效」，不會重抓）
  store.set('mlb.range.2099-05-01.2099-05-14', JSON.stringify({ ver: 'v1', at, data: { hit: [split(1)], pit: [] } }));
  offline();
  const d = await mlb.rangeStats('2099-05-01', '2099-05-14');
  assert.equal(d.hit[0].player.id, 1);
  assert.deepEqual(sourceInfo('mlb'), { at, stale: true });
  assert.match(dataTimeText(sourceInfo('mlb')), /^資料來源暫時無法使用，目前是 \d+月\d+日 \d+點的資料$/);
});

test('MLB：抓得到時存新快取、標成新資料', async () => {
  online({ stats: [{ splits: [split(2)] }] });
  const d = await mlb.rangeStats('2099-05-01', '2099-05-14');
  assert.equal(d.hit[0].player.id, 2);
  assert.equal(sourceInfo('mlb').stale, false);
  assert.ok(store.has('mlb.range.2099-05-01.2099-05-14'));
  assert.match(dataTimeText(sourceInfo('mlb')), /^資料時間 \d+點\d\d分$/);
});

test('MLB 近況：日期不同的舊近況也能當備援', async () => {
  const at = Date.now() - 86400e3;
  store.set('mlb.range.2099-04-01.2099-04-14', JSON.stringify({ ver: 'v1', at, data: { hit: [split(3)], pit: [] } }));
  offline();
  const d = await mlb.rangeStats('2099-05-01', '2099-05-14');
  assert.equal(d.hit[0].player.id, 3);
  assert.equal(sourceInfo('mlb').stale, true);
});

test('MLB：沒有快取也沒有內建檔時照樣丟錯（不會假裝有資料）', async () => {
  offline();
  await assert.rejects(() => mlb.rangeStats('2099-05-01', '2099-05-14'));
});

test('內建逐週檔加總成整季數據', () => {
  const wk = {
    weeks: [{ start: '2099-04-01', end: '2099-04-07' }, { start: '2099-04-08', end: '2099-04-14' }],
    players: {
      B1: { n: 'A', pos: 'SS', w: [[4, 5, 2, 1, 1, 2, 0, 1, 1, 1000], [4, 5, 1, 0, 0, 0, 1, 0, 2, 500]] },
      P2: { n: 'B', pos: 'P', w: [[18, 1, 0, 0, 0, 2, 7, 2, 5, 1], 0] },
    },
  };
  const all = mlb.weeklyToSplits(wk);
  assert.equal(all.hit[0].stat.hits, 3);
  assert.equal(all.hit[0].stat.ops, '0.750');
  assert.equal(all.pit[0].stat.inningsPitched, '6.0');
  const late = mlb.weeklyToSplits(wk, '2099-04-10', '2099-04-14');
  assert.equal(late.hit[0].stat.hits, 1);
  assert.equal(late.pit.length, 0);
});

test('Yahoo：讀成功就存一份；之後失敗回傳上一份並標舊資料', async () => {
  const a = await Y.cached('test', async () => ({ v: 1 }));
  assert.deepEqual(a, { v: 1 });
  assert.equal(sourceInfo('yahoo').stale, false);
  const b = await Y.cached('test', async () => { throw new Error('Yahoo 回應錯誤（999）'); });
  assert.deepEqual(b, { v: 1 });
  assert.equal(sourceInfo('yahoo').stale, true);
  assert.equal(sourceInfo('yahoo').login, false);
});

test('Yahoo：要重新登入時也回傳上一份，但標示要登入；沒有上一份就照樣丟錯', async () => {
  await Y.cached('lg', async () => ['x']);
  const r = await Y.cached('lg', async () => { throw new Y.LoginNeeded('請先登入 Yahoo'); });
  assert.deepEqual(r, ['x']);
  assert.equal(sourceInfo('yahoo').login, true);
  assert.match(dataTimeText(sourceInfo('yahoo')), /請重新登入 Yahoo/);
  await assert.rejects(() => Y.cached('none', async () => { throw new Y.LoginNeeded('x'); }), Y.LoginNeeded);
});

test('資料時間文字：昨天的資料要寫日期；內建檔寫年份', () => {
  const now = new Date(2099, 4, 2, 10, 0).getTime();
  assert.equal(dataTimeText({ at: new Date(2099, 4, 2, 9, 5).getTime(), stale: false }, now), '資料時間 9點05分');
  assert.equal(dataTimeText({ at: new Date(2099, 4, 1, 21, 30).getTime(), stale: true }, now), '資料來源暫時無法使用，目前是 5月1日 21點的資料');
  assert.equal(dataTimeText({ bundled: 2026, stale: true }, now), '資料來源暫時無法使用，目前是 App 內建的 2026 球季資料');
  assert.equal(dataTimeText(null), '');
});
