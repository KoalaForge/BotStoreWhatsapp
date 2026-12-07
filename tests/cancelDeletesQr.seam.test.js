jest.mock('../src/utils/buttonMode', () => ({ shouldUseButtons: jest.fn(async () => false), getFormat: jest.fn(() => 'list') }));
jest.mock('../src/utils/waRetry', () => ({ withRetry: (fn) => fn() }));
jest.mock('../src/services/transactionService', () => ({
    getPendingTransaction: jest.fn(),
    cancelTransaction: jest.fn(async () => {})
}));

const transactionService = require('../src/services/transactionService');
const cancelOrder = require('../src/actions/cancelOrder');
const cancelTopUp = require('../src/actions/cancelTopUp');
const WaCtx = require('../src/whatsapp/WaCtx');
const { createFakeSock, makeRaw } = require('./helpers/harness');

const pending = { transactionId: 'TRX1', chatId: '6281234567890@s.whatsapp.net', messageId: '3EBQR1' };
const deletes = (sock) => sock.sent.filter(s => s.content?.delete);

beforeEach(() => transactionService.getPendingTransaction.mockResolvedValue(pending));

test.each([['order', cancelOrder], ['top-up', cancelTopUp]])('cancelled %s removes the QR bubble before confirming', async (_n, action) => {
    const sock = createFakeSock();
    await action(new WaCtx(sock, makeRaw.text('batal'), null));
    expect(transactionService.cancelTransaction).toHaveBeenCalled();
    expect(deletes(sock)).toHaveLength(1);
    expect(deletes(sock)[0].content.delete.id).toBe('3EBQR1');
});

test('nothing pending: nothing deleted', async () => {
    transactionService.getPendingTransaction.mockResolvedValue(null);
    const sock = createFakeSock();
    await cancelOrder(new WaCtx(sock, makeRaw.text('batal'), null));
    expect(deletes(sock)).toHaveLength(0);
});
