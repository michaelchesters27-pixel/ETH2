const { jsonHeaders, saveRuntimeSettings } = require('./lib/scanner-engine');

exports.handler = async (event) => {
  try {
    const payload = event.body ? JSON.parse(event.body) : {};
    const result = await saveRuntimeSettings(payload);
    return { statusCode: 200, headers: jsonHeaders(), body: JSON.stringify(result) };
  } catch (error) {
    return { statusCode: 500, headers: jsonHeaders(), body: JSON.stringify({ ok: false, error: error.message || 'Failed to save settings' }) };
  }
};
