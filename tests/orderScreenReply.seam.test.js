jest.mock('../src/utils/buttonMode', () => ({
    shouldUseButtons: jest.fn(),
    getFormat: jest.fn(() => 'classicList')
}));
jest.mock('../src/utils/bannerResolver', () => ({
    sendWithBanner: jest.fn(async (ctx, text) => ctx.reply(text))
}));

const buttonMode = require('../src/utils/buttonMode');
const WaCtx = require('../src/whatsapp/WaCtx');
const { replyOrderScreen } = require('../src/utils/orderScreenReply');
const { createFakeSock, makeRaw } = require('./helpers/harness');

const ORDER = { data: '*Order*\nTotal Rp 1.000', menuText: '\n\n*1.* Bayar QRIS\n_Ketik nomor untuk memilih_' };

describe('replyOrderScreen', () => {
    test('text mode: identical to the old numbered screen', async () => {
        buttonMode.shouldUseButtons.mockResolvedValue(false);
        const sock = createFakeSock();
        const ctx = new WaCtx(sock, makeRaw.text('2'), null);
        await replyOrderScreen(ctx, { ...ORDER, saldoEnabled: true });
        expect(sock.sent).toHaveLength(1);
        expect(sock.sent[0].content.text).toBe(`${ORDER.data}${ORDER.menuText}`);
    });

    test('button mode: order detail in the body, actions as list rows, no duplicated numbered menu', async () => {
        buttonMode.shouldUseButtons.mockResolvedValue(true);
        const sock = createFakeSock();
        const ctx = new WaCtx(sock, makeRaw.text('2'), null);
        await replyOrderScreen(ctx, { ...ORDER, saldoEnabled: true, voucherCode: null, buyerNotes: null });
        const list = sock.sent[0].message.listMessage;
        expect(list.description).toContain('Total Rp 1.000');
        expect(list.description).not.toContain('*1.* Bayar QRIS');
        expect(list.sections[0].rows.map(r => r.rowId)).toEqual([
            'order:qris', 'order:saldo', 'order:qty', 'order:voucher', 'order:notes', 'nav:back'
        ]);
    });

    test('button mode send failure → the old numbered screen is sent', async () => {
        buttonMode.shouldUseButtons.mockResolvedValue(true);
        const sock = createFakeSock();
        sock.relayMessage = async () => { throw new Error('nope'); };
        const ctx = new WaCtx(sock, makeRaw.text('2'), null);
        await replyOrderScreen(ctx, { ...ORDER, saldoEnabled: true });
        expect(sock.sent).toHaveLength(1);
        expect(sock.sent[0].content.text).toBe(`${ORDER.data}${ORDER.menuText}`);
    });
});
