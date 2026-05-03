const { jsonHeaders, runActiveScan } = require('./lib/scanner-engine');

exports.handler = async (event) => {
  try {
    const force = event.queryStringParameters?.force === '1' || event.queryStringParameters?.force === 'true';
    const payload = await runActiveScan({ trigger: 'MANUAL', force });
    return { statusCode: 200, headers: jsonHeaders(), body: JSON.stringify(payload) };
  } catch (error) {
    return { statusCode: 500, headers: jsonHeaders(), body: JSON.stringify({ ok: false, error: error.message || 'Manual scan failed' }) };
  }
};
