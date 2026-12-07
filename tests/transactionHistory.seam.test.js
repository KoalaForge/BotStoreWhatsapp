jest.mock('../src/utils/buttonMode', () => ({
    shouldUseButtons: jest.fn(async () => true),
    getFormat: jest.fn(() => 'quickReply')
}));
jest.mock('../src/repositories/TransactionRepository', () => ({ find: jest.fn() }));
jest.mock('../src/repositories/ProductVariantRepository', () => ({ findByCodeVariant: jest.fn(async () => null) }));
jest.mock('../src/repositories/ProductRepository', () => ({ findByCode: jest.fn(async () => null) }));
jest.mock('../src/services/resellerService', () => ({ resolveVariantFromCallback: jest.fn(async () => null) }));

const buttonMode = require('../src/utils/buttonMode');
const txRepo = require('../src/repositories/TransactionRepository');
const history = require('../src/command/publicCommand/transactionHistory');
const WaCtx = require('../src/whatsapp/WaCtx');
const { createFakeSock, makeRaw } = require('./helpers/harness');

const run = async (fn) => {
    const sock = createFakeSock();
    await fn(new WaCtx(sock, makeRaw.text('riwayat'), null));
    return sock.sent;
};
const tx = { transactionId: 'TX1', totalPrice: 5000, createdAt: new Date(), orderQuantity: 1 };

beforeEach(() => {
    buttonMode.shouldUseButtons.mockResolvedValue(true);
    txRepo.find.mockResolvedValue([tx]);
});

test('riwayat shows Pembelian / Deposit buttons that map to typed commands', async () => {
    const sent = await run(history.showTransactionHistory);
    expect(sent[0].via).toBe('relayMessage');
    const s = JSON.stringify(sent[0].message);
    expect(s).toContain('hist:pembelian');
    expect(s).toContain('hist:deposit');
});

test('riwayat in text mode keeps the typed instructions', async () => {
    buttonMode.shouldUseButtons.mockResolvedValue(false);
    const sent = await run(history.showTransactionHistory);
    expect(sent[0].via).toBe('sendMessage');
    expect(sent[0].content.text).toMatch(/riwayat pembelian/i);
});

test('purchase list ends with an export-all button', async () => {
    const sent = await run(history.showPurchaseHistory);
    expect(JSON.stringify(sent[0].message)).toContain('hist:pembelian-all');
    expect(JSON.stringify(sent[0].message)).toContain('TX1');
});

test('deposit list ends with an export-all button', async () => {
    const sent = await run(history.showDepositHistory);
    expect(JSON.stringify(sent[0].message)).toContain('hist:deposit-all');
});

test('empty history stays plain text', async () => {
    txRepo.find.mockResolvedValue([]);
    const sent = await run(history.showPurchaseHistory);
    expect(sent[0].via).toBe('sendMessage');
});

test('a long purchase list is sent whole as text, then the export button', async () => {
    txRepo.find.mockResolvedValue(Array.from({ length: 10 }, (_, i) => ({ ...tx, transactionId: `TX-LONG-${i}-${'X'.repeat(20)}` })));
    const sent = await run(history.showPurchaseHistory);
    expect(sent[0].via).toBe('sendMessage');
    expect(sent[0].content.text).toContain('TX-LONG-9');
    expect(JSON.stringify(sent[1].message)).toContain('hist:pembelian-all');
});
