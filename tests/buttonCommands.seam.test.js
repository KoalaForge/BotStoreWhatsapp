jest.mock('../src/middleware/waAuth', () => ({ requireAdmin: jest.fn() }));
jest.mock('../src/state/uiModeState', () => ({
    getMode: jest.fn(async () => null),
    setMode: jest.fn(async () => {})
}));
jest.mock('../src/services/settingsService', () => ({
    getSettings: jest.fn(async () => ({ useButtons: false })),
    updateSettings: jest.fn(async () => ({}))
}));

const { requireAdmin } = require('../src/middleware/waAuth');
const uiModeState = require('../src/state/uiModeState');
const settingsService = require('../src/services/settingsService');
const MessageRouter = require('../src/config/messageRouter');
const { registerButtonCommands, registerButtonActions } = require('../src/command/publicCommand/buttonCommands');
const { makeRaw, receive } = require('./helpers/harness');

function newRouter() {
    const router = new MessageRouter();
    registerButtonCommands(router);
    registerButtonActions(router);
    return router;
}
const text = (sock, i = 0) => sock.sent[i].content.text;

describe('.mode (per-user)', () => {
    beforeEach(() => jest.clearAllMocks());

    test('.mode tombol saves the choice and confirms', async () => {
        const { sock } = await receive(newRouter(), makeRaw.text('.mode tombol'));
        expect(uiModeState.setMode).toHaveBeenCalledWith(expect.anything(), 'tombol');
        expect(text(sock)).toMatch(/tombol/i);
    });

    test('.mode teks saves the choice', async () => {
        await receive(newRouter(), makeRaw.text('.mode teks'));
        expect(uiModeState.setMode).toHaveBeenCalledWith(expect.anything(), 'teks');
    });

    test('.mode with no or invalid argument shows current mode and usage, saves nothing', async () => {
        uiModeState.getMode.mockResolvedValueOnce('tombol');
        const { sock } = await receive(newRouter(), makeRaw.text('.mode'));
        expect(uiModeState.setMode).not.toHaveBeenCalled();
        expect(text(sock)).toMatch(/\.mode tombol/);
        expect(text(sock)).toMatch(/\.mode teks/);

        await receive(newRouter(), makeRaw.text('.mode ngawur'));
        expect(uiModeState.setMode).not.toHaveBeenCalled();
    });

    test('is DM-only: in a group it does not change anything', async () => {
        const raw = makeRaw.text('.mode tombol', { jid: '120363000000000000@g.us', participant: '6281234567890@s.whatsapp.net' });
        await receive(newRouter(), raw);
        expect(uiModeState.setMode).not.toHaveBeenCalled();
    });
});

describe('.togglebuttons (per-bot emergency switch)', () => {
    beforeEach(() => jest.clearAllMocks());

    test('admin turns it on', async () => {
        requireAdmin.mockResolvedValue(true);
        await receive(newRouter(), makeRaw.text('.togglebuttons on'));
        expect(settingsService.updateSettings).toHaveBeenCalledWith(expect.anything(), { useButtons: true });
    });

    test('admin turns it off', async () => {
        requireAdmin.mockResolvedValue(true);
        await receive(newRouter(), makeRaw.text('.togglebuttons off'));
        expect(settingsService.updateSettings).toHaveBeenCalledWith(expect.anything(), { useButtons: false });
    });

    test('non-admin cannot change it', async () => {
        requireAdmin.mockResolvedValue(false);
        await receive(newRouter(), makeRaw.text('.togglebuttons on'));
        expect(settingsService.updateSettings).not.toHaveBeenCalled();
    });
});

describe('.btntest (admin device test)', () => {
    beforeEach(() => jest.clearAllMocks());

    test('non-admin gets nothing sent', async () => {
        requireAdmin.mockResolvedValue(false);
        const { sock } = await receive(newRouter(), makeRaw.text('.btntest'));
        expect(sock.sent.filter(s => s.via === 'relayMessage')).toHaveLength(0);
    });

    test('admin gets every variant, each labelled, with the right nodes', async () => {
        requireAdmin.mockResolvedValue(true);
        const { sock } = await receive(newRouter(), makeRaw.text('.btntest'));
        const relayed = sock.sent.filter(s => s.via === 'relayMessage');
        expect(relayed.length).toBeGreaterThanOrEqual(9);

        const bodyOf = (m) => m.message.listMessage?.description
            || m.message.viewOnceMessage?.message.interactiveMessage.body.text
            || m.message.interactiveMessage?.body.text;
        const labels = relayed.map(r => (bodyOf(r) || '').match(/\[([A-Z]\d)\]/)?.[1]);
        expect(new Set(labels).size).toBe(relayed.length); // unique visible labels
        expect(labels).toEqual(expect.arrayContaining(['A1', 'A3', 'B1', 'C1']));

        // A3 probes the row limit: 25 rows over 3 sections
        const a3 = relayed.find(r => /\[A3\]/.test(r.message.listMessage?.description || ''));
        expect(a3.message.listMessage.sections.flatMap(s => s.rows)).toHaveLength(25);

        // control variant without biz node exists, and the real ones have it
        expect(relayed.some(r => r.options.additionalNodes.length === 0)).toBe(true);
        expect(relayed.some(r => r.options.additionalNodes.some(n => n.tag === 'biz'))).toBe(true);
    });

    test('tapping a test variant replies with what was received', async () => {
        const router = newRouter();
        const { sock } = await receive(router, makeRaw.listTap('btntest:A1:row1', 'Baris 1'));
        expect(text(sock)).toMatch(/A1/);
        expect(text(sock)).toMatch(/btntest:A1:row1/);
        expect(text(sock)).toMatch(/listResponseMessage/);
    });
});
