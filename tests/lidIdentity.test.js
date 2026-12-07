const WaCtx = require('../src/whatsapp/WaCtx');
const { isAdmin } = require('../src/utils/checkRole');
const { isAllowedByLocalAllowlist, _resetLearnedForTests } = require('../src/utils/localAllowlist');
const { makeRaw, createFakeSock } = require('./helpers/harness');

const LID = '72494920765542@lid';
const PN = '6281770839183@s.whatsapp.net';

function sockWithMapping(map) {
    const sock = createFakeSock();
    sock.signalRepository = {
        lidMapping: { getPNForLID: jest.fn(async (lid) => map[lid] || null) }
    };
    return sock;
}
const lidMessage = () => makeRaw.text('.btntest', { jid: LID }); // no remoteJidAlt, no senderPn

describe('resolving a @lid sender to a phone number', () => {
    beforeEach(() => _resetLearnedForTests());

    test('resolveLidPn asks Baileys for the mapping once and remembers it', async () => {
        const sock = sockWithMapping({ [LID]: PN });
        const ctx = new WaCtx(sock, lidMessage(), null);
        await ctx.resolveLidPn();
        await ctx.resolveLidPn();
        expect(ctx.resolvedPn).toBe('6281770839183');
        expect(sock.signalRepository.lidMapping.getPNForLID).toHaveBeenCalledTimes(1);
    });

    test('does not change ctx.from (stored user ids must stay stable)', async () => {
        const ctx = new WaCtx(sockWithMapping({ [LID]: PN }), lidMessage(), null);
        const before = ctx.from;
        await ctx.resolveLidPn();
        expect(ctx.from).toBe(before);
        expect(ctx.from).toBe('72494920765542');
    });

    test('unknown mapping, missing API, or a throwing lookup → no phone, no crash', async () => {
        for (const sock of [sockWithMapping({}), createFakeSock(), (() => {
            const s = createFakeSock();
            s.signalRepository = { lidMapping: { getPNForLID: async () => { throw new Error('x'); } } };
            return s;
        })()]) {
            const ctx = new WaCtx(sock, lidMessage(), null);
            await ctx.resolveLidPn();
            expect(ctx.resolvedPn).toBeNull();
        }
    });

    test('phone DMs and groups are not looked up', async () => {
        const sock = sockWithMapping({});
        await new WaCtx(sock, makeRaw.text('x', { jid: PN }), null).resolveLidPn();
        expect(sock.signalRepository.lidMapping.getPNForLID).not.toHaveBeenCalled();
    });

    test('isAdmin recognises the resolved phone as an admin from WHITELIST_ID', async () => {
        process.env.WHITELIST_ID = '6281234567890@s.whatsapp.net,6281770839183@s.whatsapp.net';
        const ctx = new WaCtx(sockWithMapping({ [LID]: PN }), lidMessage(), null);
        await ctx.resolveLidPn();
        await expect(isAdmin(ctx.from, ctx)).resolves.toBe(true);
    });

    test('LOCAL_ALLOWLIST accepts the sender through the resolved phone', async () => {
        const ctx = new WaCtx(sockWithMapping({ [LID]: PN }), lidMessage(), null);
        expect(isAllowedByLocalAllowlist(ctx, '6281770839183')).toBe(false); // not resolved yet
        await ctx.resolveLidPn();
        expect(isAllowedByLocalAllowlist(ctx, '6281770839183')).toBe(true);
    });

    test('the lid number itself also works in WHITELIST_ID (manual fallback)', async () => {
        process.env.WHITELIST_ID = '72494920765542';
        const ctx = new WaCtx(createFakeSock(), lidMessage(), null);
        await expect(isAdmin(ctx.from, ctx)).resolves.toBe(true);
    });
});
