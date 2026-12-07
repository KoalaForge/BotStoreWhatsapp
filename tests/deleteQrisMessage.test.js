jest.mock('../src/utils/waRetry', () => ({ withRetry: (fn) => fn() }));
const { deleteQrisMessage } = require('../src/utils/deleteQrisMessage');

const tx = { transactionId: 'TRX1', chatId: '72494920765542@lid', messageId: '3EB0ABC' };
const fakeSock = () => ({ sent: [], async sendMessage(jid, content) { this.sent.push({ jid, content }); return {}; } });

describe('deleteQrisMessage', () => {
    test('deletes the stored QR bubble for everyone, keyed to the chat it was sent in', async () => {
        const sock = fakeSock();
        expect(await deleteQrisMessage(sock, tx)).toBe(true);
        expect(sock.sent).toEqual([{
            jid: '72494920765542@lid',
            content: { delete: { remoteJid: '72494920765542@lid', id: '3EB0ABC', fromMe: true } }
        }]);
    });

    test('no stored id (or the "0" placeholder) → nothing to delete, nothing sent', async () => {
        const sock = fakeSock();
        expect(await deleteQrisMessage(sock, { ...tx, messageId: undefined })).toBe(false);
        expect(await deleteQrisMessage(sock, { ...tx, messageId: '0' })).toBe(false);
        expect(await deleteQrisMessage(sock, { ...tx, chatId: undefined })).toBe(false);
        expect(sock.sent).toHaveLength(0);
    });

    test('a failing delete never throws (caller still cancels / delivers)', async () => {
        const sock = { sendMessage: async () => { throw new Error('boom'); } };
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
        await expect(deleteQrisMessage(sock, tx)).resolves.toBe(false);
        warn.mockRestore();
    });
});
