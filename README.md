# ETH/USD Institutional Continuation Sweep Scanner

This is a new independent ETH/USD scanner built from the uploaded XAUUSD liquidity sweep scanner style and structure.

It is **trade-idea only**. It does not auto-trade, does not connect to a broker, and does not calculate lot size or money risk.

## Strategy summary

The scanner uses:

- ETH/USD only
- H4 EMA200 higher-timeframe bias
- H1 EMA50 higher-timeframe bias
- M15 execution only for v1
- Fully closed candles only
- Pullback into value: EMA/VWAP/value area
- M15 liquidity sweep and reclaim/rejection
- Stop-order idea before the trigger is hit
- Default TP1 = 1.5R and TP2 = 2.5R
- TP1 before stop = WIN
- TP2 is tracked as a runner
- Expired untriggered ideas are **not** counted as losses

## Default schedule, UK time

- Active scan: 07:00-11:00
- Monitor only: 11:00-13:30
- Active scan: 13:30-17:30
- Monitor only: 17:30-22:00
- Overnight: no new ideas by default; open ideas/trades can still be monitored
- Weekend mode default: Off

The Netlify functions wake every 5 minutes every day, but the code early-exits before pulling market data when no scan or monitoring is required.


## v3 dashboard/state fix

This package fixes an important dashboard issue: `scan-monitor` no longer overwrites the main `latest_state` when there are no open ideas/trades to monitor. This prevents the dashboard showing score 0 or blank price immediately after a valid `scan-active` run.

The `scan-active` function also no longer skips a run just because Netlify starts the scheduled invocation slightly after the exact 5-minute mark. Netlify controls the cadence; the scanner controls the active/monitor session logic.

## Supabase setup

1. Create a new Supabase project.
2. Go to **SQL Editor**.
3. Open `supabase/sql/schema.sql` from this package.
4. Paste the whole file into the SQL editor.
5. Click **Run**.

This creates:

- `scanner_settings`
- `scanner_runs`
- `latest_state`
- `trade_ideas`
- `learning_stats`
- `learning_recommendations`

It also seeds the default ETH/USD scanner settings and a first `latest_state` row.

## Netlify environment variables

Add these in Netlify:

```txt
APP_TIMEZONE=Europe/London
SUPABASE_URL=your Supabase project URL
SUPABASE_SERVICE_ROLE_KEY=your Supabase service role key
MARKET_DATA_PROVIDER=twelvedata
MARKET_DATA_API_KEY=your market data API key
MARKET_DATA_SYMBOL=ETH/USD
TELEGRAM_BOT_TOKEN=optional
TELEGRAM_CHAT_ID=optional
```

For Twelve Data, `MARKET_DATA_SYMBOL=ETH/USD` is the expected default. If your provider uses a different symbol mapping, change only the environment variable. The strategy engine itself is provider-agnostic.

## Netlify deploy

Upload this folder to GitHub, then connect the repo to Netlify.

Netlify should detect:

- Publish directory: `public`
- Functions directory: `netlify/functions`
- Scheduled functions from `netlify.toml`

## Manual test URLs

Replace `YOUR_SITE.netlify.app` with your live Netlify URL.

```txt
https://YOUR_SITE.netlify.app/
https://YOUR_SITE.netlify.app/.netlify/functions/get-state
https://YOUR_SITE.netlify.app/.netlify/functions/settings
https://YOUR_SITE.netlify.app/.netlify/functions/manual-scan?force=1
https://YOUR_SITE.netlify.app/.netlify/functions/scan-active
https://YOUR_SITE.netlify.app/.netlify/functions/scan-monitor
https://YOUR_SITE.netlify.app/.netlify/functions/test-telegram
```

## How to prove it runs when the laptop is closed

1. Open Netlify.
2. Go to **Functions**.
3. Open `scan-active` or `scan-monitor` logs.
4. Confirm scheduled runs appear every 5 minutes.
5. Open Supabase table `scanner_runs`.
6. Confirm rows are being written even when the dashboard is closed.

The dashboard is only a display/settings screen. The scanner logic runs server-side through Netlify functions and Supabase.

## Weekend modes

Runtime setting: `Weekend Mode`

- **Off**: no new Saturday/Sunday ideas. Existing active ideas/trades are still monitored.
- **Monitor Only**: no new ideas, monitor open ideas/trades.
- **Full Scan**: weekend ideas allowed, but stricter weekend minimum score applies.

## Learning engine

The learning engine journals the scanner's own ideas and outcomes. It separates:

- idea trigger rate
- TP1 win rate
- stop loss rate
- expired idea rate
- TP2 hit rate
- best session
- best sweep type

The scanner does not secretly change live settings after a few losses. Recommendations require user approval unless approved optimisation is explicitly enabled in the future.

## Important dashboard wording

The dashboard deliberately avoids the word "pending". Statuses are:

- NO TRADE
- WE ARE CLOSE
- TRADE IDEA READY
- ACTIVE TRADE
- WIN - TP1 HIT
- LOSS - STOP HIT
- TP2 HIT
- EXPIRED

## Risk note

This is a software and strategy scanner specification, not financial advice. Backtest and forward-test on demo/paper data before relying on live trading decisions.


## v4 price display note

The dashboard price is now the latest provider price when available. Strategy decisions still use fully closed H4/H1/M15 candles only, so the live price display does not create repainting trade ideas. If the live quote endpoint fails, the dashboard falls back to the last fully closed M15 candle close and shows the price source in the data line/health panel.
