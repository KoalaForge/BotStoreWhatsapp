const clc = require('cli-color');
const moment = require('moment-timezone');
const { requireAdmin } = require('../../middleware/waAuth');
const modeService = require('../../services/modeService');

/**
 * Admin panel categories. `text` is the category's block in the full panel;
 * the full panel is the blocks joined in order, so the text screen and the
 * per-category screens never drift apart.
 */
const SECTIONS = [
    {
        id: 'produk', title: 'Produk', description: 'Tambah, hapus, aktifkan, ban/whitelist produk',
        text: '*Produk*\n' +
            '`.addproduct` `.delproduct` `.activateproduct` `.deactivateproduct`\n' +
            '_Ban/Whitelist produk (semua variant):_ `.banproduct` `.unbanproduct` `.setproductwl` `.approveproduct` `.rejectproduct` `.listproductwl`'
    },
    {
        id: 'variant', title: 'Variant', description: 'Variant, harga, SNK, ban/whitelist',
        text: '*Variant*\n' +
            '`.addvariant` `.delvariant` `.activateproductvariant` `.deactivateproductvariant` `.setharga` `.setvariantsnk` `.delvariantsnk`\n' +
            '_Ban/Whitelist variant:_ `.banvariant` `.unbanvariant` `.listvariantban` `.setvariantwl` `.approvevariant` `.rejectvariant` `.listvariantwl` `.caravariantban` `.caravariantwl`'
    },
    {
        id: 'tier', title: 'Tier Pricing (Grosir)', description: 'Harga bertingkat',
        text: '*Tier Pricing (Grosir)*\n`.addtierpricing` `.deltierpricing` `.listtierpricing` `.cleartierpricing`'
    },
    {
        id: 'stok', title: 'Stok', description: 'Tambah, hapus, tarik stok',
        text: '*Stok*\n`.addstock` `.delstock` `.pullstock`'
    },
    {
        id: 'user', title: 'Admin & User', description: 'Admin, ban/unban user',
        text: '*Admin & User*\n`.addadmin` `.deleteadmin` `.listadmin` `.banned` `.unbanned`'
    },
    {
        id: 'saldo', title: 'Saldo', description: 'Tambah, kurangi, cek saldo user',
        text: '*Saldo*\n`.addbalance` `.subtractbalance` `.checkbalance`'
    },
    {
        id: 'voucher', title: 'Voucher', description: 'Kelola voucher',
        text: '*Voucher*\n`.addvoucher` `.deletevoucher` `.activatevoucher` `.deactivatevoucher` `.listvoucher`'
    },
    {
        id: 'transaksi', title: 'Transaksi & Pengaturan', description: 'Rekap, cek transaksi, prefix, fee',
        text: '*Transaksi & Pengaturan*\n`.checktransaction` `.rekap` `.rekapproduk` `.setproductprefix` `.settopupprefix` `.setfee`'
    },
    {
        id: 'platform', title: 'Platform', description: 'Saldo platform (mode MULTI)', multiOnly: true,
        text: '*Platform*\n`.topupplatform` `.saldoplatform`'
    },
    {
        id: 'cycle', title: 'Cycle', description: 'Siklus produk',
        text: '*Cycle*\n`.cycle` `.cyclebulk` `.rekapcycle` `.ceksiklus` `.setcyclable` `.setcycleduration`'
    },
    {
        id: 'cs', title: 'CS & Fitur', description: 'CS, saldo, welcome, restok',
        text: '*CS & Fitur*\n`.addcs` `.removecs` `.listcs` `.togglesaldo` `.togglewelcome` `.togglerestokinfo`'
    },
    {
        id: 'rating', title: 'Rating Produk', description: 'Penilaian bintang dan ulasan',
        text: '*Rating Produk*\nPenilaian bintang dan ulasan pembeli setelah pesanan selesai.\n' +
            '`.togglerating` - Cek status rating\n`.caratogglerating` - Panduan mengatur rating'
    },
    {
        id: 'flash', title: 'Flash Sale', description: 'Harga promo berkuota',
        text: '*Flash Sale*\nHarga promo berkuota dari dashboard web.\n' +
            '`.toggleflashsale` - Cek/atur flash sale\n`.caraflashsale` - Panduan flash sale'
    },
    {
        id: 'group', title: 'Group Settings', description: 'Compact list, auto suggest',
        text: '*Group Settings*\n`.compactlist` `.autosuggest`'
    },
    {
        id: 'whitelist', title: 'Whitelist', description: 'Mode whitelist user',
        text: '*Whitelist*\n`.togglewhitelist` `.listwhitelist` `.approvewhitelist` `.rejectwhitelist` `.carawhitelist`'
    },
    {
        id: 'lainnya', title: 'Lainnya', description: 'Broadcast, stock, listproduk',
        text: '*Lainnya*\n`.broadcast` `.stock` `.listproduk`'
    }
];

const FOOTER = '_Ketik .cara* untuk tutorial (contoh: .caraaddproduct)_';

const visibleSections = () => SECTIONS.filter(s => !s.multiOnly || modeService.isMultiMode());

/** Full admin panel as text (the text-mode screen). */
const getAdminPanelContent = () =>
    '*Admin Panel*\n\n' + visibleSections().map(s => s.text).join('\n\n') + '\n\n' + FOOTER;

/** One category as text, or null when the id is unknown / not available. */
const getAdminCategoryContent = (id) => {
    const section = visibleSections().find(s => s.id === id);
    return section ? `${section.text}\n\n_Ketik .adminmenu untuk kembali ke daftar kategori._\n${FOOTER}` : null;
};

/** List sections for the interactive admin menu. */
const getAdminMenuSections = () => ([{
    title: 'Kategori',
    rows: visibleSections().map(s => ({
        rowId: `admin:${s.id}`,
        title: s.title,
        description: s.description
    }))
}]);

/**
 * Admin Panel command (WhatsApp version).
 * Usage: .adminmenu [kategori]
 */
const adminPanelCommand = async (ctx) => {
    try {
        if (!await requireAdmin(ctx)) return;

        const category = (ctx.commandArgs?.[0] || '').toLowerCase();
        if (category) {
            const content = getAdminCategoryContent(category);
            if (content) {
                await ctx.reply(content);
                return;
            }
        }

        if (await ctx.canUseInteractive?.()) {
            await ctx.replyWithList(
                '*Admin Panel*\n\n_Pilih kategori untuk melihat command-nya._',
                'Pilih Kategori',
                getAdminMenuSections(),
                { onFallback: () => ctx.reply(getAdminPanelContent()) }
            );
            return;
        }

        await ctx.reply(getAdminPanelContent());
    } catch (err) {
        await ctx.reply('*Terjadi kesalahan, silakan coba lagi.*');
        console.log(clc.red.bold("[ INFO ]") + ` [${moment().format('HH:mm:ss')}]:` + clc.blueBright(` Something error in file command/privateCommand/adminPanel.js:  ${err.message}`));
    }
};

module.exports = adminPanelCommand;
module.exports.getAdminPanelContent = getAdminPanelContent;
module.exports.getAdminCategoryContent = getAdminCategoryContent;
module.exports.getAdminMenuSections = getAdminMenuSections;
