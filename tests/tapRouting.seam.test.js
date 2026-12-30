jest.mock('../src/services/payment/cryptoAvailabilityService', () => ({ isEnabledForOwner: jest.fn(async () => false) }));
jest.mock('../src/actions', () => ({
    showPesanan: jest.fn(async () => {}),
    payWithQris: jest.fn(async () => {}),
    handlePayWithBalance: jest.fn(async () => {}),
    confirmPayBalance: jest.fn(async () => {}),
    backToProductList: jest.fn(async () => {}),
    handleProductList: jest.fn(async () => {}),
    handleProductVariantRefresh: jest.fn(async () => {}),
    handleTopUpNominal: jest.fn(async () => {}),
    handleSaldoButton: jest.fn(async () => {}),
    plusMinesStockProduct: jest.fn(async () => {}),
    cancelOrder: jest.fn(async () => {}),
    cancelTopUp: jest.fn(async () => {}),
    handleProductRating: jest.fn(async () => ({ terminal: true })),
    voucherActions: {
        handleVoucherCodeInput: jest.fn(async () => false),
        handleRemoveVoucher: jest.fn(async () => {}),
        handleApplyVoucherRequest: jest.fn(async () => {})
    },
    handleBuyerNotes: {
        handleBuyerNotesInput: jest.fn(async () => false),
        handleAddBuyerNotes: jest.fn(async () => {})
    },
    handleFlashSaleList: {
        handleFlashSaleNav: jest.fn(async () => false),
        handleFlashSaleSelect: jest.fn(async () => true)
    }
}));
jest.mock('../src/actions/showPesanan', () => ({ prepareOrder: jest.fn() }));
jest.mock('../src/command/exportCommand', () => ({
    listProduct: jest.fn(async () => {}),
    saldoCommand: jest.fn(async () => {}),
    flashSaleCommand: jest.fn(async () => {}),
    helpCommand: jest.fn(async () => {}),
    handleSnkInput: jest.fn(),
    handleStockDataInput: jest.fn(),
    handleDelStockDataInput: jest.fn(),
    transactionHistory: {
        showTransactionHistory: jest.fn(async () => {}),
        showPurchaseHistory: jest.fn(async () => {}),
        showDepositHistory: jest.fn(async () => {}),
        exportPurchaseHistory: jest.fn(async () => {}),
        exportDepositHistory: jest.fn(async () => {})
    }
}));
jest.mock('../src/state/voucherState', () => ({ isAwaitingVoucherCode: jest.fn(async () => false), getUserVoucherState: jest.fn(async () => null) }));
jest.mock('../src/state/buyerNotesState', () => ({}));
jest.mock('../src/services/transactionService', () => ({ getPendingTransaction: jest.fn(async () => null) }));
jest.mock('../src/utils/featureFlags', () => ({ isFeatureEnabled: jest.fn(async () => true) }));

const actions = require('../src/actions');
const command = require('../src/command/exportCommand');
const screenState = require('../src/state/screenState');
const MessageRouter = require('../src/config/messageRouter');
const registerHandlers = require('../src/config/registerHandlers');
const { makeRaw, receive } = require('./helpers/harness');

const USER = '6281234567890'; // WaCtx.from for the harness DM

function newRouter() {
    const router = new MessageRouter();
    registerHandlers(router);
    return router;
}

describe('tap → same handler as the typed number (seam)', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        screenState.clear(USER);
    });

    test('variant list tap runs the same path as typing the number', async () => {
        const items = [{ code: 'V-A' }, { code: 'V-B' }, { code: 'V-C' }];
        screenState.setScreen(USER, 'VARIANT_SELECT', { productCode: 'P1', variantItems: items });

        await receive(newRouter(), makeRaw.listTap('n:VARIANT_SELECT:2'));
        expect(actions.showPesanan).toHaveBeenCalledTimes(1);
        const tapMatch = actions.showPesanan.mock.calls[0][0].match;
        expect(tapMatch).toEqual(['2', 'V-B']);
        expect(screenState.getScreen(USER).screen).toBe('ORDER_CONFIRM');

        // identical result when the user types "2" instead
        jest.clearAllMocks();
        screenState.setScreen(USER, 'VARIANT_SELECT', { productCode: 'P1', variantItems: items });
        await receive(newRouter(), makeRaw.text('2'));
        expect(actions.showPesanan.mock.calls[0][0].match).toEqual(tapMatch);
    });

    test('order confirmation buttons map to the same actions as 1 and 2', async () => {
        screenState.setScreen(USER, 'ORDER_CONFIRM', { variantCode: 'V-A', productCode: 'P1' });
        await receive(newRouter(), makeRaw.flowTap('order:qris', 'Bayar QRIS'));
        expect(actions.payWithQris).toHaveBeenCalledTimes(1);

        screenState.setScreen(USER, 'ORDER_CONFIRM', { variantCode: 'V-A', productCode: 'P1' });
        await receive(newRouter(), makeRaw.buttonTap('order:saldo', 'Bayar Saldo'));
        expect(actions.handlePayWithBalance).toHaveBeenCalledTimes(1);
        expect(screenState.getScreen(USER).screen).toBe('PAY_BALANCE_CONFIRM');
    });

    test('product row opens that product by code (no dependence on list position)', async () => {
        await receive(newRouter(), makeRaw.listTap('prod:CANVA-PRO'));
        expect(actions.handleProductList).toHaveBeenCalledTimes(1);
        expect(actions.handleProductList.mock.calls[0][0].callbackData).toBe('prod:CANVA-PRO');
    });

    test('variant row picks the same variant as typing its number', async () => {
        screenState.setScreen(USER, 'VARIANT_SELECT', {
            productCode: 'P1',
            variantItems: [{ code: 'V-A' }, { code: 'V-B' }]
        });
        await receive(newRouter(), makeRaw.listTap('var:V-B'));
        expect(actions.showPesanan.mock.calls[0][0].match).toEqual(['2', 'V-B']);
    });

    test('menu taps behave like the typed keywords', async () => {
        await receive(newRouter(), makeRaw.listTap('menu:saldo'));
        expect(command.saldoCommand).toHaveBeenCalledTimes(1);

        await receive(newRouter(), makeRaw.listTap('menu:flash'));
        expect(command.flashSaleCommand).toHaveBeenCalledTimes(1);

        await receive(newRouter(), makeRaw.listTap('menu:main'));
        expect(actions.backToProductList).toHaveBeenCalledTimes(1);
    });

    test('top-up preset tap runs the top-up nominal handler', async () => {
        await receive(newRouter(), makeRaw.flowTap('topup:50000'));
        expect(actions.handleTopUpNominal).toHaveBeenCalledTimes(1);
        expect(actions.handleTopUpNominal.mock.calls[0][0].callbackData).toBe('topup-50000');
    });

    test('stale tap (user moved on) gets the fresh menu, not an error or a wrong action', async () => {
        screenState.setScreen(USER, 'ORDER_CONFIRM', { variantCode: 'V-A', productCode: 'P1' });
        const { sock } = await receive(newRouter(), makeRaw.listTap('n:VARIANT_SELECT:3'));
        expect(actions.showPesanan).not.toHaveBeenCalled();
        expect(actions.backToProductList).toHaveBeenCalledTimes(1);
        expect(sock.sent[0].content.text).toMatch(/kedaluwarsa/i);
    });

    test('tap after the 15-minute session expired is stale', async () => {
        const { sock } = await receive(newRouter(), makeRaw.flowTap('order:qris'));
        expect(actions.payWithQris).not.toHaveBeenCalled();
        expect(actions.backToProductList).toHaveBeenCalledTimes(1);
        expect(sock.sent[0].content.text).toMatch(/kedaluwarsa/i);
    });

    test('unknown tap id is ignored quietly', async () => {
        const { handled, sock } = await receive(newRouter(), makeRaw.listTap('mystery:42'));
        expect(handled).toBe(false);
        expect(sock.sent).toHaveLength(0);
        expect(command.listProduct).not.toHaveBeenCalled();
    });

    test('typed commands and numbers still work exactly as before', async () => {
        screenState.setScreen(USER, 'ORDER_CONFIRM', { variantCode: 'V-A', productCode: 'P1' });
        await receive(newRouter(), makeRaw.text('1'));
        expect(actions.payWithQris).toHaveBeenCalledTimes(1);

        await receive(newRouter(), makeRaw.text('saldo'));
        expect(command.saldoCommand).toHaveBeenCalledTimes(1);
    });
});
