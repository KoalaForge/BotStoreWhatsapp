jest.mock('../src/utils/buttonMode', () => ({
    shouldUseButtons: jest.fn(),
    getFormat: jest.fn(() => 'classicList')
}));

const buttonMode = require('../src/utils/buttonMode');
const WaCtx = require('../src/whatsapp/WaCtx');
const { createFakeSock, makeRaw, DM, GROUP } = require('./helpers/harness');

const sections = [{
    title: 'Produk',
    rows: [
        { rowId: 'n:PRODUCT_LIST:1', title: '1. Canva Pro', description: 'Rp 1.000 | Stok 5' },
        { rowId: 'n:PRODUCT_LIST:2', title: '2. Netflix', description: 'Rp 30.000 | Stok 0' }
    ]
}];

function dmCtx(sock) {
    return new WaCtx(sock, makeRaw.text('menu'), null);
}

describe('replyWithList', () => {
    beforeEach(() => buttonMode.shouldUseButtons.mockReset());

    test('button mode off → sends the supplied text fallback, no interactive message', async () => {
        buttonMode.shouldUseButtons.mockResolvedValue(false);
        const sock = createFakeSock();
        await dmCtx(sock).replyWithList('Pilih produk', 'Pilih Disini', sections, {
            fallbackText: 'TEKS BERNOMOR'
        });
        expect(sock.sent).toHaveLength(1);
        expect(sock.sent[0].via).toBe('sendMessage');
        expect(sock.sent[0].content.text).toBe('TEKS BERNOMOR');
    });

    test('button mode off and no fallbackText → numbered text built from the rows', async () => {
        buttonMode.shouldUseButtons.mockResolvedValue(false);
        const sock = createFakeSock();
        await dmCtx(sock).replyWithList('Pilih produk', 'Pilih Disini', sections);
        const text = sock.sent[0].content.text;
        expect(text).toContain('Pilih produk');
        expect(text).toContain('1. Canva Pro');
        expect(text).toContain('2. Netflix');
    });

    test('button mode on → classic list relayed with the biz list node', async () => {
        buttonMode.shouldUseButtons.mockResolvedValue(true);
        const sock = createFakeSock();
        await dmCtx(sock).replyWithList('Silakan pilih produk', 'Pilih Disini', sections, {
            footer: 'Ketuk item'
        });
        expect(sock.sent).toHaveLength(1);
        const out = sock.sent[0];
        expect(out.via).toBe('relayMessage');
        expect(out.jid).toBe(DM);
        const list = out.message.listMessage;
        expect(list.description).toBe('Silakan pilih produk');
        expect(list.buttonText).toBe('Pilih Disini');
        expect(list.footerText).toBe('Ketuk item');
        expect(list.sections[0].rows.map(r => r.rowId)).toEqual(['n:PRODUCT_LIST:1', 'n:PRODUCT_LIST:2']);
        const biz = out.options.additionalNodes.find(n => n.tag === 'biz');
        expect(biz.content[0]).toMatchObject({ tag: 'list', attrs: { type: 'product_list', v: '2' } });
        expect(typeof out.options.messageId).toBe('string');
    });

    test('button mode body does not repeat the full numbered list', async () => {
        buttonMode.shouldUseButtons.mockResolvedValue(true);
        const sock = createFakeSock();
        await dmCtx(sock).replyWithList('Silakan pilih produk', 'Pilih Disini', sections);
        expect(sock.sent[0].message.listMessage.description).not.toContain('1. Canva Pro');
    });

    test('relay failure falls back to the text message', async () => {
        buttonMode.shouldUseButtons.mockResolvedValue(true);
        const sock = createFakeSock();
        sock.relayMessage = async () => { throw new Error('boom'); };
        await dmCtx(sock).replyWithList('Pilih', 'Pilih Disini', sections, { fallbackText: 'TEKS' });
        expect(sock.sent).toHaveLength(1);
        expect(sock.sent[0].via).toBe('sendMessage');
        expect(sock.sent[0].content.text).toBe('TEKS');
    });

    test('group chat never gets an interactive message', async () => {
        buttonMode.shouldUseButtons.mockResolvedValue(true);
        const sock = createFakeSock();
        const ctx = new WaCtx(sock, makeRaw.text('.list', { jid: GROUP, participant: DM }), null);
        await ctx.replyWithList('Pilih', 'Pilih Disini', sections, { fallbackText: 'TEKS' });
        expect(sock.sent.every(s => s.via === 'sendMessage')).toBe(true);
    });
});

describe('replyWithButtons', () => {
    beforeEach(() => buttonMode.shouldUseButtons.mockReset());

    test('button mode on → native quick_reply buttons (max 3 shown per message)', async () => {
        buttonMode.shouldUseButtons.mockResolvedValue(true);
        buttonMode.getFormat.mockReturnValue('quickReply');
        const sock = createFakeSock();
        await dmCtx(sock).replyWithButtons('Konfirmasi?', [
            { id: 'pay:confirm', text: 'Ya, Bayar' },
            { id: 'pay:cancel', text: 'Batal' }
        ], { fallbackText: 'Ketik 1 atau 2' });
        const out = sock.sent[0];
        expect(out.via).toBe('relayMessage');
        const flow = out.message.viewOnceMessage.message.interactiveMessage.nativeFlowMessage;
        expect(flow.buttons.map(b => b.name)).toEqual(['quick_reply', 'quick_reply']);
        expect(JSON.parse(flow.buttons[0].buttonParamsJson)).toEqual({ display_text: 'Ya, Bayar', id: 'pay:confirm' });
        expect(out.message.viewOnceMessage.message.interactiveMessage.body.text).toBe('Konfirmasi?');
        const biz = out.options.additionalNodes.find(n => n.tag === 'biz');
        expect(biz).toBeDefined();
    });

    test('buttons format "list" (default) → verified classic list, one row per button', async () => {
        buttonMode.shouldUseButtons.mockResolvedValue(true);
        buttonMode.getFormat.mockImplementation((kind) => (kind === 'buttons' ? 'list' : 'classicList'));
        const sock = createFakeSock();
        await dmCtx(sock).replyWithButtons('Riwayat?', [
            { id: 'hist:pembelian', text: 'Pembelian' },
            { id: 'hist:deposit', text: 'Deposit' }
        ]);
        const list = sock.sent[0].message.listMessage;
        expect(list).toBeDefined();
        expect(list.sections[0].rows.map(r => r.rowId)).toEqual(['hist:pembelian', 'hist:deposit']);
        expect(list.description).toBe('Riwayat?');
    });

    test('button mode off → text fallback', async () => {
        buttonMode.shouldUseButtons.mockResolvedValue(false);
        const sock = createFakeSock();
        await dmCtx(sock).replyWithButtons('Konfirmasi?', [{ id: 'pay:confirm', text: 'Ya' }], {
            fallbackText: 'Ketik 1 atau 2'
        });
        expect(sock.sent[0].via).toBe('sendMessage');
        expect(sock.sent[0].content.text).toBe('Ketik 1 atau 2');
    });
});
