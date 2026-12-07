const { isAdmin } = require('../../utils/checkRole');

const caraFlashSale = async (ctx) => {
    try {
        if (!await isAdmin(ctx.from, ctx)) return;

        const text = `*Cara Pakai Flash Sale*

Flash sale memotong harga produk selama campaign berjalan, dengan kuota terbatas. Campaign dibuat dan diatur dari dashboard web, bukan dari bot.

*Mengaktifkan*
\`.toggleflashsale on\` untuk menyalakan, \`.toggleflashsale off\` untuk mematikan. Default-nya mati.

*Yang terjadi saat aktif*
• Harga flash tampil di layar pesanan dengan harga coret
• Pembeli bisa melihat semua promo lewat \`.flashsale\`
• Harga flash tidak ditumpuk dengan harga tier/role, yang dipakai yang paling murah
• Kuota dikunci saat pesanan dibuat dan dikembalikan jika pesanan batal atau kedaluwarsa
• Jika harga naik atau promo habis sebelum pembeli membayar, pesanan ditolak dan pembeli diminta pesan ulang

*Produk reseller*
Untuk varian platform yang Anda jual ulang, flash sale memakai campaign *milik Anda sendiri*, bukan campaign platform.
• Buat campaign di dashboard reseller dan pilih kode varian platform yang sama
• Diskon dihitung dari harga jual Anda (setelah markup)
• Harga tidak akan turun di bawah harga modal Anda ke platform, jadi markup menyusut tapi platform tidak rugi
• Campaign platform tidak berlaku untuk produk yang Anda jual ulang

*Siapa yang kena*
Pengaturan "berlaku untuk role" pada campaign mengikuti role *pemilik bot*, bukan role pembeli.

_Ketik .adminmenu untuk kembali_`;

        await ctx.reply(text);
    } catch (err) {
        await ctx.reply('Terjadi error saat menjalankan command.');
    }
};

module.exports = caraFlashSale;
