/**
 * WhatsApp Web client version resolver, shared by every bot instance.
 *
 * Why: WhatsApp rejects stale client versions (socket closes with 405/428 on
 * every connect). Baileys' fetchLatest* helpers NEVER throw — on failure they
 * return the stale bundled default with `isLatest: false`, so a try/catch
 * fallback silently reverts to the broken version. We only trust `isLatest`.
 *
 * Order: WA_VERSION env -> cache (TTL) -> live web.whatsapp.com/sw.js ->
 *        Baileys repo master -> last good version -> undefined (Baileys default).
 */

const FETCH_TIMEOUT_MS = 8_000;
const DEFAULT_TTL_MS = 6 * 60 * 60 * 1000;

let _cache = null;      // { version, source, at }
let _lastGood = null;   // { version, source }
let _inflight = null;

const log = (level, msg) => console.log(`[ ${level} ] [waVersion]: ${msg}`);

function ttlMs() {
    const n = Number(process.env.WA_VERSION_TTL_MS);
    return Number.isFinite(n) && n > 0 ? n : DEFAULT_TTL_MS;
}

function parseEnvVersion(raw) {
    if (!raw) return null;
    const parts = String(raw).split(/[.,]/).map(s => parseInt(s.trim(), 10));
    return parts.length === 3 && parts.every(Number.isInteger) ? parts : null;
}

function withTimeout(promise, ms) {
    let timer;
    const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`timed out after ${ms}ms`)), ms);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Run one Baileys fetch helper; return the version only when isLatest is true.
 * @returns {Promise<{version: number[]|null, error: string|null}>}
 */
async function tryFetch(label, fn) {
    try {
        const r = await withTimeout(Promise.resolve(fn()), FETCH_TIMEOUT_MS);
        if (r?.isLatest === true && Array.isArray(r.version)) {
            return { version: r.version, error: null };
        }
        return { version: null, error: `${label}: ${r?.error?.message || 'isLatest=false'}` };
    } catch (err) {
        return { version: null, error: `${label}: ${err.message}` };
    }
}

async function doResolve(baileys) {
    const errors = [];
    const attempts = [];
    if (typeof baileys.fetchLatestWaWebVersion === 'function') {
        attempts.push(['wa-web', () => baileys.fetchLatestWaWebVersion({ signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })]);
    }
    if (typeof baileys.fetchLatestBaileysVersion === 'function') {
        attempts.push(['baileys-repo', () => baileys.fetchLatestBaileysVersion()]);
    }

    for (const [source, fn] of attempts) {
        const { version, error } = await tryFetch(source, fn);
        if (version) {
            _cache = { version, source, at: Date.now() };
            _lastGood = { version, source };
            log('INFO', `using WA version ${version.join('.')} (source: ${source})`);
            return version;
        }
        errors.push(error);
    }

    if (_lastGood) {
        log('WARN', `live version fetch failed (${errors.join('; ')}) — reusing last good ${_lastGood.version.join('.')} from ${_lastGood.source}`);
        return _lastGood.version;
    }

    log('WARN', `live version fetch failed (${errors.join('; ')}) — falling back to Baileys bundled default, may be stale (405/428)`);
    return undefined;
}

/**
 * Resolve the WA Web version to pass to makeWASocket.
 * @param {object} baileys - loaded baileys module
 * @param {{ force?: boolean }} [opts] - force: ignore cache and refetch
 * @returns {Promise<number[]|undefined>} undefined => let Baileys use its default
 */
async function resolveWaVersion(baileys, { force = false } = {}) {
    const envVersion = parseEnvVersion(process.env.WA_VERSION);
    if (envVersion) return envVersion;
    if (process.env.WA_VERSION) {
        log('WARN', `ignoring invalid WA_VERSION="${process.env.WA_VERSION}" (expected 2,3000,NNN)`);
    }

    if (!force && _cache && Date.now() - _cache.at < ttlMs()) return _cache.version;

    if (!_inflight) {
        _inflight = doResolve(baileys).finally(() => { _inflight = null; });
    }
    return _inflight;
}

/** Drop the cached version so the next resolve refetches (keeps last good). */
function invalidateWaVersion() {
    _cache = null;
}

/** Test helper. */
function _reset() {
    _cache = null;
    _lastGood = null;
    _inflight = null;
}

module.exports = { resolveWaVersion, invalidateWaVersion, _reset };
