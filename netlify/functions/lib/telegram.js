async function sendTelegram(text) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) return { skipped: true, reason: 'Telegram env vars missing' };
  const url = `https://api.telegram.org/bot${token}/sendMessage`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text, parse_mode: 'HTML', disable_web_page_preview: true }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.ok === false) throw new Error(json.description || `Telegram HTTP ${res.status}`);
  return { skipped: false, ok: true };
}

function formatIdeaAlert(idea) {
  const dir = idea.direction || '--';
  const order = dir === 'BUY' ? 'BUY STOP' : dir === 'SELL' ? 'SELL STOP' : 'STOP ORDER';
  return [
    `ETH/USD ${idea.status || 'TRADE IDEA READY'}`,
    `${dir} / ${order}`,
    `Entry: ${idea.entry}`,
    `Stop: ${idea.stop_loss}`,
    `TP1: ${idea.tp1} (${idea.tp1_rr}R)`,
    `TP2: ${idea.tp2} (${idea.tp2_rr}R)`,
    `Score: ${idea.score}`,
    `Session: ${idea.session_name || '--'}`,
    idea.expires_at ? `Expires: ${idea.expires_at}` : null,
  ].filter(Boolean).join('\n');
}

module.exports = { sendTelegram, formatIdeaAlert };
