// 資料時間：記下每個外部資料來源（mlb、yahoo）目前畫面上用的是幾點的資料、是不是抓不到才用舊的。
// 規則：資料來源失敗時不能空白，要退回上一份，並在畫面上寫「資料來源暫時無法使用、目前是幾點的資料」。
const times = {};

// info：{ at: 毫秒時間, stale: 是否因為抓不到才用舊資料, bundled: 用 App 內建檔（年份）, login: Yahoo 要重新登入 }
export function noteSource(src, info) {
  times[src] = { ...info };
  globalThis.dispatchEvent?.(new CustomEvent('datatime:change', { detail: { src } }));
}
export const sourceInfo = (src) => times[src] ?? null;
export const resetSources = () => { for (const k of Object.keys(times)) delete times[k]; };

const two = (n) => String(n).padStart(2, '0');
function when(at, now, { minutes = true } = {}) {
  const d = new Date(at);
  const n = new Date(now);
  const day = d.toDateString() === n.toDateString() ? '' : `${d.getMonth() + 1}月${d.getDate()}日 `;
  return `${day}${d.getHours()}點${minutes ? `${two(d.getMinutes())}分` : ''}`;
}

// 給畫面顯示的一句話；沒有資訊時回空字串
export function dataTimeText(info, now = Date.now()) {
  if (!info) return '';
  const tail = info.login ? '（請重新登入 Yahoo）' : '';
  if (info.bundled) return `資料來源暫時無法使用，目前是 App 內建的 ${info.bundled} 球季資料${tail}`;
  if (!info.at) return '';
  if (info.stale) return `資料來源暫時無法使用，目前是 ${when(info.at, now, { minutes: false })}的資料${tail}`;
  return `資料時間 ${when(info.at, now)}`;
}
