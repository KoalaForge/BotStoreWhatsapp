jest.mock('../src/middleware/waAuth', () => ({ requireAdmin: jest.fn() }));
jest.mock('../src/services/modeService', () => ({
    isMultiMode: jest.fn(() => false),
    isSingleMode: jest.fn(() => true)
}));
jest.mock('../src/utils/buttonMode', () => ({
    shouldUseButtons: jest.fn(),
    getFormat: jest.fn(() => 'classicList')
}));

const fs = require('fs');
const path = require('path');
const { requireAdmin } = require('../src/middleware/waAuth');
const modeService = require('../src/services/modeService');
const buttonMode = require('../src/utils/buttonMode');
const MessageRouter = require('../src/config/messageRouter');
const adminPanelCommand = require('../src/command/privateCommand/adminPanel');
const { resolveTap } = require('../src/utils/callbackIds');
const { makeRaw, receive } = require('./helpers/harness');

// Normalise EOL: git autocrlf may check the fixtures out with CRLF on Windows.
const fixture = (name) => fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8').replace(/\r\n/g, '\n');

function newRouter() {
    const router = new MessageRouter();
    router.command('adminmenu', adminPanelCommand);
    return router;
}

describe('.adminmenu', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        requireAdmin.mockResolvedValue(true);
        modeService.isMultiMode.mockReturnValue(false);
    });

    test('text mode: the panel is unchanged (single and multi mode)', async () => {
        buttonMode.shouldUseButtons.mockResolvedValue(false);

        let { sock } = await receive(newRouter(), makeRaw.text('.adminmenu'));
        expect(sock.sent[0].content.text).toBe(fixture('adminPanel.single.txt'));

        modeService.isMultiMode.mockReturnValue(true);
        ({ sock } = await receive(newRouter(), makeRaw.text('.adminmenu')));
        expect(sock.sent[0].content.text).toBe(fixture('adminPanel.multi.txt'));
    });

    test('button mode: categories as list rows that open that category', async () => {
        buttonMode.shouldUseButtons.mockResolvedValue(true);
        const { sock } = await receive(newRouter(), makeRaw.text('.adminmenu'));
        const rows = sock.sent[0].message.listMessage.sections.flatMap(s => s.rows);
        const ids = rows.map(r => r.rowId);
        expect(ids).toEqual(expect.arrayContaining(['admin:produk', 'admin:stok', 'admin:voucher']));
        expect(ids).not.toContain('admin:platform'); // multi-only
        for (const id of ids) {
            expect(resolveTap(id, null)).toEqual({ text: `.adminmenu ${id.split(':')[1]}` });
        }
    });

    test('.adminmenu <category> shows only that category as text', async () => {
        buttonMode.shouldUseButtons.mockResolvedValue(true);
        const { sock } = await receive(newRouter(), makeRaw.text('.adminmenu stok'));
        expect(sock.sent).toHaveLength(1);
        expect(sock.sent[0].via).toBe('sendMessage');
        expect(sock.sent[0].content.text).toContain('.addstock');
        expect(sock.sent[0].content.text).not.toContain('.addproduct');
    });

    test('unknown category falls back to the full panel', async () => {
        buttonMode.shouldUseButtons.mockResolvedValue(false);
        const { sock } = await receive(newRouter(), makeRaw.text('.adminmenu ngawur'));
        expect(sock.sent[0].content.text).toBe(fixture('adminPanel.single.txt'));
    });

    test('non-admin is refused before anything is shown', async () => {
        requireAdmin.mockResolvedValue(false);
        buttonMode.shouldUseButtons.mockResolvedValue(true);
        const { sock } = await receive(newRouter(), makeRaw.text('.adminmenu'));
        expect(sock.sent).toHaveLength(0);
    });
});
