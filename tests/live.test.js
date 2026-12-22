import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { resetSources } from '../docs/advisor/js/datatime.js';
import { addDays, resolveRoster, track, gameStatus } from '../docs/advisor/js/live.js';

const realFetch = globalThis.fetch;

beforeEach(() => {
  resetSources();
  globalThis.fetch = realFetch;
});

// 建立模擬 MLB stats / schedule / boxscore 回應的輔助函式
function mockMlbFetch(routes) {
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(url);
    for (const [match, body] of routes) {
      if (typeof match === 'string' ? url.includes(match) : match.test(url)) {
        if (body instanceof Error) throw body;
        if (typeof body === 'number') return { ok: false, status: body, json: async () => ({}) };
        return { ok: true, json: async () => (typeof body === 'function' ? body(url) : body) };
      }
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  };
  return calls;
}

const statsBody = (splits = []) => ({ stats: [{ splits }] });
const hitSplit = (id, stat) => ({ player: { id }, stat });
const pitSplit = (id, stat) => ({ player: { id }, stat });
const gameObj = (gamePk, home, away, status, extra = {}) => ({
  gamePk,
  status,
  teams: { home: { team: { name: home } }, away: { team: { name: away } } },
  ...extra,
});

test('addDays：正負天數與跨月跨年', () => {
  assert.equal(addDays('2026-05-04', 0), '2026-05-04');
  assert.equal(addDays('2026-05-04', 6), '2026-05-10');
  assert.equal(addDays('2026-03-31', 1), '2026-04-01');
  assert.equal(addDays('2026-01-01', -1), '2025-12-31');
});

test('gameStatus：無比賽、延賽、結束、進行中、開打時間', () => {
  assert.equal(gameStatus(null), '今天沒比賽');
  assert.equal(gameStatus({ status: { detailedState: 'Postponed', abstractGameState: 'Preview' } }), '延賽');
  assert.equal(gameStatus({ status: { abstractGameState: 'Final' } }), '比賽結束');
  assert.equal(gameStatus({ status: { abstractGameState: 'Live' }, linescore: { isTopInning: true, currentInning: 5 } }), '上5局');
  assert.equal(gameStatus({ status: { abstractGameState: 'Live' }, linescore: { isTopInning: false, currentInning: 9 } }), '下9局');

  const gameDate = '2026-05-06T23:05:00Z';
  const dt = new Date(gameDate);
  const hhmm = `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`;
  assert.equal(gameStatus({ status: { abstractGameState: 'Preview' }, gameDate }), `${hhmm} 開打`);
});

test('resolveRoster：名字對應、先發狀態、二刀流過濾、同名消歧義', () => {
  const seasonMaps = {
    hit: new Map([
      [660271, { id: 660271, name: 'Shohei Ohtani', pos: 'DH', team: 'Los Angeles Dodgers', stat: { plateAppearances: 600 } }],
      [6602710, { id: 6602710, name: 'Shohei Ohtani', pos: 'P', team: 'Los Angeles Dodgers', stat: { plateAppearances: 10 } }],
      [571970, { id: 571970, name: 'Max Muncy', pos: '3B', team: 'Los Angeles Dodgers', stat: { plateAppearances: 450 } }],
      [691777, { id: 691777, name: 'Max Muncy', pos: 'SS', team: 'Athletics', stat: { plateAppearances: 120 } }],
      [673357, { id: 673357, name: 'Julio Rodríguez', pos: 'OF', team: 'Seattle Mariners', stat: { plateAppearances: 550 } }],
    ]),
    pit: new Map([
      [660271, { id: 660271, name: 'Shohei Ohtani', pos: 'P', team: 'Los Angeles Dodgers', stat: { _ip: 120 } }],
      [543037, { id: 543037, name: 'Gerrit Cole', pos: 'P', team: 'New York Yankees', stat: { _ip: 180 } }],
    ]),
  };

  const res = resolveRoster([
    { name: 'Shohei Ohtani (Batter)', side: 'B', slot: 'Util' },
    { name: 'Julio Rodriguez', side: 'B', slot: 'BN' },
    { name: 'Max Muncy', side: 'B', slot: '3B', game: 'https://sports.yahoo.com/mlb/athletics-at-seattle-mariners/' },
    { name: 'Max Muncy', side: 'B', slot: 'IF' },
    { name: 'Gerrit Cole', side: 'P', slot: 'IL+' },
    { name: 'Unknown Player', side: 'B', slot: 'OF' },
  ], seasonMaps);

  assert.deepEqual(res.map((r) => ({ id: r.id, team: r.team, active: r.active })), [
    { id: 660271, team: 'Los Angeles Dodgers', active: true },
    { id: 673357, team: 'Seattle Mariners', active: false },
    { id: 691777, team: 'Athletics', active: true },
    { id: 571970, team: 'Los Angeles Dodgers', active: true },
    { id: 543037, team: 'New York Yankees', active: false },
    { id: null, team: null, active: true },
  ]);
});

test('track：本週逐日累積（只算先發）＋今日即時 boxscore ＋剩餘預估', async () => {
  // 使用獨立日期避免與其他測試共用 module cache
  const week = { start: '2026-05-04', end: '2026-05-06' };
  const now = '2026-05-05';

  const meRoster = (activeBat, activePit) => [
    { name: 'Bat A', side: 'B', slot: activeBat ? 'OF' : 'BN', id: 101, team: 'Team A', active: activeBat },
    { name: 'Pit A', side: 'P', slot: activePit ? 'SP' : 'BN', id: 201, team: 'Team A', active: activePit },
  ];
  const oppRoster = () => [
    { name: 'Bat B', side: 'B', slot: 'OF', id: 102, team: 'Team B', active: true },
    { name: 'Pit B', side: 'P', slot: 'SP', id: 202, team: 'Team B', active: true },
  ];
  // 05-04 時 Pit A 在 BN 不應計入；05-05 時兩人都先發
  const rosterAt = async (d) => ({
    me: d === '2026-05-04' ? meRoster(true, false) : meRoster(true, true),
    opp: oppRoster(),
  });

  const calls = mockMlbFetch([
    // 05-04 逐日數據
    ['group=hitting&startDate=2026-05-04&endDate=2026-05-04', statsBody([
      hitSplit(101, { atBats: 4, plateAppearances: 4, hits: 2, runs: 1, homeRuns: 1, rbi: 2, stolenBases: 0, baseOnBalls: 0, strikeOuts: 1, ops: '1.500' }),
      hitSplit(102, { atBats: 4, plateAppearances: 4, hits: 1, runs: 0, homeRuns: 0, rbi: 0, stolenBases: 0, baseOnBalls: 0, strikeOuts: 2, ops: '0.500' }),
    ])],
    ['group=pitching&startDate=2026-05-04&endDate=2026-05-04', statsBody([
      pitSplit(201, { gamesPlayed: 1, gamesStarted: 1, inningsPitched: '6.0', wins: 1, losses: 0, saves: 0, holds: 0, baseOnBalls: 1, strikeOuts: 7, earnedRuns: 0, hits: 2 }),
      pitSplit(202, { gamesPlayed: 1, gamesStarted: 1, inningsPitched: '6.0', wins: 0, losses: 1, saves: 0, holds: 0, baseOnBalls: 2, strikeOuts: 4, earnedRuns: 3, hits: 6 }),
    ])],
    // 近 14 天數據 (2026-04-21 ~ 2026-05-04)
    ['group=hitting&startDate=2026-04-21&endDate=2026-05-04', statsBody([
      hitSplit(101, { atBats: 40, plateAppearances: 44, hits: 12, runs: 8, homeRuns: 2, rbi: 8, stolenBases: 2, baseOnBalls: 4, strikeOuts: 8, ops: '0.900' }),
      hitSplit(102, { atBats: 40, plateAppearances: 40, hits: 8, runs: 4, homeRuns: 0, rbi: 4, stolenBases: 0, baseOnBalls: 0, strikeOuts: 12, ops: '0.500' }),
    ])],
    ['group=pitching&startDate=2026-04-21&endDate=2026-05-04', statsBody([
      pitSplit(201, { gamesPlayed: 2, gamesStarted: 2, inningsPitched: '12.0', wins: 1, losses: 0, saves: 0, holds: 0, baseOnBalls: 2, strikeOuts: 14, earnedRuns: 2, hits: 8 }),
      pitSplit(202, { gamesPlayed: 2, gamesStarted: 2, inningsPitched: '10.0', wins: 0, losses: 1, saves: 0, holds: 0, baseOnBalls: 4, strikeOuts: 8, earnedRuns: 5, hits: 10 }),
    ])],
    // 近 14 天賽程（各 10 場）
    ['schedule?sportId=1&startDate=2026-04-21&endDate=2026-05-04', {
      dates: Array.from({ length: 10 }, (_, i) => ({
        date: addDays('2026-04-21', i),
        games: [gameObj(9000 + i, 'Team A', 'Team B', { abstractGameState: 'Final' })],
      })),
    }],
    // 今天 05-05 賽程：Team A 進行中，Team B 是另一場 Preview（不該抓 boxscore）
    ['schedule?sportId=1&startDate=2026-05-05&endDate=2026-05-05', {
      dates: [{
        date: '2026-05-05',
        games: [
          gameObj(1001, 'Team A', 'Team C', { abstractGameState: 'Live' }, { linescore: { isTopInning: false, currentInning: 6 } }),
          gameObj(1002, 'Team B', 'Team D', { abstractGameState: 'Preview' }, { gameDate: '2026-05-05T23:10:00Z' }),
        ],
      }],
    }],
    // 剩餘 05-06 賽程：兩隊各 1 場
    ['schedule?sportId=1&startDate=2026-05-06&endDate=2026-05-06', {
      dates: [{
        date: '2026-05-06',
        games: [gameObj(1003, 'Team A', 'Team B', { abstractGameState: 'Preview' })],
      }],
    }],
    // 今日 1001 boxscore（故意不給 ops，驗證 OBP + SLG 反推；Pit A 投滿 6 局 2 自責分 = 1 QS）
    ['game/1001/boxscore', {
      teams: {
        home: {
          players: {
            ID101: { stats: { batting: { atBats: 2, plateAppearances: 3, hits: 1, runs: 1, homeRuns: 0, rbi: 0, stolenBases: 1, baseOnBalls: 1, hitByPitch: 0, sacFlies: 0, totalBases: 2, strikeOuts: 0, summary: '1-2, BB, SB' } } },
            ID201: { stats: { pitching: { gamesPlayed: 1, gamesStarted: 1, inningsPitched: '6.0', wins: 0, losses: 0, saves: 0, holds: 0, baseOnBalls: 1, strikeOuts: 6, earnedRuns: 2, hits: 4, summary: '6.0 IP, 2 ER' } } },
          },
        },
        away: { players: {} },
      },
    }],
  ]);

  const res = await track({ now, week, rosterAt });

  assert.equal(res.live, true);
  assert.equal(res.daysLeft, 1);
  // Preview 場次 1002 不應呼叫 boxscore
  assert.ok(!calls.some((u) => u.includes('1002/boxscore')));

  const catMap = Object.fromEntries(res.cats.map((c) => [c.cat, c]));
  // Bat A: 05-04 (2H, 1R, 1HR, 1SB=0) + 05-05 (1H, 1R, 1SB, 1BB) = 3H, 2R, 1HR, 1SB, 1BB, 1K, 6AB, 7PA
  assert.equal(catMap['B:H'].me, 3);
  assert.equal(catMap['B:R'].me, 2);
  assert.equal(catMap['B:SB'].me, 1);
  assert.equal(catMap['B:AVG'].me, 0.5);
  assert.equal(catMap['B:AVG'].now, 'win');
  // 05-05 Bat A: OBP = (1+1)/3 = 2/3, SLG = 2/2 = 1 => OPS = 5/3
  // 加權 OPS = (4*1.5 + 3*(5/3)) / 7 = 11 / 7
  assert.ok(Math.abs(catMap['B:OPS'].me - 11 / 7) < 1e-9);

  // Pit A: 05-04 在 BN 不算！只算 05-05 的 6.0 IP, 2 ER, 6 K, 1 QS
  assert.equal(catMap['P:K'].me, 6);
  assert.equal(catMap['P:QS'].me, 1);
  assert.equal(catMap['P:ERA'].me, 3);

  // Pit B: 05-04 6.0 IP, 3 ER, 4 K, 1 L, 1 QS；今天 Preview 還沒打，不計入 cur
  assert.equal(catMap['P:K'].opp, 4);
  assert.equal(catMap['P:L'].opp, 1);
  assert.equal(catMap['P:L'].me, 0);
  // P:L 越低越好：me=0 < opp=1 => win
  assert.equal(catMap['P:L'].now, 'win');
  // 剩餘場數：Team A 只有 05-06 (1 場)，Team B 有今天 Preview (1) + 05-06 (1) = 2 場
  assert.equal(res.me[0].left, 1);
  assert.equal(res.opp[0].left, 2);
  assert.ok(catMap['B:H'].meProj > catMap['B:H'].me);
  assert.ok(catMap['B:H'].prob > 0 && catMap['B:H'].prob < 1);
  assert.equal(res.nowTally.win + (res.nowTally.loss ?? 0) + (res.nowTally.tie ?? 0) + (res.nowTally.na ?? 0), 18);
  assert.equal(res.projTally.win + res.projTally.loss + res.projTally.tie, 18);
});

test('track：零局數時 ERA/WHIP 為 na 且機率 0.5；低優類別與週末結束勝負', async () => {
  const week = { start: '2026-06-01', end: '2026-06-01' };
  const now = '2026-06-01';

  const rosterAt = async () => ({
    me: [
      { name: 'Bat 1', side: 'B', slot: 'OF', id: 301, team: 'Team X', active: true },
      { name: 'Pit 1', side: 'P', slot: 'SP', id: 401, team: 'Team X', active: true },
    ],
    opp: [
      { name: 'Bat 2', side: 'B', slot: 'OF', id: 302, team: 'Team Y', active: true },
    ],
  });

  mockMlbFetch([
    ['group=hitting&startDate=2026-05-18&endDate=2026-05-31', statsBody([])],
    ['group=pitching&startDate=2026-05-18&endDate=2026-05-31', statsBody([])],
    ['schedule?sportId=1&startDate=2026-05-18&endDate=2026-05-31', { dates: [] }],
    ['schedule?sportId=1&startDate=2026-06-01&endDate=2026-06-01', {
      dates: [{
        date: '2026-06-01',
        games: [gameObj(2001, 'Team X', 'Team Y', { abstractGameState: 'Final' })],
      }],
    }],
    ['game/2001/boxscore', {
      teams: {
        home: {
          players: {
            ID301: { stats: { batting: { atBats: 4, plateAppearances: 4, hits: 1, runs: 0, homeRuns: 0, rbi: 0, stolenBases: 0, baseOnBalls: 0, strikeOuts: 1, ops: '0.500' } } },
            // 5.2 IP 不足 6 局 => QS = 0
            ID401: { stats: { pitching: { gamesPlayed: 1, gamesStarted: 1, inningsPitched: '5.2', wins: 0, losses: 0, saves: 0, holds: 0, baseOnBalls: 0, strikeOuts: 5, earnedRuns: 0, hits: 3 } } },
          },
        },
        away: {
          players: {
            ID302: { stats: { batting: { atBats: 4, plateAppearances: 4, hits: 1, runs: 0, homeRuns: 0, rbi: 0, stolenBases: 0, baseOnBalls: 0, strikeOuts: 3, ops: '0.500' } } },
          },
        },
      },
    }],
  ]);

  const res = await track({ now, week, rosterAt, past: true });
  const catMap = Object.fromEntries(res.cats.map((c) => [c.cat, c]));

  assert.equal(res.live, false);
  // 註：live.js 原程式在 now >= week.end && allDone 時 Math.round(0.002 - 0.5) 會產生 -0
  assert.ok(Object.is(res.daysLeft, -0));

  // 對手無投手（IP = 0）=> P:ERA、P:WHIP 為 NaN => now: 'na', prob: 0.5
  assert.ok(Number.isNaN(catMap['P:ERA'].opp));
  assert.equal(catMap['P:ERA'].now, 'na');
  assert.equal(catMap['P:ERA'].prob, 0.5);
  assert.equal(catMap['P:WHIP'].now, 'na');

  // B:K 越少越好：me=1 < opp=3 => win，且週末結束勝負已定 prob 趨近 1
  assert.equal(catMap['B:K'].now, 'win');
  assert.ok(catMap['B:K'].prob > 0.99);

  // 同分（B:H 都是 1）=> tie, prob === 0.5
  assert.equal(catMap['B:H'].now, 'tie');
  assert.equal(catMap['B:H'].prob, 0.5);

  // Pit 1 投 5.2 IP => QS = 0
  assert.equal(catMap['P:QS'].me, 0);
});

test('track：MLB API 回應失敗時應拋出錯誤', async () => {
  mockMlbFetch([[/statsapi\.mlb\.com/, 500]]);
  await assert.rejects(
    () => track({
      now: '2026-07-01',
      week: { start: '2026-07-01', end: '2026-07-07' },
      rosterAt: async () => ({ me: [], opp: [] }),
    }),
    /MLB 數據讀取失敗（500）/,
  );
});
