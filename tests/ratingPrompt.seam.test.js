jest.mock('../src/utils/buttonMode', () => ({
    shouldUseButtons: jest.fn(async () => true),
    getFormat: jest.fn(() => 'classicList')
}));
jest.mock('../src/services/ratingApiService', () => ({
    isConfigured: () => true,
    claimPrompt: jest.fn(async () => true)
}));
jest.mock('../src/services/settingsService', () => ({ getSettingsByBotId: jest.fn(async () => ({})) }));
jest.mock('../src/state/screenState', () => ({
    getScreen: jest.fn(() => null),
    setScreen: jest.fn()
}));

const buttonMode = require('../src/utils/buttonMode');
const screenState = require('../src/state/screenState');
const { sendRatingPrompt } = require('../src/services/waProductDeliveryService');
const { createFakeSock } = require('./helpers/harness');

const JID = '6281234567890@s.whatsapp.net';
const args = { transactionId: 'TX9', ratingUserId: JID, productName: 'Canva', variantName: '1 bulan' };

beforeEach(() => {
    buttonMode.shouldUseButtons.mockResolvedValue(true);
    screenState.getScreen.mockReturnValue(null);
    screenState.setScreen.mockClear();
});

test('button mode: star list with tap ids, and the rating screen is armed', async () => {
    const sock = createFakeSock();
    await sendRatingPrompt(sock, JID, {}, args);
    expect(sock.sent[0].via).toBe('relayMessage');
    const s = JSON.stringify(sock.sent[0].message);
    expect(s).toContain('rate:5');
    expect(s).toContain('rate:skip');
    expect(s).toContain('Canva');
    expect(screenState.setScreen).toHaveBeenCalledWith(expect.anything(), 'RATING_INPUT', { transactionId: 'TX9' });
});

test('text mode: unchanged numbered prompt', async () => {
    buttonMode.shouldUseButtons.mockResolvedValue(false);
    const sock = createFakeSock();
    await sendRatingPrompt(sock, JID, {}, args);
    expect(sock.sent[0].via).toBe('sendMessage');
    expect(sock.sent[0].content.text).toContain('1 - Sangat buruk');
});

test('user is mid-flow on another screen: text prompt with the .rating command, no list', async () => {
    screenState.getScreen.mockReturnValue({ screen: 'ORDER_CONFIRM' });
    const sock = createFakeSock();
    await sendRatingPrompt(sock, JID, {}, args);
    expect(sock.sent[0].via).toBe('sendMessage');
    expect(sock.sent[0].content.text).toContain('.rating TX9');
});

test('relay failure falls back to the text prompt', async () => {
    const sock = createFakeSock();
    sock.relayMessage = async () => { throw new Error('boom'); };
    await sendRatingPrompt(sock, JID, {}, args);
    expect(sock.sent[0].via).toBe('sendMessage');
});
