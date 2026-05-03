const { DateTime } = require('luxon');
const { createSupabaseAdmin } = require('./supabase');
const { DEFAULT_SETTINGS, mergeSettings } = require('./default-settings');
const { fetchRequiredCandles, getProvider, getSymbol } = require('./market-data-adapter');
const { sendTelegram, formatIdeaAlert } = require('./telegram');
const { round, clamp, ema, atr, highest, lowest } = require('./math');
const { APP_TZ, nowLocal, insideWindow, closedCandles, todayRangeUtc, toLocal } = require('./time-utils');

const ASSET = 'ETH/USD';
const PAIR = 'ETHUSD';
const SCANNER_CODE = 'ethusd-institutional-continuation-sweep-v1';
const SETTINGS_ID = 'ethusd';
const STATE_ID = 'ethusd';

function jsonHeaders() {
  return {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  };
}

function userStatus(dbStatus) {
  return String(dbStatus || 'NO TRADE').replaceAll('_', ' ');
}

function normalizeStatus(status) {
  return String(status || '').trim().toUpperCase().replace(/[\s-]+/g, '_');
}

function isWeekend(local) {
  return local.weekday === 6 || local.weekday === 7;
}

function sessionName(settings, local) {
  if (insideWindow(local, settings.londonSession.start, settings.londonSession.end)) return 'LONDON';
  if (insideWindow(local, settings.newYorkSession.start, settings.newYorkSession.end)) return 'NEW_YORK';
  return 'OFF';
}

function monitorWindowActive(settings, local) {
  return (settings.monitorWindows || []).some((w) => insideWindow(local, w.start, w.end));
}

function activeWindow(settings, local) {
  const session = sessionName(settings, local);
  return session === 'LONDON' || session === 'NEW_YORK';
}

function isDueFromWindow(local, startText, intervalMin) {
  const [h, m] = String(startText || '00:00').split(':').map((v) => Number(v || 0));
  const start = h * 60 + m;
  const now = local.hour * 60 + local.minute;
  const diff = now - start;
  if (diff < 0) return false;

  // Netlify wakes the scanner on a */5 cron. A 5-minute cadence means
  // due on the 5-minute grid from the session start, not every minute.
  // This keeps the dashboard's "Next expected" time honest and prevents
  // manual/cron calls made between grid minutes from being treated as scheduled scans.
  const interval = Math.max(5, Number(intervalMin || 5));
  return diff % interval === 0;
}

function scanDue(settings, local) {
  const s = sessionName(settings, local);
  if (s === 'LONDON') return isDueFromWindow(local, settings.londonSession.start, settings.activeScanIntervalMin);
  if (s === 'NEW_YORK') return isDueFromWindow(local, settings.newYorkSession.start, settings.activeScanIntervalMin);
  return false;
}

function scheduleMode(settings, local, openCount = 0) {
  const weekend = isWeekend(local);
  const currentSession = sessionName(settings, local);
  const active = activeWindow(settings, local);
  const monitorWindow = settings.monitorEnabled && monitorWindowActive(settings, local);
  const hasOpen = openCount > 0;

  let newIdeasAllowed = active;
  let mode = active ? 'ACTIVE SCAN' : monitorWindow ? 'MONITOR ONLY' : 'PAUSED';
  let dashboardMode = mode;
  let reason = active ? 'Inside active ETH/USD scan window.' : monitorWindow ? 'Inside monitor-only window.' : 'Outside active scan windows.';

  if (weekend) {
    if (settings.weekendMode === 'OFF') {
      newIdeasAllowed = false;
      mode = hasOpen ? 'MONITOR ONLY' : 'PAUSED';
      dashboardMode = hasOpen ? 'WEEKEND MONITOR ONLY' : 'SCANNER PAUSED - WEEKEND MODE OFF';
      reason = hasOpen
        ? 'Weekend mode is Off: no new ideas, but open ideas/trades are still monitored.'
        : 'Weekend mode is Off: no new Saturday/Sunday ideas.';
    } else if (settings.weekendMode === 'MONITOR_ONLY') {
      newIdeasAllowed = false;
      mode = 'MONITOR ONLY';
      dashboardMode = 'WEEKEND MONITOR ONLY - NO NEW IDEAS';
      reason = 'Weekend Monitor Only: open ideas/trades can be monitored but no new ideas are created.';
    } else if (settings.weekendMode === 'FULL_SCAN') {
      newIdeasAllowed = active;
      mode = active ? 'ACTIVE SCAN' : hasOpen || monitorWindow ? 'MONITOR ONLY' : 'PAUSED';
      dashboardMode = active ? 'WEEKEND FULL SCAN - STRICT FILTERS' : mode;
      reason = active ? 'Weekend Full Scan is enabled with stricter filters.' : 'Weekend Full Scan enabled, but outside active creation window.';
    }
  }

  const monitorAllowed = settings.monitorEnabled && (hasOpen || monitorWindow || weekend);
  const minScore = weekend ? settings.weekendMinScore : settings.weekdayMinScore;

  return {
    weekend,
    currentSession,
    active,
    monitorWindow,
    hasOpen,
    newIdeasAllowed,
    monitorAllowed,
    mode,
    dashboardMode,
    reason,
    minScore,
  };
}

function nextExpectedScan(settings, from = nowLocal()) {
  // This chip is a server-wake estimate, not a promise that a new trade idea
  // will be created. Netlify cron wakes the functions every 5 minutes; the
  // scanner then decides whether to scan, monitor, or early-exit.
  const interval = Math.max(5, Number(settings.activeScanIntervalMin || 5));
  const roundedInterval = Math.max(5, Math.round(interval / 5) * 5);
  const start = from.startOf('minute');
  const minutesNow = start.hour * 60 + start.minute;
  const remainder = minutesNow % roundedInterval;
  const add = remainder === 0 && from.second === 0 && from.millisecond === 0 ? roundedInterval : (roundedInterval - remainder);
  return start.plus({ minutes: add }).toFormat('ccc dd LLL HH:mm');
}

async function loadRuntimeSettings(supabase = createSupabaseAdmin()) {
  const { data, error } = await supabase
    .from('scanner_settings')
    .select('*')
    .eq('id', SETTINGS_ID)
    .maybeSingle();
  if (error) throw error;
  const settings = mergeSettings(data?.settings || {});
  return { ok: true, settings, isDefaultProfile: !data || data.is_default_profile !== false };
}

async function saveRuntimeSettings(payload) {
  const supabase = createSupabaseAdmin();
  const settings = mergeSettings(payload || {});
  const { error } = await supabase.from('scanner_settings').upsert({
    id: SETTINGS_ID,
    asset: ASSET,
    scanner_code: SCANNER_CODE,
    settings,
    is_default_profile: false,
    updated_at: new Date().toISOString(),
  });
  if (error) throw error;
  return { ok: true, settings, isDefaultProfile: false };
}

async function resetRuntimeSettings() {
  const supabase = createSupabaseAdmin();
  const settings = mergeSettings(DEFAULT_SETTINGS);
  const { error } = await supabase.from('scanner_settings').upsert({
    id: SETTINGS_ID,
    asset: ASSET,
    scanner_code: SCANNER_CODE,
    settings,
    is_default_profile: true,
    updated_at: new Date().toISOString(),
  });
  if (error) throw error;
  return { ok: true, settings, isDefaultProfile: true };
}

async function logRun(supabase, payload) {
  const insert = {
    scanner_code: SCANNER_CODE,
    asset: ASSET,
    run_type: payload.run_type || 'ACTIVE',
    mode: payload.mode || null,
    status: payload.status || 'NO TRADE',
    score: Number.isFinite(Number(payload.score)) ? Number(payload.score) : null,
    reason: payload.reason || null,
    data_calls: Number(payload.data_calls || 0),
    started_at: payload.started_at || new Date().toISOString(),
    completed_at: new Date().toISOString(),
    details: payload.details || {},
  };
  const { error } = await supabase.from('scanner_runs').insert(insert);
  if (error) console.error('scanner_runs insert failed', error.message);
}

async function getOpenIdeas(supabase) {
  const { data, error } = await supabase
    .from('trade_ideas')
    .select('*')
    .eq('asset', ASSET)
    .in('status', ['TRADE IDEA READY', 'ACTIVE TRADE', 'WIN - TP1 HIT'])
    .order('created_at', { ascending: true });
  if (error) throw error;
  return data || [];
}

function candlesSince(candles, iso, includeEqual = false) {
  const start = DateTime.fromISO(iso, { zone: 'utc' }).toMillis();
  return (candles || []).filter((c) => {
    const t = DateTime.fromISO(c.time, { zone: 'utc' }).toMillis();
    return includeEqual ? t >= start : t > start;
  });
}

function entryTouched(idea, candle) {
  if (idea.direction === 'BUY') return Number(candle.high) >= Number(idea.entry);
  if (idea.direction === 'SELL') return Number(candle.low) <= Number(idea.entry);
  return false;
}

function outcomeTouched(idea, candle) {
  const stop = Number(idea.stop_loss);
  const tp1 = Number(idea.tp1);
  const tp2 = Number(idea.tp2);
  if (idea.direction === 'BUY') {
    const hitStop = candle.low <= stop;
    const hitTp1 = candle.high >= tp1;
    const hitTp2 = candle.high >= tp2;
    if (hitStop && hitTp1) return { status: 'LOSS - STOP HIT', outcome: 'LOSS', price: stop, ambiguous: true };
    if (hitStop) return { status: 'LOSS - STOP HIT', outcome: 'LOSS', price: stop, ambiguous: false };
    if (hitTp1) return { status: hitTp2 ? 'TP2 HIT' : 'WIN - TP1 HIT', outcome: hitTp2 ? 'TP2' : 'WIN', price: hitTp2 ? tp2 : tp1, ambiguous: false };
  }
  if (idea.direction === 'SELL') {
    const hitStop = candle.high >= stop;
    const hitTp1 = candle.low <= tp1;
    const hitTp2 = candle.low <= tp2;
    if (hitStop && hitTp1) return { status: 'LOSS - STOP HIT', outcome: 'LOSS', price: stop, ambiguous: true };
    if (hitStop) return { status: 'LOSS - STOP HIT', outcome: 'LOSS', price: stop, ambiguous: false };
    if (hitTp1) return { status: hitTp2 ? 'TP2 HIT' : 'WIN - TP1 HIT', outcome: hitTp2 ? 'TP2' : 'WIN', price: hitTp2 ? tp2 : tp1, ambiguous: false };
  }
  return null;
}

async function monitorOpenIdeas(supabase, settings, m15, local, openIdeas = null) {
  const ideas = openIdeas || await getOpenIdeas(supabase);
  let updated = 0;
  let alerts = 0;
  if (!ideas.length) return { checked: 0, updated: 0, alerts: 0 };

  for (const idea of ideas) {
    const createdAt = DateTime.fromISO(idea.created_at || idea.scan_time, { zone: 'utc' }).setZone(APP_TZ);
    const ageMinutes = Math.floor(local.diff(createdAt, 'minutes').minutes);
    const rows = candlesSince(m15, idea.created_at || idea.scan_time, true);
    let next = null;

    if (idea.status === 'TRADE IDEA READY') {
      if (ageMinutes >= Number(settings.tradeIdeaExpiryMinutes || 90)) {
        next = { status: 'EXPIRED', outcome: 'EXPIRED', outcome_price: null, triggered_at: null, closed_at: new Date().toISOString(), ambiguous_candle: false };
      } else {
        const triggerIndex = rows.findIndex((c) => entryTouched(idea, c));
        if (triggerIndex >= 0) {
          const triggerCandle = rows[triggerIndex];
          const sameCandleOutcome = outcomeTouched(idea, triggerCandle);
          if (sameCandleOutcome && sameCandleOutcome.status === 'LOSS - STOP HIT') {
            next = {
              status: sameCandleOutcome.status,
              outcome: sameCandleOutcome.outcome,
              outcome_price: sameCandleOutcome.price,
              triggered_at: triggerCandle.time,
              closed_at: triggerCandle.time,
              ambiguous_candle: true,
            };
          } else if (sameCandleOutcome && sameCandleOutcome.status !== 'LOSS - STOP HIT') {
            next = {
              status: sameCandleOutcome.status,
              outcome: sameCandleOutcome.outcome,
              outcome_price: sameCandleOutcome.price,
              triggered_at: triggerCandle.time,
              closed_at: sameCandleOutcome.status === 'TP2 HIT' ? triggerCandle.time : null,
              ambiguous_candle: false,
            };
          } else {
            next = { status: 'ACTIVE TRADE', outcome: null, outcome_price: Number(idea.entry), triggered_at: triggerCandle.time, closed_at: null, ambiguous_candle: false };
          }
        }
      }
    } else if (idea.status === 'ACTIVE TRADE' || idea.status === 'WIN - TP1 HIT') {
      const startIso = idea.triggered_at || idea.created_at || idea.scan_time;
      const outcomeRows = candlesSince(m15, startIso, false);
      for (const candle of outcomeRows) {
        const outcome = outcomeTouched(idea, candle);
        if (!outcome) continue;
        if (idea.status === 'WIN - TP1 HIT' && outcome.status !== 'TP2 HIT') continue;
        next = {
          status: outcome.status,
          outcome: outcome.outcome,
          outcome_price: outcome.price,
          triggered_at: idea.triggered_at || startIso,
          closed_at: outcome.status === 'WIN - TP1 HIT' ? null : candle.time,
          ambiguous_candle: outcome.ambiguous,
        };
        break;
      }
    }

    if (next) {
      const details = { ...(idea.details || {}), lastLifecycleUpdate: new Date().toISOString() };
      const alertKey = `alert_${normalizeStatus(next.status).toLowerCase()}`;
      const { error } = await supabase.from('trade_ideas').update({
        status: next.status,
        outcome: next.outcome,
        outcome_price: next.outcome_price,
        triggered_at: next.triggered_at || idea.triggered_at,
        closed_at: next.closed_at,
        ambiguous_candle: next.ambiguous_candle,
        details,
        updated_at: new Date().toISOString(),
      }).eq('id', idea.id);
      if (error) throw error;
      updated += 1;
      if (!details[alertKey] && ['ACTIVE TRADE', 'WIN - TP1 HIT', 'LOSS - STOP HIT', 'TP2 HIT', 'EXPIRED'].includes(next.status)) {
        try {
          await sendTelegram(`ETH/USD ${next.status}\nDirection: ${idea.direction}\nEntry: ${idea.entry}\nStop: ${idea.stop_loss}\nTP1: ${idea.tp1}\nTP2: ${idea.tp2}`);
          const newDetails = { ...details, [alertKey]: true };
          await supabase.from('trade_ideas').update({ details: newDetails }).eq('id', idea.id);
          alerts += 1;
        } catch (err) {
          console.warn('Telegram lifecycle alert skipped/failed:', err.message);
        }
      }
    }
  }

  return { checked: ideas.length, updated, alerts };
}

function getLast(arr, n = 1) {
  return arr[arr.length - n];
}

function buildBias(h4, h1, settings) {
  const h4Closes = h4.map((c) => c.close);
  const h1Closes = h1.map((c) => c.close);
  const h4Ema = ema(h4Closes, 200);
  const h1Ema = ema(h1Closes, 50);
  const h1AtrArr = atr(h1, settings.atrLength);
  const latestH4 = getLast(h4);
  const latestH1 = getLast(h1);
  const prevH1 = getLast(h1, 2);
  const e200 = h4Ema.at(-1);
  const e50 = h1Ema.at(-1);
  const prevE50 = h1Ema.at(-2);
  const h1Atr = h1AtrArr.at(-1);

  if (!latestH4 || !latestH1 || !prevH1 || !Number.isFinite(e200) || !Number.isFinite(e50) || !Number.isFinite(h1Atr)) {
    return { bias: 'NEUTRAL', passedH4: false, passedH1: false, structure: 'UNKNOWN', overextended: true, reason: 'Not enough closed H4/H1 data.', h4Ema200: round(e200), h1Ema50: round(e50), h1Atr: round(h1Atr) };
  }

  const lookback = Math.max(6, Number(settings.h1StructureLookback || 12));
  const recent = h1.slice(-lookback);
  const previous = h1.slice(-(lookback * 2), -lookback);
  const recentHigh = highest(recent, 'high');
  const recentLow = lowest(recent, 'low');
  const prevHigh = highest(previous, 'high');
  const prevLow = lowest(previous, 'low');
  const emaSlope = e50 - prevE50;
  const bullishStructure = (recentHigh > prevHigh && recentLow >= prevLow) || emaSlope > 0;
  const bearishStructure = (recentLow < prevLow && recentHigh <= prevHigh) || emaSlope < 0;
  const distance = Math.abs(latestH1.close - e50);
  const overextended = distance > h1Atr * Number(settings.overextensionAtrMultiple || 1.5);
  const h4Bull = latestH4.close > e200;
  const h4Bear = latestH4.close < e200;
  const h1Bull = latestH1.close > e50 && bullishStructure;
  const h1Bear = latestH1.close < e50 && bearishStructure;

  let bias = 'NEUTRAL';
  if (h4Bull && h1Bull && !overextended) bias = 'BULLISH';
  if (h4Bear && h1Bear && !overextended) bias = 'BEARISH';

  const structure = bullishStructure && !bearishStructure ? 'BULLISH' : bearishStructure && !bullishStructure ? 'BEARISH' : 'MIXED';
  let reason = `H4 close ${round(latestH4.close)} vs EMA200 ${round(e200)}; H1 close ${round(latestH1.close)} vs EMA50 ${round(e50)}; H1 structure ${structure}.`;
  if (overextended) reason += ` Price is overextended from H1 EMA50 by ${round(distance)} (${round(distance / h1Atr, 2)} ATR).`;
  if (bias === 'NEUTRAL' && !overextended) reason += ' H4/H1 alignment is not strict enough for a trade idea.';

  return {
    bias,
    passedH4: bias === 'BULLISH' ? h4Bull : bias === 'BEARISH' ? h4Bear : h4Bull || h4Bear,
    passedH1: bias === 'BULLISH' ? h1Bull : bias === 'BEARISH' ? h1Bear : h1Bull || h1Bear,
    h4Direction: h4Bull ? 'BULLISH' : h4Bear ? 'BEARISH' : 'NEUTRAL',
    h1Direction: h1Bull ? 'BULLISH' : h1Bear ? 'BEARISH' : 'NEUTRAL',
    structure,
    overextended,
    h4Ema200: round(e200),
    h1Ema50: round(e50),
    h1Atr: round(h1Atr),
    distanceFromValue: round(latestH1.close - e50),
    reason,
  };
}

function groupByLocalDate(candles) {
  const map = new Map();
  for (const c of candles) {
    const key = toLocal(c.time).toISODate();
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(c);
  }
  return map;
}

function buildLiquidityLevels(m15, h1, settings, local) {
  const byDate = groupByLocalDate(m15);
  const today = local.toISODate();
  const dates = Array.from(byDate.keys()).sort();
  const prevDate = dates.filter((d) => d < today).at(-1);
  const todayRows = byDate.get(today) || [];
  const prevRows = prevDate ? byDate.get(prevDate) || [] : [];

  const rowsBetween = (start, end) => todayRows.filter((c) => {
    const t = toLocal(c.time);
    const mins = t.hour * 60 + t.minute;
    const [sh, sm] = start.split(':').map(Number);
    const [eh, em] = end.split(':').map(Number);
    return mins >= sh * 60 + sm && mins < eh * 60 + em;
  });

  const asia = rowsBetween('00:00', '07:00');
  const london = rowsBetween('07:00', '11:00');
  const dailyOpenRow = todayRows[0] || null;
  const current = getLast(m15)?.close;
  const step = Math.max(25, Number(settings.roundNumberStep || 100));
  const nearestRound = Number.isFinite(current) ? Math.round(current / step) * step : null;
  const h1Recent = h1.slice(-24);

  const weeklyRows = m15.filter((c) => toLocal(c.time).startOf('week').toISODate() === local.startOf('week').toISODate());
  const weeklyOpenRow = weeklyRows[0] || null;
  const levels = [
    { name: 'Previous Day High', type: 'PDH', side: 'HIGH', price: highest(prevRows, 'high') },
    { name: 'Previous Day Low', type: 'PDL', side: 'LOW', price: lowest(prevRows, 'low') },
    { name: 'Asia High', type: 'ASIA_HIGH', side: 'HIGH', price: highest(asia, 'high') },
    { name: 'Asia Low', type: 'ASIA_LOW', side: 'LOW', price: lowest(asia, 'low') },
    { name: 'London High', type: 'LONDON_HIGH', side: 'HIGH', price: highest(london, 'high') },
    { name: 'London Low', type: 'LONDON_LOW', side: 'LOW', price: lowest(london, 'low') },
    { name: 'Daily Open', type: 'DAILY_OPEN', side: 'BOTH', price: dailyOpenRow?.open },
    { name: 'Weekly Open', type: 'WEEKLY_OPEN', side: 'BOTH', price: weeklyOpenRow?.open },
    { name: 'Recent H1 Swing High', type: 'H1_SWING_HIGH', side: 'HIGH', price: highest(h1Recent, 'high') },
    { name: 'Recent H1 Swing Low', type: 'H1_SWING_LOW', side: 'LOW', price: lowest(h1Recent, 'low') },
    { name: 'Nearest Round Number', type: 'ROUND', side: 'BOTH', price: nearestRound },
    { name: 'Round Number Above', type: 'ROUND_HIGH', side: 'HIGH', price: nearestRound == null ? null : nearestRound + step },
    { name: 'Round Number Below', type: 'ROUND_LOW', side: 'LOW', price: nearestRound == null ? null : nearestRound - step },
  ].filter((l) => Number.isFinite(Number(l.price)));

  const seen = new Set();
  const deduped = [];
  for (const l of levels) {
    const key = `${l.type}:${round(l.price, 1)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push({ ...l, price: round(l.price) });
  }

  return {
    levels: deduped,
    summary: {
      previousDayHigh: round(highest(prevRows, 'high')),
      previousDayLow: round(lowest(prevRows, 'low')),
      asiaHigh: round(highest(asia, 'high')),
      asiaLow: round(lowest(asia, 'low')),
      londonHigh: round(highest(london, 'high')),
      londonLow: round(lowest(london, 'low')),
      dailyOpen: round(dailyOpenRow?.open),
      weeklyOpen: round(weeklyOpenRow?.open),
      nearestRound: round(nearestRound),
      recentH1High: round(highest(h1Recent, 'high')),
      recentH1Low: round(lowest(h1Recent, 'low')),
    },
  };
}

function dailyVwap(m15, local) {
  const today = local.toISODate();
  const rows = m15.filter((c) => toLocal(c.time).toISODate() === today);
  let pv = 0;
  let vol = 0;
  let count = 0;
  for (const c of rows) {
    const typical = (c.high + c.low + c.close) / 3;
    const v = Number.isFinite(Number(c.volume)) && Number(c.volume) > 0 ? Number(c.volume) : 1;
    pv += typical * v;
    vol += v;
    count += 1;
  }
  return count && vol ? pv / vol : null;
}

function valueAreaCheck(m15, h1, biasObj, settings, local) {
  const closes = m15.map((c) => c.close);
  const ema20 = ema(closes, settings.m15EmaFastLength).at(-1);
  const ema50 = ema(closes, settings.m15EmaSlowLength).at(-1);
  const m15Atr = atr(m15, settings.atrLength).at(-1);
  const vwap = dailyVwap(m15, local);
  const latest = getLast(m15);
  const recent = m15.slice(-Math.max(3, settings.sweepLookbackCandles));
  const recentLow = lowest(recent, 'low');
  const recentHigh = highest(recent, 'high');
  const buffer = Number(m15Atr || 0) * Number(settings.valueAreaAtrDistance || 0.75);
  const valueLevels = [
    { name: 'M15 EMA20', price: ema20 },
    { name: 'M15 EMA50', price: ema50 },
    { name: 'Daily VWAP', price: vwap },
    { name: 'H1 EMA50', price: biasObj.h1Ema50 },
  ].filter((v) => Number.isFinite(Number(v.price)));

  let matched = null;
  if (biasObj.bias === 'BULLISH') {
    matched = valueLevels.find((v) => recentLow <= Number(v.price) + buffer && latest.close >= Number(v.price) - buffer);
  } else if (biasObj.bias === 'BEARISH') {
    matched = valueLevels.find((v) => recentHigh >= Number(v.price) - buffer && latest.close <= Number(v.price) + buffer);
  }

  return {
    passed: !!matched,
    matched: matched ? { name: matched.name, price: round(matched.price) } : null,
    valueLevels: valueLevels.map((v) => ({ name: v.name, price: round(v.price) })),
    m15Atr: round(m15Atr),
    vwap: round(vwap),
    reason: matched ? `Pullback reached ${matched.name} near ${round(matched.price)}.` : 'No clean pullback into EMA/VWAP/value area yet.',
  };
}

function levelMatchesDirection(level, direction) {
  if (direction === 'BUY') return level.side === 'LOW' || level.side === 'BOTH';
  if (direction === 'SELL') return level.side === 'HIGH' || level.side === 'BOTH';
  return false;
}

function rejectionStrength(candle, direction) {
  const range = candle.high - candle.low;
  if (!range) return 0;
  if (direction === 'BUY') {
    return (Math.min(candle.open, candle.close) - candle.low) / range;
  }
  return (candle.high - Math.max(candle.open, candle.close)) / range;
}

function findSweepAndTrigger(m15, levels, biasObj, settings) {
  const direction = biasObj.bias === 'BULLISH' ? 'BUY' : biasObj.bias === 'BEARISH' ? 'SELL' : null;
  const m15Atr = atr(m15, settings.atrLength).at(-1);
  if (!direction || !Number.isFinite(m15Atr)) return { found: false, near: false, reason: 'No tradable bias or ATR for sweep detection.', m15Atr: round(m15Atr) };

  const lookback = Math.max(1, Number(settings.sweepLookbackCandles || 6));
  const startIndex = Math.max(0, m15.length - lookback);
  const minSweep = Number(m15Atr) * Number(settings.minSweepDistanceAtr || 0.04);
  const entryBuffer = Number(m15Atr) * Number(settings.entryAtrBuffer || 0.02);
  const candidates = [];
  let nearest = null;

  for (let i = startIndex; i < m15.length; i += 1) {
    const c = m15[i];
    for (const level of levels) {
      if (!levelMatchesDirection(level, direction)) continue;
      const price = Number(level.price);
      if (!Number.isFinite(price)) continue;
      const distance = direction === 'BUY' ? Math.abs(c.low - price) : Math.abs(c.high - price);
      if (!nearest || distance < nearest.distance) nearest = { level, distance };

      if (direction === 'BUY') {
        const swept = c.low <= price - minSweep;
        const reclaimed = c.close > price;
        if (swept && reclaimed) {
          const triggerHigh = c.high;
          const entry = round(triggerHigh + entryBuffer);
          const later = m15.slice(i + 1);
          const alreadyPassed = later.some((row) => row.high >= entry);
          candidates.push({
            direction,
            level,
            candle: c,
            candleIndex: i,
            sweptLevel: round(price),
            sweepExtreme: round(c.low),
            triggerLevel: round(triggerHigh),
            entry,
            alreadyPassed,
            rejection: rejectionStrength(c, direction),
            score: ((price - c.low) / m15Atr) + rejectionStrength(c, direction),
          });
        }
      } else {
        const swept = c.high >= price + minSweep;
        const rejected = c.close < price;
        if (swept && rejected) {
          const triggerLow = c.low;
          const entry = round(triggerLow - entryBuffer);
          const later = m15.slice(i + 1);
          const alreadyPassed = later.some((row) => row.low <= entry);
          candidates.push({
            direction,
            level,
            candle: c,
            candleIndex: i,
            sweptLevel: round(price),
            sweepExtreme: round(c.high),
            triggerLevel: round(triggerLow),
            entry,
            alreadyPassed,
            rejection: rejectionStrength(c, direction),
            score: ((c.high - price) / m15Atr) + rejectionStrength(c, direction),
          });
        }
      }
    }
  }

  if (!candidates.length) {
    const near = nearest && nearest.distance <= m15Atr * 0.6;
    return {
      found: false,
      near: !!near,
      nearest: nearest ? { name: nearest.level.name, price: round(nearest.level.price), distance: round(nearest.distance) } : null,
      m15Atr: round(m15Atr),
      reason: near ? `Price is near ${nearest.level.name}, but no closed M15 sweep/reclaim yet.` : 'No closed M15 liquidity sweep and reclaim/rejection found.',
    };
  }

  candidates.sort((a, b) => b.score - a.score);
  const selected = candidates[0];
  if (selected.alreadyPassed) {
    return { ...selected, found: true, rejected: true, status: 'TRIGGER_ALREADY_PASSED', m15Atr: round(m15Atr), reason: 'Trigger already passed / no chasing.' };
  }
  return { ...selected, found: true, rejected: false, m15Atr: round(m15Atr), reason: `${direction} sweep of ${selected.level.name} reclaimed/rejected on a closed M15 candle.` };
}

function atrHealthy(m15, settings) {
  const atrArr = atr(m15, settings.atrLength).filter(Number.isFinite);
  const current = atrArr.at(-1);
  if (!Number.isFinite(current) || atrArr.length < 30) return { passed: false, reason: 'Not enough ATR history.', current: round(current) };
  const recent = atrArr.slice(-60);
  const avg = recent.reduce((a, b) => a + b, 0) / recent.length;
  const ratio = current / avg;
  return { passed: ratio >= 0.55 && ratio <= 2.25, ratio: round(ratio, 2), current: round(current), average: round(avg), reason: ratio < 0.55 ? 'ATR is too dead.' : ratio > 2.25 ? 'ATR is extreme.' : 'ATR is healthy.' };
}

function noChop(m15) {
  const recent = m15.slice(-12);
  if (recent.length < 12) return { passed: false, reason: 'Not enough M15 range context.' };
  const range = highest(recent, 'high') - lowest(recent, 'low');
  const currentAtr = atr(m15, 14).at(-1);
  const passed = Number.isFinite(currentAtr) && range > currentAtr * 1.2;
  return { passed, reason: passed ? 'Range has enough movement; not tight chop.' : 'Tight M15 chop/range detected.' };
}

function buildTrade(sweep, settings) {
  if (!sweep?.found || sweep.rejected) return null;
  const m15Atr = Number(sweep.m15Atr || 0);
  const stopBuffer = m15Atr * Number(settings.atrBuffer || 0.2);
  if (sweep.direction === 'BUY') {
    const entry = Number(sweep.entry);
    const stop = round(Number(sweep.sweepExtreme) - stopBuffer);
    const risk = entry - stop;
    if (!(risk > 0)) return null;
    return { direction: 'BUY', orderType: 'BUY STOP', entry, stop_loss: stop, tp1: round(entry + risk * settings.tp1RR), tp2: round(entry + risk * settings.tp2RR), tp1_rr: settings.tp1RR, tp2_rr: settings.tp2RR, risk: round(risk), trigger_level: round(sweep.triggerLevel) };
  }
  const entry = Number(sweep.entry);
  const stop = round(Number(sweep.sweepExtreme) + stopBuffer);
  const risk = stop - entry;
  if (!(risk > 0)) return null;
  return { direction: 'SELL', orderType: 'SELL STOP', entry, stop_loss: stop, tp1: round(entry - risk * settings.tp1RR), tp2: round(entry - risk * settings.tp2RR), tp1_rr: settings.tp1RR, tp2_rr: settings.tp2RR, risk: round(risk), trigger_level: round(sweep.triggerLevel) };
}

function buildScore(schedule, biasObj, sweep, valueCheck, atrCheck, chopCheck, trade) {
  const rows = [
    { key: 'h4', label: 'H4 EMA200 trend aligned', points: 15, passed: biasObj.bias !== 'NEUTRAL' && biasObj.h4Direction === biasObj.bias },
    { key: 'h1', label: 'H1 EMA50 trend + structure aligned', points: 15, passed: biasObj.bias !== 'NEUTRAL' && biasObj.h1Direction === biasObj.bias },
    { key: 'sweep', label: 'Clean M15 liquidity sweep and reclaim/rejection', points: 20, passed: !!sweep?.found && !sweep.rejected },
    { key: 'trigger', label: 'M15 stop-order trigger identified before price passes it', points: 15, passed: !!trade && !sweep.rejected },
    { key: 'value', label: 'Pullback into EMA/VWAP/value area', points: 10, passed: !!valueCheck?.passed },
    { key: 'atr', label: 'ATR healthy: not dead, not extreme', points: 10, passed: !!atrCheck?.passed },
    { key: 'session', label: 'Session timing valid', points: 10, passed: !!schedule.newIdeasAllowed },
    { key: 'chop', label: 'No messy tight chop/range', points: 5, passed: !!chopCheck?.passed },
  ];
  const score = rows.filter((r) => r.passed).reduce((sum, r) => sum + r.points, 0);
  return { score: clamp(score, 0, 100), checklist: rows };
}

async function countIdeas(supabase, session, local) {
  const { start, end } = todayRangeUtc(local);
  const base = supabase
    .from('trade_ideas')
    .select('id', { count: 'exact', head: true })
    .eq('asset', ASSET)
    .gte('created_at', start)
    .lte('created_at', end)
    .neq('status', 'NO TRADE');
  const daily = await base;
  if (daily.error) throw daily.error;
  const sessionQuery = await supabase
    .from('trade_ideas')
    .select('id', { count: 'exact', head: true })
    .eq('asset', ASSET)
    .eq('session_name', session)
    .gte('created_at', start)
    .lte('created_at', end)
    .neq('status', 'NO TRADE');
  if (sessionQuery.error) throw sessionQuery.error;
  const latest = await supabase
    .from('trade_ideas')
    .select('created_at')
    .eq('asset', ASSET)
    .gte('created_at', start)
    .lte('created_at', end)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (latest.error) throw latest.error;
  return { daily: daily.count || 0, session: sessionQuery.count || 0, latestCreatedAt: latest.data?.created_at || null };
}

function capCheck(settings, schedule, counts, local) {
  if (!schedule.newIdeasAllowed) return { passed: false, reason: schedule.reason };
  const sessionCap = schedule.currentSession === 'LONDON' ? settings.maxLondonTradeIdeas : schedule.currentSession === 'NEW_YORK' ? settings.maxNewYorkTradeIdeas : 0;
  const dailyCap = schedule.weekend && settings.weekendMode === 'FULL_SCAN' ? Math.min(settings.maxDailyTradeIdeas, settings.weekendMaxDailyIdeas) : settings.maxDailyTradeIdeas;
  if (counts.session >= sessionCap) return { passed: false, reason: `${schedule.currentSession} idea cap reached (${counts.session}/${sessionCap}).` };
  if (counts.daily >= dailyCap) return { passed: false, reason: `Daily idea cap reached (${counts.daily}/${dailyCap}).` };
  if (counts.latestCreatedAt) {
    const last = DateTime.fromISO(counts.latestCreatedAt, { zone: 'utc' }).setZone(APP_TZ);
    const diff = local.diff(last, 'minutes').minutes;
    if (diff < settings.cooldownAfterIdeaMinutes) return { passed: false, reason: `Cooldown active: last idea was ${Math.floor(diff)} min ago; cooldown is ${settings.cooldownAfterIdeaMinutes} min.` };
  }
  return { passed: true, reason: 'Idea caps and cooldown allow a new idea.' };
}

function fingerprint(local, trade, sweep, session) {
  return [SCANNER_CODE, local.toFormat('yyyyLLdd'), session, trade.direction, sweep.level.type, round(sweep.sweptLevel, 1), round(trade.entry, 2)].join('|');
}

async function saveTradeIdea(supabase, local, settings, schedule, score, trade, sweep, valueCheck, biasObj, details) {
  const fp = fingerprint(local, trade, sweep, schedule.currentSession);
  const existing = await supabase.from('trade_ideas').select('id').eq('fingerprint', fp).maybeSingle();
  if (existing.error) throw existing.error;
  if (existing.data?.id) return { inserted: false, id: existing.data.id };

  const expiresAt = local.plus({ minutes: settings.tradeIdeaExpiryMinutes }).toUTC().toISO();
  const payload = {
    asset: ASSET,
    scanner_code: SCANNER_CODE,
    direction: trade.direction,
    status: 'TRADE IDEA READY',
    session_name: schedule.currentSession,
    score,
    entry: trade.entry,
    stop_loss: trade.stop_loss,
    tp1: trade.tp1,
    tp2: trade.tp2,
    tp1_rr: trade.tp1_rr,
    tp2_rr: trade.tp2_rr,
    sweep_type: sweep.level.name,
    trigger_level: trade.trigger_level,
    expires_at: expiresAt,
    outcome: null,
    ambiguous_candle: false,
    fingerprint: fp,
    details: { ...details, valueMatched: valueCheck.matched, orderType: trade.orderType },
  };
  const { data, error } = await supabase.from('trade_ideas').insert(payload).select('*').single();
  if (error) throw error;
  try {
    await sendTelegram(formatIdeaAlert(data));
    await supabase.from('trade_ideas').update({ details: { ...(data.details || {}), alert_trade_idea_ready: true } }).eq('id', data.id);
  } catch (err) {
    console.warn('Telegram idea alert skipped/failed:', err.message);
  }
  return { inserted: true, id: data.id, idea: data };
}

async function updateLatestState(supabase, state) {
  const payload = {
    id: STATE_ID,
    asset: ASSET,
    scanner_code: SCANNER_CODE,
    status: state.status,
    mode: state.mode,
    score: state.score,
    current_session: state.current_session,
    last_scan_at: state.last_scan_at || new Date().toISOString(),
    next_scan_at: state.next_scan_at || null,
    active_idea_id: state.active_idea_id || null,
    details: state.details || {},
    updated_at: new Date().toISOString(),
  };
  const { error } = await supabase.from('latest_state').upsert(payload);
  if (error) throw error;
}

async function updateLearning(supabase) {
  const { data: rows, error } = await supabase
    .from('trade_ideas')
    .select('*')
    .eq('asset', ASSET)
    .order('created_at', { ascending: false })
    .limit(1000);
  if (error) throw error;
  const ideas = rows || [];
  const triggered = ideas.filter((r) => ['ACTIVE TRADE', 'WIN - TP1 HIT', 'LOSS - STOP HIT', 'TP2 HIT'].includes(r.status) || r.triggered_at);
  const closedTriggered = ideas.filter((r) => ['WIN - TP1 HIT', 'LOSS - STOP HIT', 'TP2 HIT'].includes(r.status));
  const wins = closedTriggered.filter((r) => r.status === 'WIN - TP1 HIT' || r.status === 'TP2 HIT').length;
  const losses = closedTriggered.filter((r) => r.status === 'LOSS - STOP HIT').length;
  const tp2 = closedTriggered.filter((r) => r.status === 'TP2 HIT').length;
  const expired = ideas.filter((r) => r.status === 'EXPIRED').length;
  const sessionStats = new Map();
  const sweepStats = new Map();
  for (const r of closedTriggered) {
    for (const [map, key] of [[sessionStats, r.session_name || 'UNKNOWN'], [sweepStats, r.sweep_type || 'UNKNOWN']]) {
      if (!map.has(key)) map.set(key, { total: 0, wins: 0 });
      const item = map.get(key);
      item.total += 1;
      if (r.status === 'WIN - TP1 HIT' || r.status === 'TP2 HIT') item.wins += 1;
    }
  }
  const bestFrom = (map) => {
    let best = null;
    for (const [key, v] of map.entries()) {
      if (v.total < 3) continue;
      const rate = v.wins / v.total;
      if (!best || rate > best.rate) best = { key, rate, sample: v.total };
    }
    return best;
  };
  const bestSession = bestFrom(sessionStats);
  const bestSweep = bestFrom(sweepStats);
  const ideaTriggerRate = ideas.length ? triggered.length / ideas.length : 0;
  const tp1WinRate = closedTriggered.length ? wins / closedTriggered.length : 0;
  const stopRate = closedTriggered.length ? losses / closedTriggered.length : 0;
  const expiredRate = ideas.length ? expired / ideas.length : 0;
  const tp2HitRate = closedTriggered.length ? tp2 / closedTriggered.length : 0;

  const details = {
    closedTriggered: closedTriggered.length,
    wins,
    losses,
    tp2,
    expired,
    stopRate,
    note: closedTriggered.length < 30 ? 'Stats only: below minimum sample for recommendations.' : 'Enough sample for early recommendations.',
  };

  await supabase.from('learning_stats').upsert({
    id: STATE_ID,
    asset: ASSET,
    sample_size: closedTriggered.length,
    idea_trigger_rate: round(ideaTriggerRate, 4),
    tp1_win_rate: round(tp1WinRate, 4),
    tp2_hit_rate: round(tp2HitRate, 4),
    expired_rate: round(expiredRate, 4),
    best_session: bestSession?.key || null,
    best_sweep_type: bestSweep?.key || null,
    updated_at: new Date().toISOString(),
    details,
  });

  if (closedTriggered.length >= 50) {
    const recommendation = tp1WinRate < 0.5
      ? { setting_key: 'weekdayMinScore', suggested_value: 75, reason: `TP1 win rate is ${Math.round(tp1WinRate * 100)}% after ${closedTriggered.length} closed triggered trades. Consider a stricter score threshold.`, confidence: closedTriggered.length >= 100 ? 'HIGH' : 'MEDIUM' }
      : { setting_key: 'maxDailyTradeIdeas', suggested_value: 2, reason: `TP1 win rate is ${Math.round(tp1WinRate * 100)}%. Keep idea frequency controlled and avoid overtrading.`, confidence: closedTriggered.length >= 100 ? 'HIGH' : 'MEDIUM' };
    const existing = await supabase.from('learning_recommendations')
      .select('id')
      .eq('asset', ASSET)
      .eq('setting_key', recommendation.setting_key)
      .eq('status', 'OPEN')
      .maybeSingle();
    if (!existing.error && !existing.data?.id) {
      await supabase.from('learning_recommendations').insert({
        asset: ASSET,
        ...recommendation,
        current_value: null,
        sample_size: closedTriggered.length,
        status: 'OPEN',
      });
    }
  }

  return details;
}

async function loadDashboardState() {
  const supabase = createSupabaseAdmin();
  const [settingsResult, stateRes, ideasRes, statsRes, recRes] = await Promise.all([
    loadRuntimeSettings(supabase),
    supabase.from('latest_state').select('*').eq('id', STATE_ID).maybeSingle(),
    supabase.from('trade_ideas').select('*').eq('asset', ASSET).order('created_at', { ascending: false }).limit(50),
    supabase.from('learning_stats').select('*').eq('id', STATE_ID).maybeSingle(),
    supabase.from('learning_recommendations').select('*').eq('asset', ASSET).eq('status', 'OPEN').order('created_at', { ascending: false }).limit(5),
  ]);
  if (stateRes.error) throw stateRes.error;
  if (ideasRes.error) throw ideasRes.error;
  if (statsRes.error) throw statsRes.error;
  if (recRes.error) throw recRes.error;

  const local = nowLocal();
  const settings = settingsResult.settings;
  const state = stateRes.data || null;
  const ideas = ideasRes.data || [];
  const openIdea = ideas.find((i) => ['TRADE IDEA READY', 'ACTIVE TRADE', 'WIN - TP1 HIT'].includes(i.status));
  const triggered = ideas.filter((i) => i.triggered_at || ['ACTIVE TRADE', 'WIN - TP1 HIT', 'LOSS - STOP HIT', 'TP2 HIT'].includes(i.status));
  const wins = ideas.filter((i) => i.status === 'WIN - TP1 HIT' || i.status === 'TP2 HIT').length;
  const losses = ideas.filter((i) => i.status === 'LOSS - STOP HIT').length;
  const expired = ideas.filter((i) => i.status === 'EXPIRED').length;
  const tp2 = ideas.filter((i) => i.status === 'TP2 HIT').length;
  const closed = wins + losses;

  return {
    ok: true,
    scanner: {
      asset: ASSET,
      pair: PAIR,
      status: state?.status || 'NO TRADE',
      mode: state?.mode || 'PAUSED',
      score: state?.score || 0,
      currentSession: state?.current_session || sessionName(settings, local),
      lastScanAt: state?.last_scan_at || null,
      nextScanText: nextExpectedScan(settings, local),
      settingsProfile: settingsResult.isDefaultProfile ? 'DEFAULT' : 'CUSTOM',
      dataSource: getProvider(),
      symbol: getSymbol(),
      details: state?.details || {},
      trade: openIdea ? {
        id: openIdea.id,
        status: openIdea.status,
        direction: openIdea.direction,
        orderType: openIdea.direction === 'BUY' ? 'BUY STOP' : 'SELL STOP',
        entry: openIdea.entry,
        stop: openIdea.stop_loss,
        tp1: openIdea.tp1,
        tp2: openIdea.tp2,
        tp1RR: openIdea.tp1_rr,
        tp2RR: openIdea.tp2_rr,
        score: openIdea.score,
        expiresAt: openIdea.expires_at,
        sweepType: openIdea.sweep_type,
        session: openIdea.session_name,
      } : null,
      history: ideas.map((i) => ({
        time: i.created_at,
        status: i.status,
        direction: i.direction,
        session: i.session_name,
        entry: i.entry,
        stop: i.stop_loss,
        tp1: i.tp1,
        tp2: i.tp2,
        score: i.score,
        outcome: i.outcome,
        ambiguous: i.ambiguous_candle,
      })),
      stats: {
        ideas: ideas.length,
        triggered: triggered.length,
        wins,
        losses,
        expired,
        tp2,
        open: ideas.filter((i) => ['TRADE IDEA READY', 'ACTIVE TRADE', 'WIN - TP1 HIT'].includes(i.status)).length,
        tp1WinRate: closed ? Math.round((wins / closed) * 100) : 0,
      },
      learning: {
        stats: statsRes.data || null,
        recommendations: recRes.data || [],
      },
    },
  };
}

async function runMonitor({ trigger = 'MONITOR' } = {}) {
  const started = new Date().toISOString();
  const supabase = createSupabaseAdmin();
  const settingsResult = await loadRuntimeSettings(supabase);
  const settings = settingsResult.settings;
  const local = nowLocal();
  const openIdeas = await getOpenIdeas(supabase);
  const schedule = scheduleMode(settings, local, openIdeas.length);

  if (!schedule.monitorAllowed || !openIdeas.length) {
    // Important: do not overwrite latest_state when there is nothing to monitor.
    // The active scanner may have just saved a real price/score/status, and a
    // no-op monitor wake should not replace it with score 0 or blank price.
    await logRun(supabase, { run_type: trigger, mode: schedule.mode, status: 'MONITOR EARLY EXIT', reason: openIdeas.length ? schedule.reason : 'No open ideas/trades to monitor. Early exit before data call.', data_calls: 0, started_at: started, details: { openIdeas: openIdeas.length, schedule } });
    return loadDashboardState();
  }

  const data = await fetchRequiredCandles();
  const m15 = closedCandles(data.m15, '15min', local);
  const monitorStats = await monitorOpenIdeas(supabase, settings, m15, local, openIdeas);
  const learning = await updateLearning(supabase);
  await updateLatestState(supabase, {
    status: 'MONITOR ONLY',
    mode: schedule.dashboardMode || 'MONITOR ONLY',
    score: 0,
    current_session: schedule.currentSession,
    last_scan_at: new Date().toISOString(),
    details: { summary: `Monitor checked ${monitorStats.checked} open idea/trade record(s).`, monitorStats, learning, currentPrice: round(data.latestPrice ?? getLast(m15)?.close), closedM15Price: round(getLast(m15)?.close), priceSource: data.latestPrice == null ? 'last closed M15 candle' : 'live Twelve Data price', priceError: data.latestPriceError || null, provider: data.provider },
  });
  await logRun(supabase, { run_type: trigger, mode: schedule.mode, status: 'MONITOR ONLY', reason: `Monitor checked ${monitorStats.checked}; updated ${monitorStats.updated}.`, data_calls: data.latestPrice == null ? 3 : 4, started_at: started, details: { monitorStats, provider: data.provider, latestPrice: data.latestPrice, latestPriceError: data.latestPriceError } });
  return loadDashboardState();
}

async function runActiveScan({ trigger = 'ACTIVE', force = false } = {}) {
  const started = new Date().toISOString();
  const supabase = createSupabaseAdmin();
  const settingsResult = await loadRuntimeSettings(supabase);
  const settings = settingsResult.settings;
  const local = nowLocal();
  const openIdeas = await getOpenIdeas(supabase);
  const schedule = scheduleMode(settings, local, openIdeas.length);

  // Netlify cron already controls the 5-minute cadence. Do not require the
  // invocation to land on an exact minute, because scheduled functions can start
  // slightly late (for example 09:30 cron appears in logs at 09:31). If we gate
  // by the local minute here, valid scheduled scans may be skipped.

  if (!schedule.newIdeasAllowed && !force) {
    await updateLatestState(supabase, {
      status: schedule.dashboardMode || 'NO TRADE',
      mode: schedule.mode,
      score: 0,
      current_session: schedule.currentSession,
      last_scan_at: new Date().toISOString(),
      details: { summary: schedule.reason, earlyExit: true, openIdeas: openIdeas.length },
    });
    await logRun(supabase, { run_type: trigger, mode: schedule.mode, status: schedule.dashboardMode || 'NO TRADE', reason: schedule.reason, data_calls: 0, started_at: started, details: { schedule } });
    return loadDashboardState();
  }

  if (!schedule.newIdeasAllowed && force) {
    // Manual scan explains the schedule state but still does not create trade ideas outside valid windows.
    await logRun(supabase, { run_type: 'MANUAL', mode: schedule.mode, status: 'NO TRADE', reason: schedule.reason, data_calls: 0, started_at: started, details: { schedule, manual: true } });
    await updateLatestState(supabase, {
      status: 'NO TRADE',
      mode: schedule.dashboardMode,
      score: 0,
      current_session: schedule.currentSession,
      last_scan_at: new Date().toISOString(),
      details: { summary: schedule.reason, checklist: [], manual: true },
    });
    return loadDashboardState();
  }

  const data = await fetchRequiredCandles();
  const h4 = closedCandles(data.h4, '4h', local);
  const h1 = closedCandles(data.h1, '1h', local);
  const m15 = closedCandles(data.m15, '15min', local);
  if (h4.length < 250 || h1.length < 120 || m15.length < 150) {
    throw new Error(`Insufficient closed candles. Need H4 250/H1 120/M15 150. Got H4 ${h4.length}, H1 ${h1.length}, M15 ${m15.length}.`);
  }

  await monitorOpenIdeas(supabase, settings, m15, local, openIdeas);

  const biasObj = buildBias(h4, h1, settings);
  const levels = buildLiquidityLevels(m15, h1, settings, local);
  const valueCheck = valueAreaCheck(m15, h1, biasObj, settings, local);
  const sweep = findSweepAndTrigger(m15, levels.levels, biasObj, settings);
  const atrCheck = atrHealthy(m15, settings);
  const chopCheck = noChop(m15);
  const trade = buildTrade(sweep, settings);
  const scoreObj = buildScore(schedule, biasObj, sweep, valueCheck, atrCheck, chopCheck, trade);
  const counts = await countIdeas(supabase, schedule.currentSession, local);
  const caps = capCheck(settings, schedule, counts, local);

  let status = 'NO TRADE';
  let summary = 'No valid ETH/USD setup.';
  let activeIdeaId = null;

  if (sweep?.status === 'TRIGGER_ALREADY_PASSED') {
    status = 'NO TRADE';
    summary = 'Trigger already passed - no chasing.';
  } else if (scoreObj.score >= schedule.minScore && trade && caps.passed) {
    status = 'TRADE IDEA READY';
    summary = `${trade.orderType} prepared after ${sweep.level.name} sweep. Entry ${trade.entry}, stop ${trade.stop_loss}, TP1 ${trade.tp1}, TP2 ${trade.tp2}.`;
    const saved = await saveTradeIdea(supabase, local, settings, schedule, scoreObj.score, trade, sweep, valueCheck, biasObj, { biasObj, levels: levels.summary, schedule, valueCheck, atrCheck, chopCheck });
    activeIdeaId = saved.id;
  } else if (scoreObj.score >= 50) {
    status = 'WE ARE CLOSE';
    summary = sweep?.found ? (caps.passed ? 'Setup is forming, but the full trade idea rules are not complete yet.' : caps.reason) : sweep?.reason || 'ETH setup is close but not confirmed.';
  } else {
    status = 'NO TRADE';
    summary = biasObj.bias === 'NEUTRAL' ? biasObj.reason : sweep?.reason || valueCheck.reason || 'Criteria are not strong enough.';
  }

  const details = {
    summary,
    currentPrice: round(data.latestPrice ?? getLast(m15)?.close),
    closedM15Price: round(getLast(m15)?.close),
    priceSource: data.latestPrice == null ? 'last closed M15 candle' : 'live Twelve Data price',
    priceError: data.latestPriceError || null,
    provider: data.provider,
    symbol: data.symbol,
    minScore: schedule.minScore,
    checklist: scoreObj.checklist,
    bias: biasObj,
    levels: levels.summary,
    valueCheck,
    sweep: sweep ? {
      found: !!sweep.found,
      rejected: !!sweep.rejected,
      reason: sweep.reason,
      direction: sweep.direction,
      levelName: sweep.level?.name,
      sweptLevel: sweep.sweptLevel,
      sweepExtreme: sweep.sweepExtreme,
      triggerLevel: sweep.triggerLevel,
      m15Atr: sweep.m15Atr,
    } : null,
    atrCheck,
    chopCheck,
    caps,
    counts,
    trade,
    schedule,
  };

  await updateLatestState(supabase, {
    status,
    mode: schedule.dashboardMode,
    score: scoreObj.score,
    current_session: schedule.currentSession,
    last_scan_at: new Date().toISOString(),
    active_idea_id: activeIdeaId,
    details,
  });

  await logRun(supabase, { run_type: trigger, mode: schedule.mode, status, score: scoreObj.score, reason: summary, data_calls: data.latestPrice == null ? 3 : 4, started_at: started, details });
  await updateLearning(supabase);
  return loadDashboardState();
}

module.exports = {
  jsonHeaders,
  loadRuntimeSettings,
  saveRuntimeSettings,
  resetRuntimeSettings,
  loadDashboardState,
  runActiveScan,
  runMonitor,
};
