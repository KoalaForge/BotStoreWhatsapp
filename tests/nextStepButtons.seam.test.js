jest.mock('../src/utils/buttonMode', () => ({
    shouldUseButtons: jest.fn(async () => true),
    getFormat: jest.fn(() => 'quickReply')
}));
jest.mock('../src/services/transactionService', () => ({
    getPendingTransaction: jest.fn(async () => null),
    cancelTransaction: jest.fn(async () => {})
}));
jest.mock('../src/state/voucherState', () => ({ updateUserVoucherState: jest.fn(async () => {}) }));
jest.mock('../src/services/orderService', () => ({}));

const buttonMode = require('../src/utils/buttonMode');
const cancelOrder = require('../src/actions/cancelOrder');
const cancelTopUp = require('../src/actions/cancelTopUp');
const applyVoucherRequest = require('../src/actions/applyVoucherRequest');
const WaCtx = require('../src/whatsapp/WaCtx');
const { createFakeSock, makeRaw } = require('./helpers/harness');

const run = async (fn, ...args) => {
    const sock = createFakeSock();
    await fn(new WaCtx(sock, makeRaw.text('batal'), null), ...args);
    return sock.sent;
};
const ids = (sent) => JSON.stringify(sent[0].message);

beforeEach(() => buttonMode.shouldUseButtons.mockResolvedValue(true));

test('cancelled order offers Lihat Produk / Saldo', async () => {
    const sent = await run(cancelOrder);
    expect(ids(sent)).toContain('Pesanan berhasil dibatalkan');
    expect(ids(sent)).toContain('menu:main');
});

test('cancelled top-up offers Top Up lagi / Lihat Produk', async () => {
    const sent = await run(cancelTopUp);
    expect(ids(sent)).toContain('Top-Up berhasil dibatalkan');
    expect(ids(sent)).toContain('menu:saldo');
});

test('voucher prompt has a Batal button that types batal', async () => {
    const sent = await run(applyVoucherRequest, 'V1', 2);
    expect(ids(sent)).toContain('Masukkan Kode Voucher');
    expect(ids(sent)).toContain('nav:cancel');
});

test('text mode: the same plain messages as before', async () => {
    buttonMode.shouldUseButtons.mockResolvedValue(false);
    expect((await run(cancelOrder))[0].content.text).toBe('Pesanan berhasil dibatalkan.');
    expect((await run(cancelTopUp))[0].content.text).toBe('Top-Up berhasil dibatalkan.');
    expect((await run(applyVoucherRequest, 'V1', 2))[0].content.text).toContain('Masukkan Kode Voucher');
});
