'use strict';

/**
 * Decides whether a reply may use native buttons/lists.
 *
 * Buttons are used only when ALL hold:
 *   1. the chat is a DM (groups always get text),
 *   2. the bot's `useButtons` setting is not switched OFF (default ON),
 *   3. the user's mode is 'tombol' — or never chosen and the platform default
 *      (env BUTTON_DEFAULT_MODE, default 'tombol') is 'tombol'.
 *
 * The message format per choice type comes from env so it can be swapped after
 * the device test without a code change:
 *   BUTTON_FORMAT_LIST    classicList | nativeList   (default classicList)
 *   BUTTON_FORMAT_BUTTONS list | quickReply          (default list: choices are
 *                         sent as the device-verified classic list)
 */

const settingsService = require('../services/settingsService');
const uiModeState = require('../state/uiModeState');

async function shouldUseButtons(ctx) {
    if (ctx.isGroup) return false;

    try {
        const settings = await settingsService.getSettings(ctx);
        if (settings?.useButtons === false) return false; // only an explicit OFF disables
    } catch {
        return false; // fail closed: text is always safe
    }

    const userMode = await uiModeState.getMode(ctx);
    const mode = userMode || (process.env.BUTTON_DEFAULT_MODE === 'teks' ? 'teks' : 'tombol');
    return mode === 'tombol';
}

/** @param {'list'|'buttons'} [kind] */
function getFormat(kind = 'list') {
    if (kind === 'buttons') return process.env.BUTTON_FORMAT_BUTTONS || 'list';
    return process.env.BUTTON_FORMAT_LIST || 'classicList';
}

module.exports = { shouldUseButtons, getFormat };
