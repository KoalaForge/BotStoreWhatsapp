const clc = require('cli-color');
const { humanDelay, typingDelay, backoffDelay, isHumanizeDisabled } = require('../utils/humanDelay');
const { canSendOutgoing, recordOutgoing } = require('../utils/outgoingRateLimiter');
const { sendGuarded } = require('../utils/sendGuarded');
const { fetchRemoteImage, isHttpUrl } = require('../utils/fetchRemoteImage');

/**
 * WaCtx - WhatsApp Context Wrapper
 *
 * Provides a consistent interface for message handlers, mirroring
 * common Telegraf ctx patterns but adapted for Baileys/WhatsApp.
 *
 * Key differences from Telegraf ctx:
 * - No message editing (WhatsApp doesn't support it)
 * - No answerCbQuery (handled via message response)
 * - Buttons limited to 3 interactive buttons or list messages
 * - User ID is WhatsApp JID (phone@s.whatsapp.net) not numeric
 */
class WaCtx {
    /**
     * @param {Object} sock - Baileys WASocket instance
     * @param {Object} msg - Baileys message object
     * @param {string} botId - MongoDB bot ID (null for SINGLE mode)
     */
    constructor(sock, msg, botId = null) {
        this.sock = sock;
        this._rawMessage = msg;
        this._resolvedPn = null;
        this._pnLookedUp = false;
        this._botId = botId;

        // Extract message content
        const messageContent = msg.message || {};
        this._messageType = Object.keys(messageContent).find(k =>
            !['messageContextInfo', 'senderKeyDistributionMessage'].includes(k)
        ) || null;

        // State (injected by middleware)
        this.state = { botId };
        this.repositoryContext = null;
        this.pricingService = null;
        this.session = {};

        // Match data (populated by router for regex patterns)
        this.match = null;

        // Callback data (from button/list taps). Parsed once from the raw message.
        this._tap = WaCtx._parseTap(messageContent);
        this._tapRewritten = false;
        this._textOverride = null;
        this.callbackData = this._tap ? this._tap.id : null;

        // Chat/jid override — set by cloneToDM() so group-originated flows can
        // target the user's DM JID while preserving the original message.
        this._chatOverride = null;
        this._originGroupJid = null;
    }

    // ==========================================
    // Identity Properties
    // ==========================================

    /**
     * Full JID of the sender (for mentions, sendTo).
     * - DM: same as remoteJid.
     * - Group: key.participant is the sender JID (preferring participantAlt
     *   when participant is `@lid`).
     * - Cloned-to-DM ctx: returns the override DM JID.
     */
    /** Phone number resolved from a @lid DM sender (null if unknown). Identity only; never used as chat. */
    get resolvedPn() {
        return this._resolvedPn;
    }

    /**
     * Look up the phone behind a @lid DM sender via Baileys' lid mapping.
     * Safe: no mapping, no API or a throwing lookup leave resolvedPn null.
     */
    async resolveLidPn() {
        if (this._pnLookedUp) return this._resolvedPn;
        this._pnLookedUp = true;
        const key = this._rawMessage?.key || {};
        const jid = key.remoteJid;
        if (!jid || !String(jid).endsWith('@lid') || key.remoteJidAlt || key.senderPn) return null;
        try {
            const pn = await this.sock?.signalRepository?.lidMapping?.getPNForLID?.(jid);
            const digits = String(pn || '').split('@')[0].split(':')[0].replace(/\D/g, '');
            this._resolvedPn = digits || null;
        } catch {
            this._resolvedPn = null;
        }
        return this._resolvedPn;
    }

    get jid() {
        if (this._chatOverride) return this._chatOverride;
        const key = this._rawMessage.key || {};
        const remote = key.remoteJid || '';
        if (remote.endsWith('@g.us')) {
            const part = key.participant || '';
            if (part.endsWith('@lid') && key.participantAlt) {
                return String(key.participantAlt);
            }
            return part || remote;
        }
        return remote;
    }

    /**
     * User identifier — phone-only when resolvable, no @suffix.
     * v7+ baileys: when remoteJid is `xxx@lid`, baileys populates `remoteJidAlt`
     * with the phone JID (`628xxx@s.whatsapp.net`). Prefer the phone form so
     * downstream WHITELIST_ID/admin lookups resolve identity-stable.
     */
    get from() {
        const key = this._rawMessage.key || {};
        const remote = key.remoteJid || '';

        // Group: sender is in `participant`. Prefer participantAlt (v7+) or
        // participantPn (v6.7) when participant is @lid to resolve phone JID.
        if (remote.endsWith('@g.us')) {
            const part = key.participant || '';
            if (part.endsWith('@lid')) {
                if (key.participantAlt) return String(key.participantAlt).split('@')[0].split(':')[0];
                if (key.participantPn)  return String(key.participantPn).split('@')[0].split(':')[0];
            }
            return part.split('@')[0].split(':')[0];
        }

        if (remote.endsWith('@lid')) {
            if (key.remoteJidAlt) return String(key.remoteJidAlt).split('@')[0].split(':')[0];
            if (key.senderPn)     return String(key.senderPn).split('@')[0].split(':')[0];
        }
        return remote.split('@')[0].split(':')[0];
    }

    /** Chat JID — full JID needed by sock.sendMessage() */
    get chat() {
        if (this._chatOverride) return this._chatOverride;
        // Baileys 7.x has native LID support (LIDMappingStore + USync-by-lid +
        // tctoken on 1:1 sends). Reply on the SAME JID the message arrived on —
        // group @g.us, DM @lid, or DM PN. For an @lid sender, 7.x resolves the
        // device list and the privacy token (tctoken) itself, so no manual
        // @lid→PN rewrite is needed (that was a 6.7.x workaround that 7.x makes
        // obsolete, and which never fixed the real error-463 reach-out lock).
        // Identity/whitelist lookups live in `from`, which maps @lid→PN.
        return this._rawMessage.key?.remoteJid || '';
    }

    /**
     * True when the *active chat* is a group. For ctx instances produced by
     * `cloneToDM()` this is false — even though the original message came from
     * a group, sends now target the user's DM. Use `originGroupJid` to detect
     * the "was cloned from group" case.
     */
    get isGroup() {
        if (this._chatOverride) return false;
        const remote = this._rawMessage?.key?.remoteJid || '';
        return remote.endsWith('@g.us');
    }

    /**
     * Origin group JID when this ctx was cloned from a group message.
     * Returns null for native DM contexts (and for groups that haven't been cloned).
     */
    get originGroupJid() {
        return this._originGroupJid;
    }

    /** Alias for from (phone number without @suffix) */
    get phoneNumber() {
        return this.from;
    }

    /** Sender info object (mimics Telegraf ctx.from) */
    get fromUser() {
        const pushName = this._rawMessage.pushName || '';
        return {
            id: this.from,
            phone: this.from,
            first_name: pushName,
            username: this.from
        };
    }

    // ==========================================
    // Message Content Properties
    // ==========================================

    /** Raw Baileys message object */
    get rawMessage() {
        return this._rawMessage;
    }

    /** Message key (used for deletion, quoting) */
    get messageKey() {
        return this._rawMessage.key;
    }

    /** Message type string */
    get messageType() {
        return this._messageType;
    }

    /**
     * Extract a tap (button / list row / nativeFlow reply) from a raw message
     * content object. Returns { id, text } or null for non-tap messages.
     * Never throws — a malformed paramsJson yields { id: null, text: '' }.
     * @private
     */
    static _parseTap(content) {
        const btn = content.buttonsResponseMessage;
        if (btn) {
            return { id: btn.selectedButtonId || null, text: btn.selectedDisplayText || '' };
        }

        const list = content.listResponseMessage;
        if (list) {
            return {
                id: list.singleSelectReply?.selectedRowId || null,
                text: list.title || list.description || ''
            };
        }

        const tpl = content.templateButtonReplyMessage;
        if (tpl) {
            return { id: tpl.selectedId || null, text: tpl.selectedDisplayText || '' };
        }

        const flow = content.interactiveResponseMessage;
        if (flow) {
            let params = {};
            try {
                params = JSON.parse(flow.nativeFlowResponseMessage?.paramsJson || '{}') || {};
            } catch {
                params = {};
            }
            return {
                id: params.id || params.selected_id || params.selectedId || null,
                text: params.display_text || params.title || flow.body?.text || ''
            };
        }

        return null;
    }

    /** Extracted text content from any message type, including tap replies. */
    get message() {
        if (this._textOverride != null) return this._textOverride;
        if (this._tap) return this._tap.text;
        const content = this._rawMessage.message || {};

        if (content.conversation) return content.conversation;
        if (content.extendedTextMessage?.text) return content.extendedTextMessage.text;
        if (content.imageMessage?.caption) return content.imageMessage.caption;
        if (content.documentMessage?.caption) return content.documentMessage.caption;

        return '';
    }

    /**
     * True while this message is an un-translated button/list tap. Becomes
     * false after rewriteAsText(), so downstream text routing treats the tap
     * exactly like the equivalent typed input.
     */
    get isCallback() {
        return this._tap != null && !this._tapRewritten;
    }

    /**
     * Treat this tap as if the user had typed `text` (e.g. "2", "menu").
     * callbackData is kept for logging. Used by the tap translator so taps and
     * typed input share one handler path.
     */
    rewriteAsText(text) {
        this._textOverride = text;
        this._tapRewritten = true;
    }

    /** Whether this message contains an image */
    get hasImage() {
        return !!this._rawMessage.message?.imageMessage;
    }

    /** Whether this message contains a document */
    get hasDocument() {
        return !!this._rawMessage.message?.documentMessage;
    }

    // ==========================================
    // Send Methods
    // ==========================================

    /**
     * Wrap sock.sendMessage with retry on transient WS errors. Sends to a large
     * group can take several seconds (USync device fanout + per-device encrypt);
     * a 408 / 428 / "Connection Closed" mid-flight is recoverable once the WS
     * reconnects. Without retry, every transient drop loses a user reply.
     *
     * Non-transient errors (auth, forbidden, message-not-found, validation)
     * propagate immediately — retry would just delay the failure.
     *
     * maxRetries=1 (2 attempts total). With defaultQueryTimeoutMs=25s the
     * worst-case wall time is ~55s — well below the 180s pain threshold
     * users were hitting with the old 3-attempt × 60s timeout combo. A
     * second consecutive 1k-group USync failure means the WS has bigger
     * problems; let reconnect + circuit-breaker handle it.
     *
     * @private
     */
    async _sendWithRetry(jid, content, options = {}, maxRetries = 1) {
        // Delegates to the shared sendGuarded() so DM (ctx.*) and group-ack
        // helpers (groupReply.js) walk the identical hardened path: readiness
        // wait, open settle grace, session-storm gate, watchdog touch, and
        // transient-error retry. debugKey threads the trigger message key so
        // [SENDDBG] @lid tracing keeps working from the standalone helper.
        return sendGuarded(this.sock, jid, content, options, {
            maxRetries,
            debugKey: this._rawMessage?.key || null
        });
    }

    /**
     * Simulate human behavior before sending: typing indicator + natural delay.
     * Skipped when options._skipHumanize is true (e.g. internal/system messages).
     * @param {number} [charCount=0] - Length of outgoing text for proportional delay
     * @param {Object} [options={}]
     * @private
     */
    async _humanize(charCount = 0, options = {}) {
        if (options._skipHumanize) return;

        // Rate limiter — when over limit, brief backoff (env-tunable)
        const check = canSendOutgoing(this.chat);
        if (!check.allowed) {
            await backoffDelay();
        }

        recordOutgoing(this.chat);

        if (isHumanizeDisabled()) return;

        // Skip humanization entirely in groups. typingDelay/humanDelay
        // adds 100-600ms blocking await per reply on the event loop —
        // imperceptible UX cost in a busy 1k-member group but multiplies
        // event-loop CPU pressure during the libsignal encrypt + USync
        // window that causes 428 mid-send. DM keeps the human feel.
        if (this.isGroup) return;

        // Fire-and-forget typing indicator for DM — don't block the reply
        // on presence roundtrips.
        this.sendTyping().catch(() => {});

        if (charCount > 0) {
            await typingDelay(charCount);
        } else {
            await humanDelay();
        }
    }

    /**
     * Reply with text message.
     * Automatically shows typing indicator and human-like delay.
     * @param {string} text - Message text (WhatsApp markdown)
     * @param {Object} [options] - Additional options (_skipHumanize to bypass)
     * @returns {Promise<Object>} Sent message info
     */
    async reply(text, options = {}) {
        await this._humanize(text.length, options);

        let body = text;
        const sendOpts = { ...options };

        // Auto-mention the trigger user in group context. Skip when caller
        // already passed a mentions[] (explicit override) or noMention: true.
        // mentions[] entry + `@<phone>` body token both derived from
        // key.participant so the chip binds in both phone-mode and LID-mode
        // groups. Cloned-DM ctx has isGroup=false (via _chatOverride) so DM
        // flows are unaffected.
        if (this.isGroup && !sendOpts.mentions && !sendOpts.noMention) {
            const key = this._rawMessage?.key || {};
            const senderJid = key.participant || this.jid;
            if (senderJid) {
                const phone = String(senderJid).split('@')[0].split(':')[0];
                body = `@${phone} ${text}`;
                sendOpts.mentions = [senderJid];
            }
        }
        // Auto-quote trigger message in groups so the requesting user gets
        // a push notification for the bot's reply. Explicit `quoted` from
        // caller wins; `noQuote: true` opt-out mirrors `noMention`.
        // Baileys reads `quoted` from the 3rd-arg options of sock.sendMessage,
        // NOT from content — must split it out before spreading sendOpts.
        if (this.isGroup && !sendOpts.quoted && !sendOpts.noQuote) {
            sendOpts.quoted = this._rawMessage;
        }
        delete sendOpts.noMention;
        delete sendOpts.noQuote;
        const { quoted: quotedOpt, ...contentOpts } = sendOpts;
        const sockOpts = quotedOpt ? { quoted: quotedOpt } : {};

        return this._sendWithRetry(this.chat, { text: body, ...contentOpts }, sockOpts);
    }

    /**
     * True when this reply may use native buttons/lists: DM only, bot switch
     * ON, user mode 'tombol'. Never throws — text is always the safe answer.
     * @private
     */
    async _canUseInteractive() {
        if (this.isGroup) return false;
        try {
            return await require('../utils/buttonMode').shouldUseButtons(this);
        } catch {
            return false;
        }
    }

    /** Public: may this reply use native buttons/lists? (DM + bot switch + user mode) */
    async canUseInteractive() {
        return this._canUseInteractive();
    }

    /**
     * Relay a prebuilt interactive message through the guarded send path.
     * @private
     */
    async _sendInteractive(built, charCount, options = {}) {
        await this._humanize(charCount, options);
        const sent = await sendGuarded(this.sock, this.chat, null, {}, {
            maxRetries: 1,
            debugKey: this._rawMessage?.key || null,
            relay: built
        });
        const kind = built.message.listMessage ? 'list' : 'native_flow';
        console.log(clc.cyan.bold('[ BUTTON ]') + ` sent ${kind} id=${built.messageId} to=${this.chat}`);
        return sent;
    }

    /**
     * Send a prebuilt interactive message as-is, bypassing the mode check.
     * Used by the admin device-test command only.
     */
    async sendInteractiveRaw(built) {
        return this._sendInteractive(built, 0, { _skipHumanize: true });
    }

    /** Strip interactive-only options before handing the rest to reply(). @private */
    _textOptions(options = {}) {
        const { fallbackText, onFallback, footer, title, actionButtons, ...rest } = options;
        return rest;
    }

    /**
     * Reply with 1-3 quick-reply buttons.
     *
     * In button mode: native quick_reply buttons (see utils/interactiveMessage).
     * Otherwise, or if the send fails: `options.fallbackText` (the existing
     * numbered/typed-command text) or a plain bullet rendering.
     *
     * @param {string} text - Message body (intro + short command hint)
     * @param {Array<{id: string, text: string}>} buttons
     * @param {Object} [options] - { footer, title, fallbackText, onFallback }
     *   onFallback: async () => send; replaces the default text fallback
     */
    async replyWithButtons(text, buttons, options = {}) {
        const im = require('../utils/interactiveMessage');
        const fallback = () => (options.onFallback
            ? options.onFallback()
            : this.reply(
                options.fallbackText ?? im.renderButtonsAsText(text, buttons),
                this._textOptions(options)
            ));

        if (!(await this._canUseInteractive())) return fallback();

        try {
            const bm = require('../utils/buttonMode');
            const built = bm.getFormat('buttons') === 'quickReply'
                ? im.buildQuickReply({ body: text, footer: options.footer, title: options.title, buttons })
                : im.buildList(bm.getFormat('list'), {
                    body: text,
                    footer: options.footer,
                    title: options.title,
                    buttonText: 'Pilih',
                    sections: [{
                        title: 'Pilihan',
                        rows: buttons.map(b => ({ rowId: b.id, title: b.text, description: '' }))
                    }]
                });
            return await this._sendInteractive(built, text.length, options);
        } catch (err) {
            console.log(clc.yellow.bold('[ BUTTON ]') + ` buttons failed, text fallback: ${err.message}`);
            return fallback();
        }
    }

    /**
     * Reply with a single-select list picker.
     *
     * Limits: titles/descriptions are clipped to 72 chars. In button mode the
     * body holds only the intro (no repeated numbered list); the numbered text
     * stays available through `options.fallbackText` for text mode and for a
     * failed send.
     *
     * @param {string} text - Message body
     * @param {string} buttonText - Label of the list trigger button
     * @param {Array<{title: string, rows: Array<{rowId: string, title: string, description?: string}>}>} sections
     * @param {Object} [options] - { footer, title, fallbackText }
     */
    async replyWithList(text, buttonText, sections, options = {}) {
        const im = require('../utils/interactiveMessage');
        const fallback = () => (options.onFallback
            ? options.onFallback()
            : this.reply(
                options.fallbackText ?? im.renderListAsText(text, sections),
                this._textOptions(options)
            ));

        if (!(await this._canUseInteractive())) return fallback();

        try {
            const format = require('../utils/buttonMode').getFormat('list');
            const built = im.buildList(format, {
                body: text, footer: options.footer, title: options.title, buttonText, sections
            });
            return await this._sendInteractive(built, text.length, options);
        } catch (err) {
            console.log(clc.yellow.bold('[ BUTTON ]') + ` list failed, text fallback: ${err.message}`);
            return fallback();
        }
    }

    /** Alias kept for existing callers. */
    async replyWithSectionList(text, buttonText, sections, options = {}) {
        return this.replyWithList(text, buttonText, sections, options);
    }

    /**
     * Send an image message.
     * @param {Buffer|string} image - Image buffer or URL
     * @param {string} [caption] - Optional caption
     * @param {Object} [options] - Additional options (buttons, etc.)
     * @returns {Promise<Object>}
     */
    async sendImage(image, caption, options = {}) {
        await this._humanize((caption || '').length, options);

        let finalCaption = caption || '';
        const sendOpts = { ...options };

        // Auto-mention in group context — same rule as reply().
        if (this.isGroup && !sendOpts.mentions && !sendOpts.noMention) {
            const key = this._rawMessage?.key || {};
            const senderJid = key.participant || this.jid;
            if (senderJid) {
                const phone = String(senderJid).split('@')[0].split(':')[0];
                finalCaption = finalCaption ? `@${phone} ${finalCaption}` : `@${phone}`;
                sendOpts.mentions = [senderJid];
            }
        }
        // Auto-quote trigger message in groups — same rule as reply().
        // Baileys reads `quoted` from 3rd-arg options, not content; split out.
        if (this.isGroup && !sendOpts.quoted && !sendOpts.noQuote) {
            sendOpts.quoted = this._rawMessage;
        }
        delete sendOpts.noMention;
        delete sendOpts.noQuote;
        const { quoted: quotedOpt, ...contentOpts } = sendOpts;
        const sockOpts = quotedOpt ? { quoted: quotedOpt } : {};

        // Download http(s) images ourselves with a browser UA: letting Baileys
        // fetch the URL uses a bare client that gateway WAFs answer with 403.
        const imageSource = Buffer.isBuffer(image)
            ? image
            : isHttpUrl(image)
                ? await fetchRemoteImage(image)
                : { url: image };

        const content = {
            image: imageSource,
            caption: finalCaption,
            ...contentOpts
        };
        return this._sendWithRetry(this.chat, content, sockOpts);
    }

    /**
     * Send a document/file.
     * @param {Buffer} document - File buffer
     * @param {string} fileName - File name with extension
     * @param {string} [caption] - Optional caption
     * @param {string} [mimetype] - MIME type (auto-detected if not provided)
     * @returns {Promise<Object>}
     */
    async sendDocument(document, fileName, caption, mimetype) {
        await this._humanize((caption || '').length);

        return this._sendWithRetry(this.chat, {
            document,
            fileName,
            caption: caption || '',
            mimetype: mimetype || 'application/octet-stream'
        });
    }

    /**
     * Send a message to a specific JID (not the current chat).
     * @param {string} jid - Target JID
     * @param {Object} content - Baileys message content
     * @returns {Promise<Object>}
     */
    async sendTo(jid, content) {
        return this._sendWithRetry(jid, content);
    }

    /**
     * Delete a message.
     * @param {Object} [key] - Message key to delete (defaults to current message)
     * @returns {Promise<Object>}
     */
    async deleteMessage(key) {
        const msgKey = key || this.messageKey;
        return this._sendWithRetry(this.chat, { delete: msgKey });
    }

    /**
     * Mark message as read.
     * @returns {Promise<void>}
     */
    async markRead() {
        await this.sock.readMessages([this.messageKey]);
    }

    /**
     * Send typing indicator.
     * @returns {Promise<void>}
     */
    async sendTyping() {
        await this.sock.presenceSubscribe(this.chat);
        await this.sock.sendPresenceUpdate('composing', this.chat);
    }

    /**
     * Stop typing indicator.
     * @returns {Promise<void>}
     */
    async stopTyping() {
        await this.sock.sendPresenceUpdate('paused', this.chat);
    }

    /**
     * No-op for Telegram compatibility.
     * Telegraf handlers call ctx.answerCbQuery() which has no WhatsApp equivalent.
     */
    async answerCbQuery() {
        // No-op: WhatsApp doesn't have callback query acknowledgement
    }

    /**
     * Clone this context so that send methods target the user's DM JID instead
     * of the current chat. Used by group flows that need to deliver QRIS / order
     * details privately while the trigger arrived in a group.
     *
     * Inherits sock, state, repositoryContext, pricingService, session, match,
     * callbackData from the original. `from`, `messageKey`, `rawMessage`, and
     * `messageType` remain the original sender's. `chat` and `jid` resolve to
     * the user's DM JID.
     */
    cloneToDM() {
        // Resolve the sender's full JID. `this.jid` already handles all cases:
        // DM (remoteJid), group with @s.whatsapp.net participant, and group with
        // @lid participant (preferring participantAlt when WhatsApp exposes it).
        // Using `toJid(this.from)` would strip the @lid suffix and produce a
        // bogus @s.whatsapp.net JID — Baileys then drops the send silently.
        const dmJid = this.jid;
        const clone = new WaCtx(this.sock, this._rawMessage, this._botId);
        clone.state = this.state;
        clone.repositoryContext = this.repositoryContext;
        clone.pricingService = this.pricingService;
        clone.session = { ...this.session };
        clone.match = this.match;
        clone.callbackData = this.callbackData;
        clone._chatOverride = dmJid;
        clone._originGroupJid = this.isGroup ? this._rawMessage.key.remoteJid : null;
        return clone;
    }
}

module.exports = WaCtx;
