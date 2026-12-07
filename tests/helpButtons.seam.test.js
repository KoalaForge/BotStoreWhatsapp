jest.mock('../src/utils/buttonMode', () => ({
    shouldUseButtons: jest.fn(async () => true),
    getFormat: jest.fn(() => 'quickReply')
}));
const buttonMode = require('../src/utils/buttonMode');
const helpCommand = require('../src/command/publicCommand/help');
const WaCtx = require('../src/whatsapp/WaCtx');
const { createFakeSock, makeRaw, GROUP } = require('./helpers/harness');

const run = async (raw) => {
    const sock = createFakeSock();
    await helpCommand(new WaCtx(sock, raw, null));
    return sock.sent;
};

test('DM, button mode: full guide text, then shortcut buttons that resolve to menu/saldo/riwayat', async () => {
    buttonMode.shouldUseButtons.mockResolvedValue(true);
    const sent = await run(makeRaw.text('cara order'));
    expect(sent[0].content.text).toContain('*Panduan Order*');
    expect(sent[0].content.text).not.toMatch(/`buy |`buynow|`menu`|`\.saldo`|`riwayat/);
    const s = JSON.stringify(sent[1].message);
    ['menu:main', 'menu:saldo', 'menu:riwayat'].forEach(id => expect(s).toContain(id));
});

test('DM, text mode: only the command guide', async () => {
    buttonMode.shouldUseButtons.mockResolvedValue(false);
    const sent = await run(makeRaw.text('cara order'));
    expect(sent).toHaveLength(1);
    expect(sent[0].content.text).toContain('Panduan Order Lengkap');
    expect(sent[0].content.text).toContain('`buy <kode> <qty>`');
});

test('group: only the group guide, never buttons', async () => {
    buttonMode.shouldUseButtons.mockResolvedValue(true);
    const sent = await run(makeRaw.text('.help', { jid: GROUP, participant: '6281234567890@s.whatsapp.net' }));
    expect(sent).toHaveLength(1);
    expect(sent[0].content.text).toContain('Grup');
});
