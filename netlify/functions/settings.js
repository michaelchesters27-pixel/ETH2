const { jsonHeaders, loadRuntimeSettings } = require('./lib/scanner-engine');

exports.handler = async () => {
  try {
    const payload = await loadRuntimeSettings();
    return { statusCode: 200, headers: jsonHeaders(), body: JSON.stringify(payload) };
  } catch (error) {
    return { statusCode: 500, headers: jsonHeaders(), body: JSON.stringify({ ok: false, error: error.message || 'Failed to load settings' }) };
  }
};
