const { guardSocket, isJidAllowed, learnAllowedIds, _resetLearnedForTests } = require('../src/utils/localAllowlist');
const WaCtx = require('../src/whatsapp/WaCtx');
const { makeRaw, createFakeSock } = require('./helpers/harness');

const ALLOWED = '6281111111111@s.whatsapp.net';
const OTHER = '6282222222222@s.whatsapp.net';
const GROUP = '120363000000000000@g.us';
const ALLOW = '6281111111111';

function guarded(raw = ALLOW) {
    const sock = createFakeSock();
    const calls = { presence: [], subscribe: [], read: [] };
    sock.sendPresenceUpdate = async (...a) => { calls.presence.push(a); };
    sock.presenceSubscribe = async (...a) => { calls.subscribe.push(a); };
    sock.readMessages = async (keys) => { calls.read.push(keys); };
    guardSocket(sock, raw);
    return { sock, calls };
}

beforeEach(() => _resetLearnedForTests());

describe('isJidAllowed', () => {
    test('gate off → everything allowed', () => {
        expect(isJidAllowed(OTHER, '')).toBe(true);
        expect(isJidAllowed(GROUP, undefined)).toBe(true);
    });
    test('gate on → listed phone yes, others no, groups never', () => {
        expect(isJidAllowed(ALLOWED, ALLOW)).toBe(true);
        expect(isJidAllowed('6281111111111:12@s.whatsapp.net', ALLOW)).toBe(true); // device suffix
        expect(isJidAllowed(OTHER, ALLOW)).toBe(false);
        expect(isJidAllowed(GROUP, ALLOW)).toBe(false);
        expect(isJidAllowed('status@broadcast', ALLOW)).toBe(false);
    });
});

describe('guardSocket', () => {
    test('gate off → socket untouched', () => {
        const sock = createFakeSock();
        const before = sock.sendMessage;
        guardSocket(sock, '');
        expect(sock.sendMessage).toBe(before);
    });

    test('messages to an allowed number go through', async () => {
        const { sock } = guarded();
        await sock.sendMessage(ALLOWED, { text: 'hi' });
        await sock.relayMessage(ALLOWED, { listMessage: {} }, { messageId: 'X' });
        expect(sock.sent.map(s => s.via)).toEqual(['sendMessage', 'relayMessage']);
    });

    test('messages to anyone else are refused with an error and never reach the socket', async () => {
        const { sock } = guarded();
        await expect(sock.sendMessage(OTHER, { text: 'hi' })).rejects.toThrow(/LOCAL_ALLOWLIST/);
        await expect(sock.relayMessage(OTHER, {}, {})).rejects.toThrow(/LOCAL_ALLOWLIST/);
        await expect(sock.sendMessage(GROUP, { text: 'hi' })).rejects.toThrow(/LOCAL_ALLOWLIST/);
        expect(sock.sent).toHaveLength(0);
    });

    test('presence and read receipts to others are dropped quietly (no blue ticks for old users)', async () => {
        const { sock, calls } = guarded();
        await sock.sendPresenceUpdate('composing', OTHER);
        await sock.presenceSubscribe(OTHER);
        await sock.readMessages([{ remoteJid: OTHER, id: 'A' }]);
        expect(calls.presence).toHaveLength(0);
        expect(calls.subscribe).toHaveLength(0);
        expect(calls.read).toHaveLength(0);
    });

    test('presence and read receipts for the allowed user pass; mixed read keys are filtered', async () => {
        const { sock, calls } = guarded();
        await sock.sendPresenceUpdate('composing', ALLOWED);
        await sock.readMessages([{ remoteJid: ALLOWED, id: 'A' }, { remoteJid: OTHER, id: 'B' }]);
        expect(calls.presence).toHaveLength(1);
        expect(calls.read[0]).toEqual([{ remoteJid: ALLOWED, id: 'A' }]);
    });

    test('global presence (no jid) is unaffected', async () => {
        const { sock, calls } = guarded();
        await sock.sendPresenceUpdate('available');
        expect(calls.presence).toHaveLength(1);
    });
});

describe('an allowed user who appears as @lid', () => {
    test('after one allowed inbound message, replies to that lid are allowed', async () => {
        const raw = makeRaw.text('halo', { jid: '999000111@lid' });
        raw.key.remoteJidAlt = ALLOWED;
        const ctx = new WaCtx(createFakeSock(), raw, null);

        expect(isJidAllowed('999000111@lid', ALLOW)).toBe(false); // unknown before
        learnAllowedIds(ctx, ALLOW);
        expect(isJidAllowed('999000111@lid', ALLOW)).toBe(true);
        expect(isJidAllowed('999000222@lid', ALLOW)).toBe(false);
    });

    test('learning is a no-op when the sender is not allowed', () => {
        const raw = makeRaw.text('halo', { jid: '555@lid' });
        learnAllowedIds(new WaCtx(createFakeSock(), raw, null), ALLOW);
        expect(isJidAllowed('555@lid', ALLOW)).toBe(false);
    });
});

describe('filterTransactionsByAllowlist (background transaction processor)', () => {
    const { filterTransactionsByAllowlist } = require('../src/utils/localAllowlist');
    const txs = [
        { id: 1, chatId: ALLOWED },
        { id: 2, chatId: OTHER },
        { id: 3, chatId: GROUP },
        { id: 4 }
    ];

    test('gate off → untouched', () => {
        expect(filterTransactionsByAllowlist(txs, '')).toBe(txs);
    });

    test('gate on → only allowed chats are processed', () => {
        expect(filterTransactionsByAllowlist(txs, ALLOW).map(t => t.id)).toEqual([1]);
    });
});
