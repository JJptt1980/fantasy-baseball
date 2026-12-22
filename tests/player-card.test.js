// 測試 docs/advisor/js/player-card.js 的純函式（reasonOf、statLine、NICE）
// 不連網路、不碰 DOM，只測輸入→輸出
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reasonOf, statLine, NICE } from '../docs/advisor/js/player-card.js';

test('reasonOf 對有強項的球員回傳一句話', () => {
  const p = {
    z: { 'B:HR': 0.9, 'B:RBI': 0.8, 'B:AVG': 0.5 },
    notes: ['還在進步', '傷兵名單'],
  };
  const r = reasonOf(p);
  // 因為 topPct 依賴 zPct，我們無法預期確切數字，但可以檢查包含類別名稱
  assert.match(r, /全壘打/);
  assert.match(r, /打點/);
  assert.match(r, /還在進步/);
  assert.match(r, /注意：傷兵名單/);
});

test('reasonOf 對沒有強項的球員回傳「各類別都在平均附近」', () => {
  const p = { z: { 'B:AVG': 0.5, 'B:OPS': 0.5 }, notes: [] };
  const r = reasonOf(p);
  assert.match(r, /各類別都在平均附近/);
});

test('statLine 對打者回傳正確格式', () => {
  const p = {
    side: 'B',
    R: 80, HR: 20, RBI: 70, SB: 10,
    AVG: 0.280, OPS: 0.850,
  };
  const s = statLine(p);
  assert.equal(s, 'R 80｜HR 20｜RBI 70｜SB 10｜AVG .280｜OPS .850');
});

test('statLine 對投手回傳正確格式', () => {
  const p = {
    side: 'P',
    IP: 180, ER: 50, WH: 216, // WH = 安打+保送
    W: 12, SV: 0, HLD: 5, K: 200,
  };
  const s = statLine(p);
  // ERA = (50*9)/180 = 2.5
  // WHIP = 216/180 = 1.2
  assert.equal(s, '180 局｜W 12｜SV 0｜HLD 5｜K 200｜ERA 2.50｜WHIP 1.20');
});

test('statLine 對投手 IP=0 回傳 - 給 ERA/WHIP', () => {
  const p = {
    side: 'P',
    IP: 0, ER: 0, WH: 0,
    W: 0, SV: 0, HLD: 0, K: 0,
  };
  const s = statLine(p);
  assert.equal(s, '0 局｜W 0｜SV 0｜HLD 0｜K 0｜ERA -｜WHIP -');
});

test('NICE 對照表包含常見類別', () => {
  assert.equal(NICE['B:HR'], '全壘打');
  assert.equal(NICE['P:K'], '三振');
});
