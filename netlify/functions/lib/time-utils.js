const { DateTime } = require('luxon');

const APP_TZ = process.env.APP_TIMEZONE || 'Europe/London';

function nowLocal() {
  return DateTime.now().setZone(APP_TZ);
}

function parseTimeToMinutes(text) {
  const [h, m] = String(text || '00:00').split(':').map((v) => Number(v || 0));
  return h * 60 + m;
}

function insideWindow(local, startText, endText) {
  const minutes = local.hour * 60 + local.minute;
  const start = parseTimeToMinutes(startText);
  const end = parseTimeToMinutes(endText);
  if (start <= end) return minutes >= start && minutes < end;
  return minutes >= start || minutes < end;
}

function timeframeMinutes(tf) {
  const s = String(tf || '').toLowerCase();
  if (s === 'm15' || s === '15m' || s === '15min') return 15;
  if (s === 'h1' || s === '1h' || s === '60min') return 60;
  if (s === 'h4' || s === '4h' || s === '240min') return 240;
  if (s.endsWith('min')) return Number(s.replace('min', '')) || 15;
  if (s.endsWith('m')) return Number(s.replace('m', '')) || 15;
  if (s.endsWith('h')) return (Number(s.replace('h', '')) || 1) * 60;
  return 15;
}

function closedCandles(candles, timeframe, local = nowLocal()) {
  const minutes = timeframeMinutes(timeframe);
  const cutoff = local.toUTC().toMillis();
  return (candles || []).filter((c) => {
    const start = DateTime.fromISO(c.time, { zone: 'utc' }).toMillis();
    return Number.isFinite(start) && start + minutes * 60 * 1000 <= cutoff;
  });
}

function todayRangeUtc(local = nowLocal()) {
  return {
    start: local.startOf('day').toUTC().toISO(),
    end: local.endOf('day').toUTC().toISO(),
  };
}

function localDateKey(iso) {
  return DateTime.fromISO(iso, { zone: 'utc' }).setZone(APP_TZ).toISODate();
}

function toLocal(iso) {
  return DateTime.fromISO(iso, { zone: 'utc' }).setZone(APP_TZ);
}

function toUtcIso(localDateTime) {
  return localDateTime.toUTC().toISO();
}

module.exports = {
  APP_TZ,
  nowLocal,
  parseTimeToMinutes,
  insideWindow,
  timeframeMinutes,
  closedCandles,
  todayRangeUtc,
  localDateKey,
  toLocal,
  toUtcIso,
};
