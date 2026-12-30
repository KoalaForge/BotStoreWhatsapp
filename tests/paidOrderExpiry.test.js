process.env.BOT_TOKEN_ENCRYPTION_KEY = process.env.BOT_TOKEN_ENCRYPTION_KEY || 'a'.repeat(64);

jest.mock('../src/repositories/TransactionRepository', () => ({ findAllUnscoped: jest.fn(), expireTransaction: jest.fn(), updateOne: jest.fn() }));
jest.mock('../src/services/repositoryContext', () => ({ createContext: jest.fn(async () => ({})) }));
jest.mock('../src/services/waPaymentTriggerService', () => ({ backfillSettlementIfMissing: jest.fn() }));
jest.mock('../src/services/waTransactionDeliveryService', () => ({ deliverTransaction: jest.fn() }));
jest.mock('../src/services/orderTransactionItemService', () => ({ getTransactionItems: jest.fn(async () => []) }));
jest.mock('../src/utils/transactionItemsHelper', () => ({ markFlashSoldCompat: jest.fn(async () => {}), restoreStockCompat: jest.fn() }));
jest.mock('../src/services/modeService', () => ({ isSingleMode: () => true, isMultiMode: () => false }));
jest.mock('../src/utils/deleteQrisMessage', () => ({ deleteQrisMessage: jest.fn() }));

const repo = require('../src/repositories/TransactionRepository');
const { deliverTransaction } = require('../src/services/waTransactionDeliveryService');
const ProcessingTransaction = require('../ProcessTransaction');

test('a paid order waiting for delivery is retried, never expired', async () => {
    repo.findAllUnscoped.mockResolvedValue([{
        transactionId: 'TRX-1', isSuccess: true, isDelivered: false, isCanceled: false, chatId: '628',
        formattedDate: '2020-01-01 00:00:00', updatedAt: new Date('2020-01-01'), transaction_type: 'product'
    }]);

    await ProcessingTransaction({ sendMessage: jest.fn() });

    expect(repo.expireTransaction).not.toHaveBeenCalled();
    expect(deliverTransaction).toHaveBeenCalledTimes(1);
});
