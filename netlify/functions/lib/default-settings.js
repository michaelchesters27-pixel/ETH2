const DEFAULT_SETTINGS = {
  asset: 'ETH/USD',
  pair: 'ETHUSD',
  symbol: 'ETH/USD',

  h4Timeframe: '4h',
  h1Timeframe: '1h',
  executionTimeframe: '15min',

  londonSession: { start: '07:00', end: '11:00' },
  newYorkSession: { start: '13:30', end: '17:30' },
  monitorWindows: [
    { start: '11:00', end: '13:30' },
    { start: '17:30', end: '22:00' },
  ],
  activeScanIntervalMin: 5,
  monitorScanIntervalMin: 5,
  monitorEnabled: true,

  weekendMode: 'OFF', // OFF / MONITOR_ONLY / FULL_SCAN
  weekendMaxDailyIdeas: 1,

  tp1RR: 1.5,
  tp2RR: 2.5,
  maxLondonTradeIdeas: 1,
  maxNewYorkTradeIdeas: 1,
  maxDailyTradeIdeas: 2,
  cooldownAfterIdeaMinutes: 30,
  weekdayMinScore: 70,
  weekendMinScore: 80,
  tradeIdeaExpiryMinutes: 90,
  atrBuffer: 0.2,
  entryAtrBuffer: 0.02,

  h4EmaLength: 200,
  h1EmaLength: 50,
  m15EmaFastLength: 20,
  m15EmaSlowLength: 50,
  atrLength: 14,
  overextensionAtrMultiple: 1.5,
  valueAreaAtrDistance: 0.75,
  minSweepDistanceAtr: 0.04,
  sweepLookbackCandles: 6,
  h1StructureLookback: 12,
  roundNumberStep: 100,

  learningMode: 'RECOMMENDATIONS_ONLY', // OFF / JOURNAL_ONLY / RECOMMENDATIONS_ONLY / APPROVED_OPTIMISATION
};

function clampNumber(value, fallback, min, max, digits = 2) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Number(Math.max(min, Math.min(max, n)).toFixed(digits));
}

function clampInt(value, fallback, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function clampInterval(value, fallback, min, max) {
  const raw = clampInt(value, fallback, min, max);
  return Math.max(min, Math.min(max, Math.round(raw / 5) * 5));
}

function asBool(value, fallback = false) {
  if (value === true || value === 'true' || value === 'on' || value === 1 || value === '1') return true;
  if (value === false || value === 'false' || value === 'off' || value === 0 || value === '0') return false;
  return fallback;
}

function cleanTime(value, fallback) {
  const text = String(value || '').trim();
  return /^\d{2}:\d{2}$/.test(text) ? text : fallback;
}

function cleanSession(value, fallback) {
  return {
    start: cleanTime(value?.start, fallback.start),
    end: cleanTime(value?.end, fallback.end),
  };
}

function cleanWeekendMode(value) {
  const mode = String(value || '').toUpperCase().replace(/[\s-]+/g, '_');
  if (['OFF', 'MONITOR_ONLY', 'FULL_SCAN'].includes(mode)) return mode;
  return DEFAULT_SETTINGS.weekendMode;
}

function cleanLearningMode(value) {
  const mode = String(value || '').toUpperCase().replace(/[\s-]+/g, '_');
  if (['OFF', 'JOURNAL_ONLY', 'RECOMMENDATIONS_ONLY', 'APPROVED_OPTIMISATION'].includes(mode)) return mode;
  return DEFAULT_SETTINGS.learningMode;
}

function mergeSettings(stored = {}) {
  const merged = { ...DEFAULT_SETTINGS, ...(stored || {}) };

  merged.asset = 'ETH/USD';
  merged.pair = 'ETHUSD';
  merged.symbol = 'ETH/USD';
  merged.h4Timeframe = '4h';
  merged.h1Timeframe = '1h';
  merged.executionTimeframe = '15min';
  merged.londonSession = cleanSession(stored?.londonSession, DEFAULT_SETTINGS.londonSession);
  merged.newYorkSession = cleanSession(stored?.newYorkSession, DEFAULT_SETTINGS.newYorkSession);
  merged.monitorWindows = Array.isArray(stored?.monitorWindows) && stored.monitorWindows.length
    ? stored.monitorWindows.slice(0, 4).map((w, i) => cleanSession(w, DEFAULT_SETTINGS.monitorWindows[i] || DEFAULT_SETTINGS.monitorWindows[0]))
    : DEFAULT_SETTINGS.monitorWindows;

  merged.activeScanIntervalMin = clampInterval(merged.activeScanIntervalMin, DEFAULT_SETTINGS.activeScanIntervalMin, 5, 60);
  merged.monitorScanIntervalMin = clampInterval(merged.monitorScanIntervalMin, DEFAULT_SETTINGS.monitorScanIntervalMin, 5, 240);
  merged.monitorEnabled = asBool(merged.monitorEnabled, DEFAULT_SETTINGS.monitorEnabled);
  merged.weekendMode = cleanWeekendMode(merged.weekendMode);
  merged.weekendMaxDailyIdeas = clampInt(merged.weekendMaxDailyIdeas, DEFAULT_SETTINGS.weekendMaxDailyIdeas, 0, 5);

  merged.tp1RR = clampNumber(merged.tp1RR, DEFAULT_SETTINGS.tp1RR, 1.0, 3.0, 1);
  merged.tp2RR = clampNumber(merged.tp2RR, DEFAULT_SETTINGS.tp2RR, 1.5, 5.0, 1);
  if (merged.tp2RR <= merged.tp1RR) merged.tp2RR = clampNumber(merged.tp1RR + 0.5, DEFAULT_SETTINGS.tp2RR, 1.5, 5.0, 1);
  merged.maxLondonTradeIdeas = clampInt(merged.maxLondonTradeIdeas, DEFAULT_SETTINGS.maxLondonTradeIdeas, 0, 5);
  merged.maxNewYorkTradeIdeas = clampInt(merged.maxNewYorkTradeIdeas, DEFAULT_SETTINGS.maxNewYorkTradeIdeas, 0, 5);
  merged.maxDailyTradeIdeas = clampInt(merged.maxDailyTradeIdeas, DEFAULT_SETTINGS.maxDailyTradeIdeas, 1, 10);
  merged.cooldownAfterIdeaMinutes = clampInt(merged.cooldownAfterIdeaMinutes, DEFAULT_SETTINGS.cooldownAfterIdeaMinutes, 15, 90);
  merged.weekdayMinScore = clampInt(merged.weekdayMinScore, DEFAULT_SETTINGS.weekdayMinScore, 70, 90);
  merged.weekendMinScore = clampInt(merged.weekendMinScore, DEFAULT_SETTINGS.weekendMinScore, 70, 95);
  merged.tradeIdeaExpiryMinutes = clampInterval(merged.tradeIdeaExpiryMinutes, DEFAULT_SETTINGS.tradeIdeaExpiryMinutes, 15, 720);
  merged.atrBuffer = clampNumber(merged.atrBuffer, DEFAULT_SETTINGS.atrBuffer, 0, 0.5, 2);
  merged.entryAtrBuffer = clampNumber(merged.entryAtrBuffer, DEFAULT_SETTINGS.entryAtrBuffer, 0, 0.2, 2);

  merged.h4EmaLength = 200;
  merged.h1EmaLength = 50;
  merged.m15EmaFastLength = clampInt(merged.m15EmaFastLength, DEFAULT_SETTINGS.m15EmaFastLength, 5, 80);
  merged.m15EmaSlowLength = clampInt(merged.m15EmaSlowLength, DEFAULT_SETTINGS.m15EmaSlowLength, 10, 120);
  merged.atrLength = clampInt(merged.atrLength, DEFAULT_SETTINGS.atrLength, 5, 30);
  merged.overextensionAtrMultiple = clampNumber(merged.overextensionAtrMultiple, DEFAULT_SETTINGS.overextensionAtrMultiple, 0.5, 3, 2);
  merged.valueAreaAtrDistance = clampNumber(merged.valueAreaAtrDistance, DEFAULT_SETTINGS.valueAreaAtrDistance, 0.1, 2, 2);
  merged.minSweepDistanceAtr = clampNumber(merged.minSweepDistanceAtr, DEFAULT_SETTINGS.minSweepDistanceAtr, 0, 0.5, 3);
  merged.sweepLookbackCandles = clampInt(merged.sweepLookbackCandles, DEFAULT_SETTINGS.sweepLookbackCandles, 1, 12);
  merged.h1StructureLookback = clampInt(merged.h1StructureLookback, DEFAULT_SETTINGS.h1StructureLookback, 6, 36);
  merged.roundNumberStep = clampInt(merged.roundNumberStep, DEFAULT_SETTINGS.roundNumberStep, 25, 500);
  merged.learningMode = cleanLearningMode(merged.learningMode);

  return merged;
}

module.exports = { DEFAULT_SETTINGS, mergeSettings };
