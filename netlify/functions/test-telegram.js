const { jsonHeaders } = require('./lib/scanner-engine');
const { sendTelegram } = require('./lib/telegram');

exports.handler = async () => {
  try {
    const result = await sendTelegram('ETH/USD scanner Telegram test alert.');
    return { statusCode: 200, headers: jsonHeaders(), body: JSON.stringify({ ok: true, result }) };
  } catch (error) {
    return { statusCode: 500, headers: jsonHeaders(), body: JSON.stringify({ ok: false, error: error.message || 'Telegram test failed' }) };
  }
};
