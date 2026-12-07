'use strict';

const settingsService = require('../services/settingsService');

/**
 * Check whether a feature is enabled for the current bot context.
 * Defaults to true if the setting is not yet present (backward compatible).
 *
 * @param {Object} ctx - Telegraf context
 * @param {'saldoEnabled'|'chatEnabled'|'ratingEnabled'} feature - Setting field name
 * @returns {Promise<boolean>}
 */
async function isFeatureEnabled(ctx, feature) {
    try {
        const settings = await settingsService.getSettings(ctx);
        const val = settings?.[feature];
        // undefined (field not yet set) → treat as enabled
        return val !== false;
    } catch {
        // Fail-open: if settings can't be read, don't block users
        return true;
    }
}

/**
 * Strict opt-in check for flashSaleEnabled — undefined/missing is disabled.
 *
 * Fails closed (returns false) on any error. Unlike isFeatureEnabled's
 * fail-open default, a transient settings-read failure must never let a bot
 * whose owner disabled flash sale consume shared quota or apply a discount.
 *
 * @param {Object|null} ctx
 * @returns {Promise<boolean>}
 */
async function isFlashSaleEnabled(ctx) {
    try {
        const settings = await settingsService.getSettings(ctx);
        return settings?.flashSaleEnabled === true;
    } catch {
        return false;
    }
}

/**
 * Strict opt-in check for laporanEnabled (buyer problem reports): missing or
 * unreadable settings mean disabled.
 * @param {Object|null} ctx
 * @returns {Promise<boolean>}
 */
async function isLaporanEnabled(ctx) {
    try {
        const settings = await settingsService.getSettings(ctx);
        return settings?.laporanEnabled === true;
    } catch {
        return false;
    }
}

module.exports = { isFeatureEnabled, isFlashSaleEnabled, isLaporanEnabled };
