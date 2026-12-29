jest.mock('../src/database/models/transactionModels', () => ({ findOne: jest.fn(), create: jest.fn() }));
jest.mock('../src/database/models/orderTransactionItemsModels', () => ({ create: jest.fn() }));
jest.mock('../src/repositories/TransactionRepository', () => ({}));
jest.mock('../src/repositories/BotUserBalanceRepository', () => ({}));
jest.mock('../src/services/balanceFacade', () => ({}), { virtual: true });
jest.mock('../src/utils/addStocks', () => ({}));
jest.mock('../src/services/modeService', () => ({ isSingleMode: () => false, isMultiMode: () => true }));
jest.mock('../src/utils/generateTransactionId', () => ({
    generateTransactionId: jest.fn(),
    generatePlatformTransactionId: jest.fn(async () => 'PLATFORM-NEW')
}));

const TransactionModel = require('../src/database/models/transactionModels');
const ItemModel = require('../src/database/models/orderTransactionItemsModels');
const transactionService = require('../src/services/transactionService');

const source = { transactionId: 'OWNER-1', transaction_type: 'product' };
const items = [{ codeVariant: 'v', quantity: 1, unitPrice: 10, stockItems: [], productInfo: {} }];

beforeEach(() => jest.clearAllMocks());

test('a retried delivery reuses the platform record instead of booking the sale twice', async () => {
    TransactionModel.findOne.mockResolvedValue({ transactionId: 'PLATFORM-OLD' });

    const record = await transactionService.createPlatformRecord(source, { items });

    expect(record.transactionId).toBe('PLATFORM-OLD');
    expect(TransactionModel.findOne).toHaveBeenCalledWith(
        { platform_reference: 'OWNER-1', transaction_type: 'product', ownerId: null, botId: null }
    );
    expect(TransactionModel.create).not.toHaveBeenCalled();
    expect(ItemModel.create).not.toHaveBeenCalled();
});

test('the first delivery books it', async () => {
    TransactionModel.findOne.mockResolvedValue(null);
    TransactionModel.create.mockResolvedValue({ _id: 'r1', transactionId: 'PLATFORM-NEW' });

    await transactionService.createPlatformRecord(source, { items });

    expect(TransactionModel.create).toHaveBeenCalledTimes(1);
    expect(ItemModel.create).toHaveBeenCalledTimes(1);
});
