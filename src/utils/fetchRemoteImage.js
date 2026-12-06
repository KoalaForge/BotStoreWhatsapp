const axios = require('axios');

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const HTTP_URL_RE = /^https?:\/\//i;

/**
 * True when value is an http(s) URL string.
 * @param {unknown} value
 * @returns {boolean}
 */
function isHttpUrl(value) {
  return typeof value === 'string' && HTTP_URL_RE.test(value);
}

/**
 * Download a remote image into a Buffer using a browser-like request.
 * Bare axios/undici User-Agents are rejected (403) by several gateway WAFs.
 * @param {string} url
 * @param {{ timeout?: number }} [options]
 * @returns {Promise<Buffer>}
 */
async function fetchRemoteImage(url, { timeout = 15000 } = {}) {
  let host = url;
  try {
    host = new URL(url).host;
  } catch (_) { /* keep raw url for the message */ }

  let response;
  try {
    response = await axios.get(url, {
      responseType: 'arraybuffer',
      timeout,
      headers: {
        'User-Agent': BROWSER_UA,
        'Accept': 'image/avif,image/webp,image/*,*/*;q=0.8'
      }
    });
  } catch (err) {
    const status = err.response?.status;
    throw new Error(`Failed to fetch image from ${host}${status ? ` (HTTP ${status})` : `: ${err.message}`}`);
  }

  const buffer = Buffer.from(response.data);
  if (!buffer.length) {
    throw new Error(`Failed to fetch image from ${host}: empty body`);
  }
  return buffer;
}

module.exports = { fetchRemoteImage, isHttpUrl, BROWSER_UA };
