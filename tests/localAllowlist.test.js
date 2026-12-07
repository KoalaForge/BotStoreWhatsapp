const WaCtx = require('../src/whatsapp/WaCtx');
const { isAllowedByLocalAllowlist, parseAllowlist, _resetLearnedForTests } = require('../src/utils/localAllowlist');
const { makeRaw, createFakeSock, GROUP } = require('./helpers/harness');

const ctxFor = (raw) => new WaCtx(createFakeSock(), raw, null);
const DM = '6281111111111@s.whatsapp.net';
const OTHER = '6282222222222@s.whatsapp.net';

describe('LOCAL_ALLOWLIST gate', () => {
    beforeEach(() => _resetLearnedForTests());

    test('unset or empty → everyone is allowed (production behaviour unchanged)', () => {
        const ctx = ctxFor(makeRaw.text('halo', { jid: OTHER }));
        expect(isAllowedByLocalAllowlist(ctx, undefined)).toBe(true);
        expect(isAllowedByLocalAllowlist(ctx, '')).toBe(true);
        expect(isAllowedByLocalAllowlist(ctx, ' , ')).toBe(true);
    });

    test('only listed numbers pass; everyone else is ignored', () => {
        const allow = '6281111111111';
        expect(isAllowedByLocalAllowlist(ctxFor(makeRaw.text('halo', { jid: DM })), allow)).toBe(true);
        expect(isAllowedByLocalAllowlist(ctxFor(makeRaw.text('halo', { jid: OTHER })), allow)).toBe(false);
    });

    test('accepts several entries in any format (phone, full jid, with +/spaces)', () => {
        const allow = ' +6281111111111 , 6283333333333@s.whatsapp.net ';
        expect(parseAllowlist(allow)).toEqual(new Set(['6281111111111', '6283333333333']));
        expect(isAllowedByLocalAllowlist(ctxFor(makeRaw.text('x', { jid: '6283333333333@s.whatsapp.net' })), allow)).toBe(true);
    });

    test('a DM that arrives as @lid is matched through its phone alias', () => {
        const raw = makeRaw.text('halo', { jid: '999000111@lid' });
        raw.key.remoteJidAlt = DM;
        expect(isAllowedByLocalAllowlist(ctxFor(raw), '6281111111111')).toBe(true);
    });

    test('an @lid with no phone alias can be allowed by its lid number', () => {
        const raw = makeRaw.text('halo', { jid: '999000111@lid' });
        expect(isAllowedByLocalAllowlist(ctxFor(raw), '6281111111111')).toBe(false);
        expect(isAllowedByLocalAllowlist(ctxFor(raw), '999000111')).toBe(true);
    });

    test('group messages are ignored while the gate is on, even from an allowed sender', () => {
        const fromAllowed = makeRaw.text('.list', { jid: GROUP, participant: DM });
        expect(isAllowedByLocalAllowlist(ctxFor(fromAllowed), '6281111111111')).toBe(false);
        expect(isAllowedByLocalAllowlist(ctxFor(fromAllowed), '')).toBe(true); // gate off
    });

    test('button taps are judged the same way', () => {
        expect(isAllowedByLocalAllowlist(ctxFor(makeRaw.listTap('menu:main', 'x', { jid: OTHER })), '6281111111111')).toBe(false);
        expect(isAllowedByLocalAllowlist(ctxFor(makeRaw.listTap('menu:main', 'x', { jid: DM })), '6281111111111')).toBe(true);
    });
});
