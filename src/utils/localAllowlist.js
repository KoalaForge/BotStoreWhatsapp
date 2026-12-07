'use strict';

/**
 * LOCAL_ALLOWLIST — local/testing gate.
 *
 * When env LOCAL_ALLOWLIST is set (comma-separated phones or JIDs), the bot
 * answers ONLY those senders and silently ignores everyone else. Unset or
 * empty = no gate (production behaviour unchanged).
 *
 * Group messages are judged by their sender. A DM that arrives as `@lid` is
 * matched through its phone alias when WhatsApp provides one, otherwise by the
 * lid number itself (the ignore log prints it so it can be added).
 */

const idPart = (value) => String(value || '').trim().split('@')[0].split(':')[0].replace(/^\+/, '').trim();

/** @returns {Set<string>} normalised ids; empty set = gate off */
function parseAllowlist(raw = process.env.LOCAL_ALLOWLIST) {
    return new Set(
        String(raw || '').split(',').map(idPart).filter(Boolean)
    );
}

/** Every id this message could be known by: phone, alias, raw jid. */
function candidateIds(ctx) {
    const key = ctx.rawMessage?.key || {};
    return [
        ctx.from,
        key.remoteJid,
        key.remoteJidAlt,
        key.senderPn,
        key.participant,
        key.participantAlt,
        key.participantPn
    ].map(idPart).filter(Boolean);
}

/**
 * @param {Object} ctx - WaCtx
 * @param {string} [raw] - allowlist value (defaults to env LOCAL_ALLOWLIST)
 * @returns {boolean} true when the message may be processed
 */
function isAllowedByLocalAllowlist(ctx, raw = process.env.LOCAL_ALLOWLIST) {
    const allow = parseAllowlist(raw);
    if (allow.size === 0) return true;

    // In a group the chat id is the group, never an allowed person.
    const ids = candidateIds(ctx).filter(id => !String(ctx.rawMessage?.key?.remoteJid || '').startsWith(id + '@g.us'));
    return ids.some(id => allow.has(id));
}

module.exports = { parseAllowlist, isAllowedByLocalAllowlist, candidateIds };
