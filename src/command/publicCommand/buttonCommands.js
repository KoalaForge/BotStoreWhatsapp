'use strict';

/**
 * Button-related commands:
 *   .mode tombol|teks     per-user UI mode (DM)
 *   .togglebuttons on|off per-bot emergency switch (admin)
 *   .btntest              admin device test: sends every interactive variant
 *                         so each client (Android, iOS, Web, Desktop) can be
 *                         checked, and echoes what each tap delivers.
 */

const clc = require('cli-color');
const { requireAdmin } = require('../../middleware/waAuth');
const settingsService = require('../../services/settingsService');
const uiModeState = require('../../state/uiModeState');
const im = require('../../utils/interactiveMessage');

const MODE_USAGE =
    '*Mode tampilan*\n\n' +
    '`.mode tombol` — pakai tombol dan daftar pilihan\n' +
    '`.mode teks` — pakai menu teks bernomor (ketik angka)';

async function modeCommand(ctx) {
    if (ctx.isGroup) {
        return ctx.reply('*Command ini hanya untuk chat pribadi.*');
    }
    const arg = (ctx.commandArgs?.[0] || '').toLowerCase();

    if (arg !== 'tombol' && arg !== 'teks') {
        const current = await uiModeState.getMode(ctx);
        return ctx.reply(`${MODE_USAGE}\n\n_Mode kamu saat ini:_ *${current || 'default'}*`);
    }

    await uiModeState.setMode(ctx, arg);
    return ctx.reply(
        arg === 'tombol'
            ? '*Mode tombol aktif.* Menu tampil sebagai tombol/daftar. Jika tombol tidak muncul di perangkatmu, ketik `.mode teks`.'
            : '*Mode teks aktif.* Menu tampil sebagai teks bernomor. Ketik `.mode tombol` untuk kembali.'
    );
}

async function toggleButtonsCommand(ctx) {
    if (!await requireAdmin(ctx)) return;
    const arg = (ctx.commandArgs?.[0] || '').toLowerCase();

    if (arg !== 'on' && arg !== 'off') {
        const settings = await settingsService.getSettings(ctx).catch(() => null);
        return ctx.reply(
            '*Tombol native*\n\n' +
            `Status bot ini: *${settings?.useButtons === false ? 'OFF' : 'ON'}*\n\n` +
            '`.togglebuttons on` / `.togglebuttons off`'
        );
    }

    await settingsService.updateSettings(ctx, { useButtons: arg === 'on' });
    console.log(clc.green.bold('[ BUTTON ]') + ` useButtons=${arg === 'on'} by ${ctx.from}`);
    return ctx.reply(
        arg === 'on'
            ? '*Tombol native: ON.* Dipakai untuk user bermode `tombol`.'
            : '*Tombol native: OFF.* Semua user kembali ke menu teks.'
    );
}

const TEST_SECTIONS = [{
    title: 'Uji',
    rows: [
        { rowId: 'btntest:{V}:row1', title: 'Baris 1', description: 'Ketuk untuk memilih' },
        { rowId: 'btntest:{V}:row2', title: 'Baris 2', description: 'Ketuk untuk memilih' }
    ]
}];

const sectionsFor = (v) => TEST_SECTIONS.map(s => ({
    ...s,
    rows: s.rows.map(r => ({ ...r, rowId: r.rowId.replace('{V}', v) }))
}));

const manyRows = (v) => [0, 1, 2].map(sec => ({
    title: `Bagian ${sec + 1}`,
    rows: Array.from({ length: sec === 2 ? 5 : 10 }, (_, i) => {
        const n = sec * 10 + i + 1;
        return { rowId: `btntest:${v}:row${n}`, title: `Baris ${n}`, description: 'Ketuk untuk memilih' };
    })
}));

/** Every variant to check on devices. Labels are shown in the message body. */
function buildTestVariants() {
    const intro = (label, what) => `[${label}] ${what}\nLaporkan: tampil? bisa diketuk?`;
    const qr = (v) => [
        { id: `btntest:${v}:ya`, text: 'Ya' },
        { id: `btntest:${v}:tidak`, text: 'Tidak' }
    ];
    return [
        { label: 'A1', built: im.buildClassicList({
            body: intro('A1', 'Daftar klasik + node biz/list'),
            buttonText: 'Pilih Disini', sections: sectionsFor('A1') }) },
        { label: 'A2', built: im.buildClassicList({
            body: intro('A2', 'Daftar klasik TANPA node biz (kontrol)'),
            buttonText: 'Pilih Disini', sections: sectionsFor('A2'), biz: false }) },
        { label: 'A3', built: im.buildClassicList({
            body: intro('A3', 'Daftar klasik 25 baris (3 section): uji batas jumlah baris'),
            buttonText: 'Pilih Disini', sections: manyRows('A3') }) },
        { label: 'B1', built: im.buildNativeList({
            body: intro('B1', 'Daftar native_flow + view-once + biz/bot'),
            buttonText: 'Pilih Disini', sections: sectionsFor('B1') }) },
        { label: 'B2', built: im.buildNativeList({
            body: intro('B2', 'Daftar native_flow tanpa view-once, dengan biz/bot'),
            buttonText: 'Pilih Disini', sections: sectionsFor('B2'), viewOnce: false }) },
        { label: 'C1', built: im.buildQuickReply({
            body: intro('C1', 'Tombol cepat + view-once + biz/bot'), buttons: qr('C1') }) },
        { label: 'C2', built: im.buildQuickReply({
            body: intro('C2', 'Tombol cepat tanpa view-once, dengan biz/bot'),
            buttons: qr('C2'), viewOnce: false }) },
        { label: 'C3', built: im.buildQuickReply({
            body: intro('C3', 'Tombol cepat TANPA node biz/bot (kontrol)'),
            buttons: qr('C3'), biz: false }) },
        { label: 'D1', built: im.buildCtaCopy({
            body: intro('D1', 'Tombol salin kode'), text: 'Salin kode', copyCode: 'TEST123' }) }
    ];
}

async function btnTestCommand(ctx) {
    if (!await requireAdmin(ctx)) return;
    if (ctx.isGroup) {
        return ctx.reply('*Jalankan .btntest di chat pribadi dengan bot.*');
    }

    await ctx.reply(
        '*Uji tombol*\n\nAkan dikirim beberapa pesan berlabel (A1, B1, C1, ...). ' +
        'Untuk tiap label catat: tampil atau tidak, dan bisa diketuk atau tidak, ' +
        'di Android, iOS, WA Web, dan Desktop. Ketuk tiap pilihan: bot membalas apa yang diterima.'
    );

    for (const v of buildTestVariants()) {
        try {
            await ctx.sendInteractiveRaw(v.built);
        } catch (err) {
            await ctx.reply(`[${v.label}] gagal dikirim: ${err.message}`);
        }
    }
}

async function btnTestTap(ctx) {
    const id = ctx.callbackData || '';
    const variant = id.split(':')[1] || '?';
    console.log(clc.cyan.bold('[ BTNTEST ]') + ` tap id=${id} type=${ctx.messageType} from=${ctx.from}`);
    await ctx.reply(
        `*Tap diterima* — varian ${variant}\n` +
        `id: ${id}\n` +
        `tipe pesan: ${ctx.messageType}\n` +
        `teks: ${ctx.message || '-'}`
    );
}

function registerButtonCommands(router) {
    router.command('mode', modeCommand);
    router.command('togglebuttons', toggleButtonsCommand);
    router.command('btntest', btnTestCommand);
}

/** Tap replies for .btntest — registered with the other action handlers. */
function registerButtonActions(router) {
    router.action(/^btntest:/, btnTestTap);
}

module.exports = {
    modeCommand,
    toggleButtonsCommand,
    btnTestCommand,
    buildTestVariants,
    registerButtonCommands,
    registerButtonActions
};
