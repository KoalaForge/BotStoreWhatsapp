process.env.BOT_TOKEN_ENCRYPTION_KEY = process.env.BOT_TOKEN_ENCRYPTION_KEY || 'a'.repeat(64);

jest.mock('../src/services/payment/cryptoAvailabilityService', () => ({ isEnabledForOwner: jest.fn(async () => false) }));
jest.mock('../src/actions', () => ({
    showPesanan: jest.fn(async () => {}),
    backToProductList: jest.fn(async () => {}),
    handleProductList: jest.fn(async () => {}),
    voucherActions: {
        handleVoucherCodeInput: jest.fn(async () => true),
        handleRemoveVoucher: jest.fn(async () => {}),
        handleApplyVoucherRequest: jest.fn(async () => {})
    },
    handleBuyerNotes: {
        handleBuyerNotesInput: jest.fn(async () => false),
        handleAddBuyerNotes: jest.fn(async () => {})
    },
    handleFlashSaleList: {
        handleFlashSaleNav: jest.fn(async () => false)
    }
}));
jest.mock('../src/actions/showPesanan', () => ({ prepareOrder: jest.fn() }));
jest.mock('../src/command/exportCommand', () => ({
    listProduct: jest.fn(async () => {}),
    voucherCommand: jest.fn(async () => {})
}));
jest.mock('../src/state/voucherState', () => ({
    isAwaitingVoucherCode: jest.fn(async () => false),
    getUserVoucherState: jest.fn(async () => ({ orderAmount: 50000 })),
    updateUserVoucherState: jest.fn(async () => {})
}));
jest.mock('../src/state/buyerNotesState', () => ({}));
jest.mock('../src/services/transactionService', () => ({ getPendingTransaction: jest.fn(async () => null) }));
jest.mock('../src/utils/featureFlags', () => ({ isFeatureEnabled: jest.fn(async () => true) }));

const actions = require('../src/actions');
const command = require('../src/command/exportCommand');
const voucherState = require('../src/state/voucherState');
const screenState = require('../src/state/screenState');
const MessageRouter = require('../src/config/messageRouter');
const registerHandlers = require('../src/config/registerHandlers');
const { buildOrderMenuText } = require('../src/utils/orderMenuText');
const { buildMainMenu } = require('../src/utils/choiceScreens');
const { resolveTap } = require('../src/utils/callbackIds');
const { makeRaw, receive } = require('./helpers/harness');

const USER = '6281234567890';

function newRouter() {
    const router = new MessageRouter();
    registerHandlers(router);
    return router;
}

function onOrderScreen(opts) {
    const { actionMap } = buildOrderMenuText(opts);
    screenState.setScreen(USER, 'ORDER_CONFIRM', { variantCode: 'V-A', productCode: 'P1', actionMap });
}

beforeEach(() => {
    jest.clearAllMocks();
    screenState.clear(USER);
});

describe('order screen numbers follow the menu the buyer sees', () => {
    test('with saldo off, "3" is Voucher', async () => {
        onOrderScreen({ saldoEnabled: false });

        await receive(newRouter(), makeRaw.text('3'));

        expect(actions.voucherActions.handleApplyVoucherRequest)
            .toHaveBeenCalledWith(expect.anything(), 'V-A', 50000);
    });

    test('with saldo off, tapping the Voucher button still applies a voucher', async () => {
        onOrderScreen({ saldoEnabled: false });

        await receive(newRouter(), makeRaw.listTap('order:voucher'));

        expect(actions.voucherActions.handleApplyVoucherRequest).toHaveBeenCalledTimes(1);
    });
});

describe('typed "voucher"', () => {
    test('on the order screen asks for the code', async () => {
        onOrderScreen();

        await receive(newRouter(), makeRaw.text('voucher'));

        expect(actions.voucherActions.handleApplyVoucherRequest)
            .toHaveBeenCalledWith(expect.anything(), 'V-A', 50000);
    });

    test('"voucher KODE" on the order screen applies it directly', async () => {
        onOrderScreen();

        await receive(newRouter(), makeRaw.text('voucher HEMAT10'));

        expect(voucherState.updateUserVoucherState)
            .toHaveBeenCalledWith(USER, { awaitingVoucherCode: true, variantCode: 'V-A' });
        expect(actions.voucherActions.handleVoucherCodeInput)
            .toHaveBeenCalledWith(expect.anything(), 'HEMAT10');
    });

    test('elsewhere lists the vouchers', async () => {
        await receive(newRouter(), makeRaw.text('voucher'));

        expect(command.voucherCommand).toHaveBeenCalledTimes(1);
    });
});

describe('main menu', () => {
    const rowIds = opts => buildMainMenu({ products: [], flashActive: false, ...opts })
        .sections[0].rows.map(r => r.rowId);

    test('has a voucher row only when a voucher is usable', () => {
        expect(rowIds({ voucherActive: true })).toContain('menu:voucher');
        expect(rowIds({})).not.toContain('menu:voucher');
    });

    test('tapping it opens the voucher list', () => {
        expect(resolveTap('menu:voucher', null)).toEqual({ text: '.vouchers' });
    });
});
