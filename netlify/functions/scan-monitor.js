const { jsonHeaders, runMonitor } = require('./lib/scanner-engine');

exports.handler = async () => {
  try {
    const payload = await runMonitor({ trigger: 'MONITOR' });
    return { statusCode: 200, headers: jsonHeaders(), body: JSON.stringify(payload) };
  } catch (error) {
    return { statusCode: 500, headers: jsonHeaders(), body: JSON.stringify({ ok: false, error: error.message || 'Scheduled monitor scan failed' }) };
  }
};
