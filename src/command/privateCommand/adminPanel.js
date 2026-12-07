const clc = require('cli-color');
const moment = require('moment-timezone');
const { requireAdmin } = require('../../middleware/waAuth');
const modeService = require('../../services/modeService');

/**
 * Build admin panel text for WhatsApp.
 * Pure text — no interactive elements.
 */
const getAdminPanelContent = () => {
    const isMulti = modeService.isMultiMode();

    let text = '*Admin Panel*\n\n';

    text += '*Produk*\n';
    text += '`.addproduct` `.delproduct` `.activateproduct` `.deactivateproduct`\n';
    text += '_Ban/Whitelist produk (semua variant):_ `.banproduct` `.unbanproduct` `.setproductwl` `.approveproduct` `.rejectproduct` `.listproductwl`\n\n';

    text += '*Variant*\n';
    text += '`.addvariant` `.delvariant` `.activateproductvariant` `.deactivateproductvariant` `.setharga` `.setvariantsnk` `.delvariantsnk`\n';
    text += '_Ban/Whitelist variant:_ `.banvariant` `.unbanvariant` `.listvariantban` `.setvariantwl` `.approvevariant` `.rejectvariant` `.listvariantwl` `.caravariantban` `.caravariantwl`\n\n';

    text += '*Tier Pricing (Grosir)*\n';
    text += '`.addtierpricing` `.deltierpricing` `.listtierpricing` `.cleartierpricing`\n\n';

    text += '*Stok*\n';
    text += '`.addstock` `.delstock` `.pullstock`\n\n';

    text += '*Admin & User*\n';
    text += '`.addadmin` `.deleteadmin` `.listadmin` `.banned` `.unbanned`\n\n';

    text += '*Saldo*\n';
    text += '`.addbalance` `.subtractbalance` `.checkbalance`\n\n';

    text += '*Voucher*\n';
    text += '`.addvoucher` `.deletevoucher` `.activatevoucher` `.deactivatevoucher` `.listvoucher`\n\n';

    text += '*Transaksi & Pengaturan*\n';
    text += '`.checktransaction` `.rekap` `.rekapproduk` `.setproductprefix` `.settopupprefix` `.setfee`\n\n';

    if (isMulti) {
        text += '*Platform*\n';
        text += '`.topupplatform` `.saldoplatform`\n\n';
    }

    text += '*Cycle*\n';
    text += '`.cycle` `.cyclebulk` `.rekapcycle` `.ceksiklus` `.setcyclable` `.setcycleduration`\n\n';

    text += '*CS & Fitur*\n';
    text += '`.addcs` `.removecs` `.listcs` `.togglesaldo` `.togglewelcome` `.togglerestokinfo`\n\n';
    text += '*Rating Produk*\nPenilaian bintang dan ulasan pembeli setelah pesanan selesai.\n';
    text += '`.togglerating` - Cek status rating\n`.caratogglerating` - Panduan mengatur rating\n\n';
    text += '*Flash Sale*\nHarga promo berkuota dari dashboard web.\n';
    text += '`.toggleflashsale` - Cek/atur flash sale\n`.caraflashsale` - Panduan flash sale\n\n';

    text += '*Group Settings*\n';
    text += '`.compactlist` `.autosuggest`\n\n';

    text += '*Whitelist*\n';
    text += '`.togglewhitelist` `.listwhitelist` `.approvewhitelist` `.rejectwhitelist` `.carawhitelist`\n\n';

    text += '*Lainnya*\n';
    text += '`.broadcast` `.stock` `.listproduk`\n\n';

    text += '_Ketik .cara* untuk tutorial (contoh: .caraaddproduct)_';

    return text;
};

/**
 * Admin Panel command (WhatsApp version).
 * Usage: .adminmenu
 */
const adminPanelCommand = async (ctx) => {
    try {
        if (!await requireAdmin(ctx)) return;
        await ctx.reply(getAdminPanelContent());
    } catch (err) {
        await ctx.reply('*Terjadi kesalahan, silakan coba lagi.*');
        console.log(clc.red.bold("[ INFO ]") + ` [${moment().format('HH:mm:ss')}]:` + clc.blueBright(` Something error in file command/privateCommand/adminPanel.js:  ${err.message}`));
    }
};

module.exports = adminPanelCommand;
module.exports.getAdminPanelContent = getAdminPanelContent;
