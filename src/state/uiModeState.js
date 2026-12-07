'use strict';

/**
 * Per-user UI mode ('tombol' | 'teks'), persisted on the bot user document
 * with a short in-memory cache so the per-message check stays cheap.
 */

const botUserRepository = require('../repositories/BotUserRepository');

const CACHE_TTL_MS = 10 * 60 * 1000;
const _cache = new Map(); // `${botId}|${userId}` -> { mode, ts }

setInterval(() => {
    const now = Date.now();
    for (const [k, v] of _cache.entries()) {
        if (now - v.ts > CACHE_TTL_MS) _cache.delete(k);
    }
}, CACHE_TTL_MS).unref();

function _key(ctx) {
    return `${ctx.state?.botId || ''}|${ctx.from}`;
}

/** @returns {Promise<'tombol'|'teks'|null>} null = never chosen */
async function getMode(ctx) {
    const key = _key(ctx);
    const hit = _cache.get(key);
    if (hit && Date.now() - hit.ts < CACHE_TTL_MS) return hit.mode;
    try {
        const mode = await botUserRepository.getUiMode(ctx, ctx.from);
        _cache.set(key, { mode, ts: Date.now() });
        return mode;
    } catch {
        return null;
    }
}

async function setMode(ctx, mode) {
    await botUserRepository.setUiMode(ctx, ctx.from, mode);
    _cache.set(_key(ctx), { mode, ts: Date.now() });
}

function _resetCacheForTests() {
    _cache.clear();
}

module.exports = { getMode, setMode, _resetCacheForTests };
