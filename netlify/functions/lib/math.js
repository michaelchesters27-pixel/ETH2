function round(value, digits = 2) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  const factor = 10 ** digits;
  return Math.round(n * factor) / factor;
}

function clamp(value, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, n));
}

function ema(values, length) {
  const len = Math.max(1, Number(length || 1));
  const out = [];
  const multiplier = 2 / (len + 1);
  let prev = null;
  for (let i = 0; i < values.length; i += 1) {
    const value = Number(values[i]);
    if (!Number.isFinite(value)) {
      out.push(prev);
      continue;
    }
    if (prev == null) {
      prev = value;
    } else {
      prev = (value - prev) * multiplier + prev;
    }
    out.push(prev);
  }
  return out;
}

function sma(values, length) {
  const len = Math.max(1, Number(length || 1));
  const out = [];
  for (let i = 0; i < values.length; i += 1) {
    const start = Math.max(0, i - len + 1);
    const slice = values.slice(start, i + 1).map(Number).filter(Number.isFinite);
    out.push(slice.length ? slice.reduce((a, b) => a + b, 0) / slice.length : null);
  }
  return out;
}

function atr(candles, length = 14) {
  const trs = [];
  for (let i = 0; i < candles.length; i += 1) {
    const c = candles[i];
    const prev = candles[i - 1];
    if (!c) {
      trs.push(null);
      continue;
    }
    const high = Number(c.high);
    const low = Number(c.low);
    const prevClose = prev ? Number(prev.close) : Number(c.close);
    if (![high, low, prevClose].every(Number.isFinite)) {
      trs.push(null);
      continue;
    }
    trs.push(Math.max(high - low, Math.abs(high - prevClose), Math.abs(low - prevClose)));
  }
  return sma(trs, length);
}

function highest(candles, key = 'high') {
  const nums = (candles || []).map((c) => Number(c[key])).filter(Number.isFinite);
  return nums.length ? Math.max(...nums) : null;
}

function lowest(candles, key = 'low') {
  const nums = (candles || []).map((c) => Number(c[key])).filter(Number.isFinite);
  return nums.length ? Math.min(...nums) : null;
}

function median(values) {
  const nums = values.map(Number).filter(Number.isFinite).sort((a, b) => a - b);
  if (!nums.length) return null;
  const mid = Math.floor(nums.length / 2);
  return nums.length % 2 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2;
}

module.exports = { round, clamp, ema, sma, atr, highest, lowest, median };
