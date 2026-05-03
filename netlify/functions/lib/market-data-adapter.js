const { DateTime } = require('luxon');

function normalizeTime(value) {
  if (!value) return null;
  const raw = String(value).trim();
  let dt = DateTime.fromISO(raw, { zone: 'utc' });
  if (!dt.isValid) dt = DateTime.fromSQL(raw, { zone: 'utc' });
  if (!dt.isValid) dt = DateTime.fromFormat(raw, 'yyyy-MM-dd HH:mm:ss', { zone: 'utc' });
  if (!dt.isValid) return null;
  return dt.toUTC().toISO();
}

function normalizeCandle(row) {
  const time = normalizeTime(row.time || row.datetime || row.date || row.timestamp);
  const open = Number(row.open);
  const high = Number(row.high);
  const low = Number(row.low);
  const close = Number(row.close);
  const volRaw = row.volume ?? row.vol ?? null;
  const volume = volRaw == null || volRaw === '' ? null : Number(volRaw);
  if (!time || ![open, high, low, close].every(Number.isFinite)) return null;
  return {
    time,
    open,
    high,
    low,
    close,
    volume: Number.isFinite(volume) ? volume : null,
  };
}

function providerInterval(timeframe) {
  const tf = String(timeframe || '').toLowerCase();
  if (tf === '4h' || tf === 'h4') return '4h';
  if (tf === '1h' || tf === 'h1') return '1h';
  if (tf === '15m' || tf === 'm15' || tf === '15min') return '15min';
  return timeframe;
}

function getProvider() {
  return String(process.env.MARKET_DATA_PROVIDER || 'twelvedata').toLowerCase();
}

function getApiKey() {
  return process.env.MARKET_DATA_API_KEY || process.env.TWELVEDATA_API_KEY || '';
}

function getSymbol() {
  return process.env.MARKET_DATA_SYMBOL || 'ETH/USD';
}

async function fetchTwelveDataCandles(timeframe, outputsize) {
  const key = getApiKey();
  if (!key) throw new Error('Missing MARKET_DATA_API_KEY. For Twelve Data you can also use TWELVEDATA_API_KEY.');
  const url = new URL('https://api.twelvedata.com/time_series');
  url.searchParams.set('symbol', getSymbol());
  url.searchParams.set('interval', providerInterval(timeframe));
  url.searchParams.set('outputsize', String(outputsize));
  url.searchParams.set('timezone', 'UTC');
  url.searchParams.set('apikey', key);

  const res = await fetch(url.toString());
  if (!res.ok) throw new Error(`Twelve Data HTTP ${res.status}`);
  const json = await res.json();
  if (json.status === 'error') throw new Error(json.message || 'Twelve Data error');
  const values = Array.isArray(json.values) ? json.values.slice().reverse() : [];
  const candles = values.map(normalizeCandle).filter(Boolean);
  if (!candles.length) throw new Error(`No ${timeframe} candles returned for ${getSymbol()}`);
  return candles;
}

async function fetchTwelveDataLatestPrice() {
  const key = getApiKey();
  if (!key) throw new Error('Missing MARKET_DATA_API_KEY. For Twelve Data you can also use TWELVEDATA_API_KEY.');
  const url = new URL('https://api.twelvedata.com/price');
  url.searchParams.set('symbol', getSymbol());
  url.searchParams.set('apikey', key);

  const res = await fetch(url.toString());
  if (!res.ok) throw new Error(`Twelve Data price HTTP ${res.status}`);
  const json = await res.json();
  if (json.status === 'error') throw new Error(json.message || 'Twelve Data price error');
  const price = Number(json.price);
  if (!Number.isFinite(price)) throw new Error(`No live price returned for ${getSymbol()}`);
  return price;
}

async function fetchLatestPrice() {
  const provider = getProvider();
  if (provider === 'mock') return Number(makeMockSeries('15min', 2).at(-1)?.close || 2500);
  if (provider === 'twelvedata' || provider === 'twelve_data') return fetchTwelveDataLatestPrice();
  return null;
}

function makeMockSeries(timeframe, outputsize) {
  const minutes = timeframe === '4h' ? 240 : timeframe === '1h' ? 60 : 15;
  const now = DateTime.utc().startOf('minute');
  const out = [];
  let price = 2500;
  for (let i = outputsize - 1; i >= 0; i -= 1) {
    const t = now.minus({ minutes: i * minutes });
    const drift = Math.sin(i / 8) * 5 + (outputsize - i) * 0.08;
    const open = price + drift;
    const close = open + Math.sin(i / 3) * 4;
    const high = Math.max(open, close) + 8 + Math.abs(Math.cos(i)) * 3;
    const low = Math.min(open, close) - 8 - Math.abs(Math.sin(i)) * 3;
    out.push({ time: t.toISO(), open, high, low, close, volume: 1000 + i });
    price = close;
  }
  return out;
}

async function fetchCandles(timeframe, outputsize = 200) {
  const provider = getProvider();
  if (provider === 'mock') return makeMockSeries(timeframe, outputsize);
  if (provider === 'twelvedata' || provider === 'twelve_data') return fetchTwelveDataCandles(timeframe, outputsize);
  throw new Error(`Unsupported MARKET_DATA_PROVIDER: ${provider}. Supported v1 provider: twelvedata. Use provider-specific logic only inside market-data-adapter.js.`);
}

async function fetchRequiredCandles() {
  const [h4, h1, m15, latestPriceResult] = await Promise.all([
    fetchCandles('4h', 300),
    fetchCandles('1h', 180),
    fetchCandles('15min', 220),
    fetchLatestPrice().then((price) => ({ ok: true, price })).catch((error) => ({ ok: false, error: error.message })),
  ]);
  return {
    h4,
    h1,
    m15,
    latestPrice: latestPriceResult.ok ? latestPriceResult.price : null,
    latestPriceError: latestPriceResult.ok ? null : latestPriceResult.error,
    provider: getProvider(),
    symbol: getSymbol(),
  };
}

module.exports = {
  fetchCandles,
  fetchLatestPrice,
  fetchRequiredCandles,
  normalizeCandle,
  getProvider,
  getSymbol,
};
