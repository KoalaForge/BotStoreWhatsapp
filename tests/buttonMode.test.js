jest.mock('../src/services/settingsService', () => ({ getSettings: jest.fn() }));
jest.mock('../src/state/uiModeState', () => ({ getMode: jest.fn() }));

const settingsService = require('../src/services/settingsService');
const uiModeState = require('../src/state/uiModeState');
const { shouldUseButtons } = require('../src/utils/buttonMode');

const dm = { isGroup: false };

describe('shouldUseButtons — buttons are on by default, users and owner can turn them off', () => {
    beforeEach(() => {
        delete process.env.BUTTON_DEFAULT_MODE;
        settingsService.getSettings.mockReset().mockResolvedValue({});
        uiModeState.getMode.mockReset().mockResolvedValue(null);
    });

    test('DM, nothing configured → buttons', async () => {
        expect(await shouldUseButtons(dm)).toBe(true);
    });

    test('groups never get buttons', async () => {
        expect(await shouldUseButtons({ isGroup: true })).toBe(false);
    });

    test('owner switch off (useButtons false) → text', async () => {
        settingsService.getSettings.mockResolvedValue({ useButtons: false });
        expect(await shouldUseButtons(dm)).toBe(false);
    });

    test('user chose teks → text', async () => {
        uiModeState.getMode.mockResolvedValue('teks');
        expect(await shouldUseButtons(dm)).toBe(false);
    });

    test('user chose tombol beats a teks platform default', async () => {
        process.env.BUTTON_DEFAULT_MODE = 'teks';
        uiModeState.getMode.mockResolvedValue('tombol');
        expect(await shouldUseButtons(dm)).toBe(true);
    });

    test('BUTTON_DEFAULT_MODE=teks makes text the default for users who never chose', async () => {
        process.env.BUTTON_DEFAULT_MODE = 'teks';
        expect(await shouldUseButtons(dm)).toBe(false);
    });

    test('settings lookup failure → text', async () => {
        settingsService.getSettings.mockRejectedValue(new Error('db'));
        expect(await shouldUseButtons(dm)).toBe(false);
    });
});

describe('getFormat defaults', () => {
    const { getFormat } = require('../src/utils/buttonMode');
    afterEach(() => { delete process.env.BUTTON_FORMAT_BUTTONS; delete process.env.BUTTON_FORMAT_LIST; });

    test('lists use the device-verified classic list; buttons render as that list too', () => {
        expect(getFormat('list')).toBe('classicList');
        expect(getFormat('buttons')).toBe('list');
    });

    test('quickReply stays available through env', () => {
        process.env.BUTTON_FORMAT_BUTTONS = 'quickReply';
        expect(getFormat('buttons')).toBe('quickReply');
    });
});
