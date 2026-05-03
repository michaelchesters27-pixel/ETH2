const { jsonHeaders, resetRuntimeSettings } = require('./lib/scanner-engine');

exports.handler = async () => {
  try {
    const result = await resetRuntimeSettings();
    return { statusCode: 200, headers: jsonHeaders(), body: JSON.stringify(result) };
  } catch (error) {
    return { statusCode: 500, headers: jsonHeaders(), body: JSON.stringify({ ok: false, error: error.message || 'Failed to reset settings' }) };
  }
};
