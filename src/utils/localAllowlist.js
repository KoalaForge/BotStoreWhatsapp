'use strict';

/**
 * LOCAL_ALLOWLIST — local/testing gate.
 *
 * When env LOCAL_ALLOWLIST is set (comma-separated phones or JIDs), the bot
 * talks ONLY to those numbers, in both directions:
 *   - incoming: messages from anyone else are ignored (isAllowedByLocalAllowlist)
 *   - outgoing: every send / presence / read receipt to anyone else is refused
 *     at the socket (guardSocket), so background jobs (transaction reminders,
 *     broadcasts, notifications) cannot reach old users either.
 * Unset or empty = no gate (production behaviour unchanged).
 *
 * Groups are out of scope while the gate is on: ignored inbound, refused
 * outbound.
 *
 * A DM that arrives as `@lid` is matched through its phone alias when WhatsApp
 * provides one, otherwise by the lid number itself. Once an allowed sender has
 * been seen, all ids of that message (phone and lid) are remembered so replies
 * to the lid are allowed too.
 */

const idPart = (value) => String(value || '').trim().split('@')[0].split(':')[0].replace(/^\+/, '').trim();

/** ids learned from allowed inbound messages (lid <-> phone) */
const _learned = new Set();

/** Block a log line once per target so background retries do not flood the log. */
const _logged = new Set();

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
        key.participantPn,
        ctx.resolvedPn
    ].map(idPart).filter(Boolean);
}

const isGroupChat = (ctx) => String(ctx.rawMessage?.key?.remoteJid || '').endsWith('@g.us');

/** Remember every id of an allowed sender's message (so lid replies pass). */
function learnAllowedIds(ctx, raw = process.env.LOCAL_ALLOWLIST) {
    const allow = parseAllowlist(raw);
    if (allow.size === 0 || isGroupChat(ctx)) return;
    const ids = candidateIds(ctx);
    if (!ids.some(id => allow.has(id) || _learned.has(id))) return;
    ids.forEach(id => _learned.add(id));
}

/**
 * Incoming: may this message be processed?
 * @param {Object} ctx - WaCtx
 * @param {string} [raw] - allowlist value (defaults to env LOCAL_ALLOWLIST)
 */
function isAllowedByLocalAllowlist(ctx, raw = process.env.LOCAL_ALLOWLIST) {
    const allow = parseAllowlist(raw);
    if (allow.size === 0) return true;
    if (isGroupChat(ctx)) return false;

    const ok = candidateIds(ctx).some(id => allow.has(id) || _learned.has(id));
    if (ok) learnAllowedIds(ctx, raw);
    return ok;
}

/**
 * Outgoing: may we talk to this JID?
 * @param {string} jid
 * @param {string} [raw]
 */
function isJidAllowed(jid, raw = process.env.LOCAL_ALLOWLIST) {
    const allow = parseAllowlist(raw);
    if (allow.size === 0) return true;

    const s = String(jid || '');
    // Groups, status, broadcast lists and channels are never allowed.
    if (/@(g\.us|broadcast|newsletter)$/.test(s) || s === 'status@broadcast') return false;

    const id = idPart(s);
    return allow.has(id) || _learned.has(id);
}

function _logBlocked(kind, jid) {
    const k = `${kind}|${jid}`;
    if (_logged.has(k)) return;
    _logged.add(k);
    console.log(`[ LOCAL ] blocked outgoing ${kind} to ${jid} (not in LOCAL_ALLOWLIST)`);
}

function _blockedError(jid) {
    const err = new Error(`LOCAL_ALLOWLIST: send to ${jid} blocked`);
    err.code = 'LOCAL_BLOCKED';
    return err;
}

/**
 * Patch a Baileys socket in place so it can only talk to allowed numbers.
 * No-op when the gate is off. Returns the same socket.
 *
 * - sendMessage / relayMessage to others: rejected with an error (callers must
 *   not believe the message was delivered).
 * - presence and read receipts to others: dropped quietly (no "typing" or blue
 *   ticks for old users).
 */
function guardSocket(sock, raw = process.env.LOCAL_ALLOWLIST) {
    if (!sock || parseAllowlist(raw).size === 0) return sock;

    for (const method of ['sendMessage', 'relayMessage']) {
        const original = sock[method]?.bind(sock);
        if (!original) continue;
        sock[method] = async (jid, ...rest) => {
            if (!isJidAllowed(jid, raw)) {
                _logBlocked(method, jid);
                throw _blockedError(jid);
            }
            return original(jid, ...rest);
        };
    }

    if (sock.sendPresenceUpdate) {
        const original = sock.sendPresenceUpdate.bind(sock);
        sock.sendPresenceUpdate = async (type, jid, ...rest) => {
            if (jid && !isJidAllowed(jid, raw)) return undefined;
            return original(type, jid, ...rest);
        };
    }

    if (sock.presenceSubscribe) {
        const original = sock.presenceSubscribe.bind(sock);
        sock.presenceSubscribe = async (jid, ...rest) => {
            if (!isJidAllowed(jid, raw)) return undefined;
            return original(jid, ...rest);
        };
    }

    if (sock.readMessages) {
        const original = sock.readMessages.bind(sock);
        sock.readMessages = async (keys, ...rest) => {
            const kept = (keys || []).filter(k => isJidAllowed(k?.remoteJid, raw));
            if (kept.length === 0) return undefined;
            return original(kept, ...rest);
        };
    }

    return sock;
}

/**
 * Keep only transactions whose chat may be contacted. Used by the background
 * transaction processor so old users' pending transactions are neither polled,
 * reminded, expired nor delivered while testing locally.
 * @param {Array<{chatId?: string}>} transactions
 */
function filterTransactionsByAllowlist(transactions, raw = process.env.LOCAL_ALLOWLIST) {
    if (parseAllowlist(raw).size === 0) return transactions;
    return transactions.filter(t => isJidAllowed(t?.chatId, raw));
}

function _resetLearnedForTests() {
    _learned.clear();
    _logged.clear();
}

module.exports = {
    parseAllowlist,
    isAllowedByLocalAllowlist,
    isJidAllowed,
    learnAllowedIds,
    guardSocket,
    filterTransactionsByAllowlist,
    candidateIds,
    _resetLearnedForTests
};
