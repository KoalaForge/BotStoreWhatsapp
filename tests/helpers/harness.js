'use strict';

/**
 * Seam harness: raw Baileys message in -> everything the bot sent out.
 *
 * createFakeSock() records sendMessage and relayMessage calls (payload, extra
 * nodes). makeRaw.* build raw Baileys-shaped incoming messages for DM/group,
 * text and tap replies. receive() runs one through the REAL WaCtx and the
 * given MessageRouter.
 */

const WaCtx = require('../../src/whatsapp/WaCtx');

process.env.WA_HUMANIZE_DISABLED = 'true';

function createFakeSock() {
    const sent = [];
    const sock = {
        sent,
        ws: { isOpen: true },
        async sendMessage(jid, content, options) {
            sent.push({ via: 'sendMessage', jid, content, options });
            return { key: { remoteJid: jid, fromMe: true, id: `FAKE${sent.length}` } };
        },
        async relayMessage(jid, message, options) {
            sent.push({ via: 'relayMessage', jid, message, options });
            return options?.messageId || `FAKE${sent.length}`;
        },
        async presenceSubscribe() {},
        async sendPresenceUpdate() {},
        async readMessages() {}
    };
    return sock;
}

const DM = '6281234567890@s.whatsapp.net';
const GROUP = '120363000000000000@g.us';

function base(content, { jid = DM, participant } = {}) {
    return {
        key: { remoteJid: jid, fromMe: false, id: 'IN1', ...(participant ? { participant } : {}) },
        pushName: 'Tester',
        message: content
    };
}

const makeRaw = {
    text: (text, opts) => base({ conversation: text }, opts),
    listTap: (rowId, title = 'Pilihan', opts) => base({
        listResponseMessage: { title, singleSelectReply: { selectedRowId: rowId } }
    }, opts),
    buttonTap: (id, text = 'Tombol', opts) => base({
        buttonsResponseMessage: { selectedButtonId: id, selectedDisplayText: text }
    }, opts),
    flowTap: (id, text = 'Tombol', opts) => base({
        interactiveResponseMessage: {
            nativeFlowResponseMessage: {
                name: 'quick_reply',
                paramsJson: JSON.stringify({ id, display_text: text }),
                version: 2
            }
        }
    }, opts)
};

async function receive(router, raw, { sock = createFakeSock(), botId = null, prepare } = {}) {
    const ctx = new WaCtx(sock, raw, botId);
    if (prepare) prepare(ctx);
    const handled = await router.route(ctx);
    return { ctx, sock, handled, sent: sock.sent };
}

module.exports = { createFakeSock, makeRaw, receive, DM, GROUP };
