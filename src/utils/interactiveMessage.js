'use strict';

/**
 * Builders for WhatsApp interactive messages sent through Baileys.
 *
 * Baileys 7.0.0-rc13 does NOT attach the `<biz>` stanza node for interactive
 * messages. Without it the server accepts the message but clients may not
 * render it (the reason buttons were removed earlier). So messages are
 * relayed with explicit `additionalNodes`.
 *
 * Formats (chosen per choice type by buttonMode.getFormat, verified per device
 * in the device test):
 *   classicList  ListMessage + biz/list node          (single-select picker)
 *   nativeList   interactiveMessage single_select     (Android-only per reports)
 *   quickReply   interactiveMessage quick_reply (<=3)
 *
 * Every builder returns { message, additionalNodes, messageId } ready for
 * sock.relayMessage(jid, message, { messageId, additionalNodes }).
 */

const crypto = require('crypto');

const MAX_QUICK_REPLY = 3;
const MAX_ROW_TEXT = 72;
const MAX_BODY = 1024;

function newMessageId() {
    return '3EB0' + crypto.randomBytes(9).toString('hex').toUpperCase();
}

function clip(str, max) {
    const s = String(str ?? '');
    return s.length > max ? s.slice(0, max - 1) + '…' : s;
}

function normalizeSections(sections) {
    if (!Array.isArray(sections) || sections.length === 0) {
        throw new RangeError('list needs at least one section');
    }
    return sections.map(sec => {
        if (!Array.isArray(sec.rows) || sec.rows.length === 0) {
            throw new RangeError('list section needs at least one row');
        }
        return {
            title: clip(sec.title || '', 24),
            rows: sec.rows.map(r => ({
                rowId: String(r.rowId),
                title: clip(r.title, MAX_ROW_TEXT),
                description: clip(r.description || '', MAX_ROW_TEXT)
            }))
        };
    });
}

const nativeFlowNodes = () => ([
    {
        tag: 'biz',
        attrs: {},
        content: [{
            tag: 'interactive',
            attrs: { type: 'native_flow', v: '1' },
            content: [{ tag: 'native_flow', attrs: { v: '9', name: 'mixed' } }]
        }]
    },
    { tag: 'bot', attrs: { biz_bot: '1' } }
]);

/** ListMessage (classic) — single-select picker with a button label. */
function buildClassicList({ body, footer, title, buttonText, sections, biz = true }) {
    const norm = normalizeSections(sections);
    return {
        messageId: newMessageId(),
        message: {
            listMessage: {
                title: title || undefined,
                description: clip(body, MAX_BODY),
                footerText: footer || undefined,
                buttonText: clip(buttonText || 'Pilih', 24),
                listType: 1, // SINGLE_SELECT
                sections: norm.map(s => ({
                    title: s.title,
                    rows: s.rows.map(r => ({ title: r.title, description: r.description, rowId: r.rowId }))
                }))
            }
        },
        additionalNodes: [{
            tag: 'biz',
            attrs: {},
            content: [{ tag: 'list', attrs: { type: 'product_list', v: '2' } }]
        }]
    };
}

/**
 * @param {Object} spec
 * @param {boolean} [spec.viewOnce=true] - wrap in viewOnceMessage (without it
 *   some clients render grayed-out buttons, per community reports)
 * @param {boolean} [spec.biz=true] - attach the biz/bot stanza nodes
 */
function wrapNativeFlow({ body, footer, title, buttons, viewOnce = true, biz = true }) {
    const inner = {
        messageContextInfo: { deviceListMetadata: {}, deviceListMetadataVersion: 2 },
        interactiveMessage: {
            header: title ? { title, hasMediaAttachment: false } : undefined,
            body: { text: clip(body, MAX_BODY) },
            footer: footer ? { text: footer } : undefined,
            nativeFlowMessage: { buttons, messageParamsJson: '', messageVersion: 1 }
        }
    };
    return {
        messageId: newMessageId(),
        message: viewOnce ? { viewOnceMessage: { message: inner } } : inner,
        additionalNodes: biz ? nativeFlowNodes() : []
    };
}

/** nativeFlow single_select list. */
function buildNativeList({ body, footer, title, buttonText, sections, viewOnce, biz }) {
    const norm = normalizeSections(sections);
    return wrapNativeFlow({
        body, footer, title, viewOnce, biz,
        buttons: [{
            name: 'single_select',
            buttonParamsJson: JSON.stringify({
                title: clip(buttonText || 'Pilih', 24),
                sections: norm.map(s => ({
                    title: s.title,
                    rows: s.rows.map(r => ({ id: r.rowId, title: r.title, description: r.description }))
                }))
            })
        }]
    });
}

/** nativeFlow quick_reply buttons (max 3). */
function buildQuickReply({ body, footer, title, buttons, viewOnce, biz }) {
    if (!Array.isArray(buttons) || buttons.length === 0 || buttons.length > MAX_QUICK_REPLY) {
        throw new RangeError(`quick reply needs 1-${MAX_QUICK_REPLY} buttons`);
    }
    return wrapNativeFlow({
        body, footer, title, viewOnce, biz,
        buttons: buttons.map(b => ({
            name: 'quick_reply',
            buttonParamsJson: JSON.stringify({ display_text: clip(b.text, 20), id: String(b.id) })
        }))
    });
}

/** nativeFlow cta_copy button (copies `copyCode` to the clipboard). */
function buildCtaCopy({ body, footer, title, text, copyCode, viewOnce, biz }) {
    return wrapNativeFlow({
        body, footer, title, viewOnce, biz,
        buttons: [{
            name: 'cta_copy',
            buttonParamsJson: JSON.stringify({ display_text: clip(text, 20), copy_code: String(copyCode) })
        }]
    });
}

function buildList(format, spec) {
    return format === 'nativeList' ? buildNativeList(spec) : buildClassicList(spec);
}

/** Plain numbered rendering of a list — used when buttons are off or fail. */
function renderListAsText(body, sections) {
    const lines = [body];
    for (const sec of sections) {
        if (sec.title) lines.push('', `*${sec.title}*`);
        for (const r of sec.rows) {
            lines.push(r.description ? `${r.title}\n   _${r.description}_` : r.title);
        }
    }
    return lines.join('\n');
}

function renderButtonsAsText(body, buttons) {
    return [body, '', ...buttons.map(b => `• ${b.text}`)].join('\n');
}

module.exports = {
    MAX_QUICK_REPLY,
    newMessageId,
    buildClassicList,
    buildNativeList,
    buildQuickReply,
    buildCtaCopy,
    buildList,
    renderListAsText,
    renderButtonsAsText
};
