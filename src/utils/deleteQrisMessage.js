'use strict';

const clc = require('cli-color');
const { withRetry } = require('./waRetry');

/**
 * Delete (for everyone) the QR payment bubble of a transaction. Used when the
 * payment is cancelled, expires or is paid, so the stale QR never lingers.
 * Never throws: the caller must still finish cancelling/delivering.
 *
 * @param {Object} sock - Baileys socket
 * @param {{transactionId: string, chatId?: string, messageId?: string}} transaction
 * @returns {Promise<boolean>} true when a delete was sent
 */
async function deleteQrisMessage(sock, transaction) {
    const { chatId, messageId } = transaction || {};
    // '0' is the placeholder stored when the QR send did not return a key.
    if (!sock || !chatId || !messageId || messageId === '0') return false;
    try {
        await withRetry(() => sock.sendMessage(chatId, {
            delete: { remoteJid: chatId, id: messageId, fromMe: true }
        }));
        return true;
    } catch (err) {
        console.warn(clc.yellow.bold('[ WARN ]') + ` Could not delete QR message for ${transaction.transactionId}: ${err.message}`);
        return false;
    }
}

module.exports = { deleteQrisMessage };
