const moment = require('moment-timezone');
const { renderTierLadder } = require('./tierLadder');
const { formatMoney } = require('../database/models/money');
const snkFormatter = require('./snkFormatter');
const { parseOrderData } = require('./parser');
const { htmlToWhatsApp } = require('./waFormatter');
const { humanizeCountdownID } = require('./relativeTime');

class MessageFormatter {
    formatRatingSummary(summary) {
        if (!summary || typeof summary !== 'object') return '';

        const count = Number(summary.count ?? summary.reviewCount ?? summary.review_count);
        if (!Number.isFinite(count) || count < 0) return '';
        if (count === 0) return 'Rating: Belum ada ulasan';

        const average = Number(summary.average ?? summary.averageRating ?? summary.average_rating ?? summary.rating);
        if (!Number.isFinite(average)) return '';

        return `Rating: ${average.toFixed(1)}/5 (${Math.trunc(count)} ulasan)`;
    }

    /**
     * Format voucher lines for customer-facing messages
     * @private
     */
    _formatCustomerVoucherLines({ voucherCode, voucherDiscount, totalPrice }) {
        if (!voucherCode || voucherDiscount <= 0) return '';
        const subtotal = totalPrice + voucherDiscount;
        return `*Subtotal:* Rp ${subtotal.toLocaleString('id-ID')}\n` +
               `*Voucher (${voucherCode}):* -Rp ${voucherDiscount.toLocaleString('id-ID')}\n`;
    }

    /**
     * Format voucher lines for admin notifications
     * @private
     */
    _formatAdminVoucherLines({ voucherCode, voucherDiscount, totalPrice }) {
        if (!voucherCode || voucherDiscount <= 0) return '';
        const subtotal = totalPrice + voucherDiscount;
        return `Subtotal: Rp ${subtotal.toLocaleString('id-ID')}\n` +
               `Voucher (${voucherCode}): -Rp ${voucherDiscount.toLocaleString('id-ID')}\n`;
    }

    /**
     * Format payment method lines for customer-facing messages
     * @private
     */
    _formatCustomerPaymentMethodLines({ payment_method_code, newBalance }) {
        if (payment_method_code !== 'balance') return '';
        let lines = `*Metode:* Saldo\n`;
        if (newBalance !== null) {
            lines += `*Saldo Sisa:* Rp ${newBalance.toLocaleString('id-ID')}\n`;
        }
        return lines;
    }

    /**
     * Format payment method line for admin notifications
     * @private
     */
    _formatAdminPaymentMethodLine(payment_method_code) {
        if (payment_method_code !== 'balance') return '';
        return `Metode: Saldo\n`;
    }

    /**
     * Format reseller profit info lines for admin notifications
     * @private
     */
    _formatResellerInfoLines(resellerInfo) {
        if (!resellerInfo || resellerInfo.markupPerUnit == null) return '';
        let lines = `\n*Profit*\n`;
        if (resellerInfo.costPerUnit != null) {
            lines += `Modal: Rp ${resellerInfo.costPerUnit.toLocaleString('id-ID')}/pcs\n`;
            lines += `Total Modal: Rp ${resellerInfo.totalCost.toLocaleString('id-ID')}\n`;
        }
        lines += `Markup: Rp ${resellerInfo.markupPerUnit.toLocaleString('id-ID')}/pcs\n`;
        lines += `Total Profit: Rp ${resellerInfo.totalProfit.toLocaleString('id-ID')}\n`;
        if (resellerInfo.remainingBalance != null) {
            lines += `Saldo Platform: Rp ${resellerInfo.remainingBalance.toLocaleString('id-ID')}\n`;
        }
        return lines;
    }

    /**
     * Format top-up success message for customer
     */
    formatTopUpSuccessMessage({ transactionId, totalPrice, topupAmount = null, gatewayFee = 0, newBalance }) {
        let message = `> *Top-Up Saldo Berhasil*\n\n`;
        message += `*ID:* \`${transactionId}\`\n`;
        message += `*Jenis:* Top-Up Saldo\n`;

        if (gatewayFee > 0 && topupAmount) {
            const feePercentage = (gatewayFee / topupAmount * 100).toFixed(1).replace(/\.0$/, '');
            message += `*Nominal:* ${formatMoney(topupAmount)}\n`;
            message += `*Biaya Gateway (${feePercentage}%):* ${formatMoney(gatewayFee)}\n`;
            message += `*Total Bayar:* ${formatMoney(totalPrice)}\n`;
            message += `*Saldo Ditambahkan:* ${formatMoney(topupAmount)}\n`;
        } else {
            message += `*Nominal:* ${formatMoney(totalPrice)}\n`;
            message += `*Total Bayar:* ${formatMoney(totalPrice)}\n`;
        }

        message += `\n*Saldo Anda*\n`;
        message += `${formatMoney(newBalance)}\n\n`;
        message += `_Saldo telah bertambah dan siap digunakan._`;
        return message;
    }

    /**
     * Format product purchase success message for customer
     */
    formatProductSuccessMessage({
        transactionId,
        productName,
        variantName,
        orderQuantity,
        totalPrice,
        payment_method_code = 'qris',
        paymentDate,
        orderData,
        snkContent = null,
        snkTermsAndConditions = null,
        snkWarrantyTerms = null,
        newBalance = null,
        voucherCode = null,
        voucherDiscount = 0
    }) {
        const currentDateTime = moment(paymentDate, 'YYYY-MM-DD HH:mm:ss');

        let message = `> *Pembayaran Berhasil*\n\n`;
        message += `*ID:* \`${transactionId}\`\n`;
        message += `*Produk:* ${productName}\n`;
        message += `*Variasi:* ${variantName ?? '-'}\n`;
        message += `*Jumlah:* ${orderQuantity}x\n`;

        message += this._formatCustomerVoucherLines({ voucherCode, voucherDiscount, totalPrice });

        message += `*Total Bayar:* Rp ${totalPrice.toLocaleString('id-ID')}\n`;

        message += this._formatCustomerPaymentMethodLines({ payment_method_code, newBalance });

        message += `*Tanggal:* ${currentDateTime.format('DD MMM YYYY')}, ${currentDateTime.format('HH:mm')} WIB\n`;

        message += `\n*Data Pembelian*\n\n`;
        // parseOrderData uses <b> tags, convert to WhatsApp markdown
        message += htmlToWhatsApp(parseOrderData(orderData)).trim();

        const snkDisplay = this._formatSnK(snkContent, snkTermsAndConditions, snkWarrantyTerms);
        if (snkDisplay) {
            message += `\n\n${snkDisplay}`;
        }

        message += `\n\n_Simpan data ini sebagai bukti pembelian untuk klaim garansi._`;

        return message;
    }

    /**
     * Format SnK for display (supports both old and new schema)
     * Converts HTML output from snkFormatter to WhatsApp markdown
     * @private
     */
    _formatSnK(snkContent, snkTermsAndConditions, snkWarrantyTerms) {
        let htmlDisplay = '';

        if (snkTermsAndConditions || snkWarrantyTerms) {
            htmlDisplay = snkFormatter.formatForDisplay({
                termsAndConditions: snkTermsAndConditions || '',
                warrantyTerms: snkWarrantyTerms || ''
            });
        } else if (snkContent) {
            htmlDisplay = snkFormatter.formatForDisplay({
                termsAndConditions: snkContent,
                warrantyTerms: ''
            });
        }

        if (!htmlDisplay) return '';

        return htmlToWhatsApp(htmlDisplay);
    }

    /**
     * Format top-up admin notification
     */
    formatTopUpAdminNotification({
        transactionId,
        buyer,
        totalPrice,
        topupAmount = null,
        gatewayFee = 0,
        newBalance,
        paymentDate
    }) {
        const paymentDateTime = moment(paymentDate, 'YYYY-MM-DD HH:mm:ss');

        let message = `\n> *Top-Up Saldo Berhasil*\n\n`;
        message += `*Reff:* \`${transactionId}\`\n`;
        message += `User: ${buyer}\n`;

        if (gatewayFee > 0 && topupAmount) {
            const feePercentage = (gatewayFee / topupAmount * 100).toFixed(1).replace(/\.0$/, '');
            message += `Nominal: ${formatMoney(topupAmount)}\n`;
            message += `Biaya Gateway (${feePercentage}%): ${formatMoney(gatewayFee)}\n`;
            message += `Total Dibayar: ${formatMoney(totalPrice)}\n`;
        } else {
            message += `Nominal: ${formatMoney(totalPrice)}\n`;
        }

        message += `Saldo Terbaru: ${formatMoney(newBalance)}\n`;
        message += `Tanggal: ${paymentDateTime.format('DD MMM YYYY')}, ${paymentDateTime.format('HH:mm')} WIB\n`;

        return message;
    }

    /**
     * Format product purchase admin notification
     */
    formatProductAdminNotification({
        transactionId,
        buyer,
        productName,
        variantName,
        variantPrice,
        orderQuantity,
        totalPrice,
        payment_method_code = 'qris',
        paymentDate,
        orderData,
        voucherCode = null,
        voucherDiscount = 0,
        resellerInfo = null,
        buyer_notes = null,
        appliedTier = null
    }) {
        const paymentDateTime = moment(paymentDate, 'YYYY-MM-DD HH:mm:ss');

        let message = `\n> *Transaksi Baru*\n\n`;
        message += `*Reff:* \`${transactionId}\`\n`;
        message += `Pembeli: ${buyer}\n`;
        message += `Produk: ${productName} — ${variantName}\n`;
        message += `Harga: Rp ${variantPrice.toLocaleString('id-ID')}\n`;
        if (appliedTier) {
            message += `_(grosir ≥${appliedTier.min_qty} pcs)_\n`;
        }
        message += `Jumlah: ${orderQuantity}x\n`;

        message += this._formatAdminVoucherLines({ voucherCode, voucherDiscount, totalPrice });

        message += `*Total:* Rp ${totalPrice.toLocaleString('id-ID')}\n`;

        message += this._formatAdminPaymentMethodLine(payment_method_code);
        message += this._formatResellerInfoLines(resellerInfo);

        message += `\nTanggal: ${paymentDateTime.format('DD MMM YYYY')}, ${paymentDateTime.format('HH:mm')} WIB\n`;
        if (buyer_notes) {
            message += `\n*Catatan Pembeli*\n\n`;
            message += `_"${buyer_notes}"_\n`;
        }
        message += `\n*Data Pembelian*\n\n`;
        message += htmlToWhatsApp(parseOrderData(orderData));

        return message;
    }

    /**
     * Format product purchase success message for customer (summary only, without account detail)
     * Used when orderQuantity > 5, account details sent as file
     */
    formatProductSuccessMessageSummary({
        transactionId,
        productName,
        variantName,
        orderQuantity,
        totalPrice,
        payment_method_code = 'qris',
        paymentDate,
        snkContent = null,
        snkTermsAndConditions = null,
        snkWarrantyTerms = null,
        newBalance = null,
        voucherCode = null,
        voucherDiscount = 0
    }) {
        const currentDateTime = moment(paymentDate, 'YYYY-MM-DD HH:mm:ss');

        let message = `> *Pembayaran Berhasil*\n\n`;
        message += `*ID:* \`${transactionId}\`\n`;
        message += `*Produk:* ${productName}\n`;
        message += `*Variasi:* ${variantName ?? '-'}\n`;
        message += `*Jumlah:* ${orderQuantity}x\n`;

        message += this._formatCustomerVoucherLines({ voucherCode, voucherDiscount, totalPrice });

        message += `*Total Bayar:* Rp ${totalPrice.toLocaleString('id-ID')}\n`;

        message += this._formatCustomerPaymentMethodLines({ payment_method_code, newBalance });

        message += `*Tanggal:* ${currentDateTime.format('DD MMM YYYY')}, ${currentDateTime.format('HH:mm')} WIB\n\n`;

        message += `_Data pembelian dikirim dalam file terpisah di bawah._\n`;

        const snkDisplay = this._formatSnK(snkContent, snkTermsAndConditions, snkWarrantyTerms);
        if (snkDisplay) {
            message += `\n${snkDisplay}`;
        }

        message += `\n\n_Simpan file data pembelian sebagai bukti pembelian untuk klaim garansi._`;

        return message;
    }

    /**
     * Format product purchase admin notification (summary only, without account detail)
     * Used when orderQuantity > 5, account details sent as file
     */
    formatProductAdminNotificationSummary({
        transactionId,
        buyer,
        productName,
        variantName,
        variantPrice,
        orderQuantity,
        totalPrice,
        payment_method_code = 'qris',
        paymentDate,
        voucherCode = null,
        voucherDiscount = 0,
        resellerInfo = null,
        buyer_notes = null,
        appliedTier = null
    }) {
        const paymentDateTime = moment(paymentDate, 'YYYY-MM-DD HH:mm:ss');

        let message = `\n> *Transaksi Baru*\n\n`;
        message += `*Reff:* \`${transactionId}\`\n`;
        message += `Pembeli: ${buyer}\n`;
        message += `Produk: ${productName} — ${variantName}\n`;
        message += `Harga: Rp ${variantPrice.toLocaleString('id-ID')}\n`;
        if (appliedTier) {
            message += `_(grosir ≥${appliedTier.min_qty} pcs)_\n`;
        }
        message += `Jumlah: ${orderQuantity}x\n`;

        message += this._formatAdminVoucherLines({ voucherCode, voucherDiscount, totalPrice });

        message += `*Total:* Rp ${totalPrice.toLocaleString('id-ID')}\n`;

        message += this._formatAdminPaymentMethodLine(payment_method_code);
        message += this._formatResellerInfoLines(resellerInfo);

        message += `\nTanggal: ${paymentDateTime.format('DD MMM YYYY')}, ${paymentDateTime.format('HH:mm')} WIB\n`;
        if (buyer_notes) {
            message += `\n*Catatan Pembeli*\n`;
            message += `_"${buyer_notes}"_\n`;
        }

        message += `\n_Data pembelian dikirim dalam file terpisah di bawah._`;

        return message;
    }

    /** `*1. Netflix — 1 Bulan*` above each variant's data, only when there are several. */
    _itemHeading(items, item, index) {
        return items.length > 1 ? `*${index + 1}. ${item.productName} — ${item.variantName}*\n` : '';
    }

    _formatCartData(items) {
        return items.map((item, index) => {
            const snk = this._formatSnK(item.snkContent, item.snkTermsAndConditions, item.snkWarrantyTerms);
            return this._itemHeading(items, item, index)
                + htmlToWhatsApp(parseOrderData(item.orderData)).trim()
                + (snk ? `\n\n${snk}` : '');
        }).join('\n\n');
    }

    /**
     * formatProductSuccessMessage for a cart order: the same lines, with one
     * product block and one data block per variant. Without data it is the
     * summary sent ahead of the file.
     */
    formatCartSuccessMessage({
        transactionId, items, totalPrice, payment_method_code = 'qris', paymentDate,
        newBalance = null, voucherCode = null, voucherDiscount = 0, withData = true, withSnk = true
    }) {
        const date = moment(paymentDate, 'YYYY-MM-DD HH:mm:ss');

        let message = `> *Pembayaran Berhasil*\n\n`;
        message += `*ID:* \`${transactionId}\`\n\n`;
        message += items.map(item =>
            `*Produk:* ${item.productName}\n*Variasi:* ${item.variantName ?? '-'}\n*Jumlah:* ${item.quantity}x\n`).join('\n');
        message += '\n';
        message += this._formatCustomerVoucherLines({ voucherCode, voucherDiscount, totalPrice });
        message += `*Total Bayar:* Rp ${totalPrice.toLocaleString('id-ID')}\n`;
        message += this._formatCustomerPaymentMethodLines({ payment_method_code, newBalance });
        message += `*Tanggal:* ${date.format('DD MMM YYYY')}, ${date.format('HH:mm')} WIB\n`;

        if (withData) {
            message += `\n*Data Pembelian*\n\n${this._formatCartData(items)}\n\n`;
            message += `_Simpan data ini sebagai bukti pembelian untuk klaim garansi._`;
            return message;
        }

        message += `\n_Data pembelian dikirim dalam file terpisah di bawah._\n`;
        if (withSnk) {
            items.forEach((item, index) => {
                const snk = this._formatSnK(item.snkContent, item.snkTermsAndConditions, item.snkWarrantyTerms);
                if (snk) message += `\n${this._itemHeading(items, item, index)}${snk}\n`;
            });
        }
        message += `\n_Simpan file data pembelian sebagai bukti pembelian untuk klaim garansi._`;
        return message;
    }

    /** formatProductAdminNotification for a cart order, with every variant's details. */
    formatCartAdminNotification({
        transactionId, buyer, items, totalPrice, payment_method_code = 'qris', paymentDate,
        voucherCode = null, voucherDiscount = 0, buyer_notes = null, withData = true
    }) {
        const date = moment(paymentDate, 'YYYY-MM-DD HH:mm:ss');

        let message = `\n> *Transaksi Baru*\n\n`;
        message += `*Reff:* \`${transactionId}\`\n`;
        message += `Pembeli: ${buyer}\n`;
        message += items.map(item =>
            `Produk: ${item.productName} — ${item.variantName}\n`
            + `Harga: Rp ${item.variantPrice.toLocaleString('id-ID')}\n`
            + (item.appliedTier ? `_(grosir ≥${item.appliedTier.min_qty} pcs)_\n` : '')
            + `Jumlah: ${item.quantity}x\n`).join('\n');
        message += '\n';
        message += this._formatAdminVoucherLines({ voucherCode, voucherDiscount, totalPrice });
        message += `*Total:* Rp ${totalPrice.toLocaleString('id-ID')}\n`;
        message += this._formatAdminPaymentMethodLine(payment_method_code);
        for (const item of items) {
            message += this._formatResellerInfoLines(item.resellerInfo)
                .replace('*Profit*', `*Profit — ${item.productName} ${item.variantName}*`);
        }

        message += `\nTanggal: ${date.format('DD MMM YYYY')}, ${date.format('HH:mm')} WIB\n`;
        if (buyer_notes) {
            message += `\n*Catatan Pembeli*\n\n_"${buyer_notes}"_\n`;
        }
        if (!withData) return `${message}\n_Data pembelian dikirim dalam file terpisah di bawah._`;

        message += `\n*Data Pembelian*\n\n`;
        message += items.map((item, index) =>
            this._itemHeading(items, item, index) + htmlToWhatsApp(parseOrderData(item.orderData)).trim()).join('\n\n');
        return message;
    }

    /**
     * Cart screen and balance confirmation, in the order screen's style.
     */
    formatCartConfirmation({
        lines, total, voucherCode = null, voucherDiscount = 0, buyerNotes = null,
        confirmationQuestion = null, title = 'Rincian Pesanan'
    }) {
        const money = value => formatMoney(parseInt(value, 10));

        let message = `> *${title}*\n\n`;
        message += lines.map((line, index) => {
            let block = `*${index + 1}. Produk:* ${line.productName || line.variantName}\n`;
            if (line.productName) block += `*Variasi:* ${line.variantName}\n`;
            block += `*Harga satuan:* ${money(line.price)}\n`;
            block += `*Jumlah:* x${line.quantity} = ${money(line.price * line.quantity)}`;
            if (line.available === false) {
                block += line.stock > 0 ? `\n⚠️ Stok tinggal ${line.stock}, kurangi jumlahnya.` : '\n⚠️ Sudah tidak tersedia.';
            }
            return block;
        }).join('\n\n');
        message += '\n\n';

        if (voucherCode && voucherDiscount > 0) {
            message += `*Subtotal:* ${money(total + voucherDiscount)}\n`;
            message += `*Voucher (${voucherCode}):* -${money(voucherDiscount)}\n`;
        }
        message += `*Total:* ${money(total)}\n`;
        if (buyerNotes) message += `\n*Catatan Pembeli*\n_"${buyerNotes}"_\n`;

        message += confirmationQuestion
            ? `\n_${confirmationQuestion}_`
            : `\n> Diperbarui pada ${moment().format('HH:mm:ss')} WIB`;
        return message;
    }

    /**
     * Format transaction expired message
     */
    formatTransactionExpiredMessage({ transactionId, transaction_type, expiredDate }) {
        const messageType = transaction_type === 'topup' ? 'Top-Up' : 'Transaksi';
        const expiredDateTime = moment(expiredDate, 'YYYY-MM-DD HH:mm:ss');

        let message = `*${messageType} Kadaluwarsa*\n\n`;
        message += `*ID:* \`${transactionId}\`\n`;
        message += `*Status:* Dibatalkan otomatis\n`;
        message += `*Waktu:* ${expiredDateTime.format('DD MMM YYYY')}, ${expiredDateTime.format('HH:mm')} WIB\n\n`;
        message += `_Silakan buat pesanan baru jika masih diperlukan._`;

        return message;
    }

    /**
     * Format owner platform top-up success message
     */
    formatOwnerTopUpSuccessMessage({ transactionId, totalPrice, topupAmount = null, gatewayFee = 0, newBalance }) {
        let message = `> *Top-Up Saldo Platform Berhasil*\n\n`;
        message += `*ID:* \`${transactionId}\`\n`;
        message += `*Jenis:* Top-Up Saldo Platform\n`;

        if (gatewayFee > 0 && topupAmount) {
            const feePercentage = (gatewayFee / topupAmount * 100).toFixed(1).replace(/\.0$/, '');
            message += `*Nominal:* ${formatMoney(topupAmount)}\n`;
            message += `*Biaya Gateway (${feePercentage}%):* ${formatMoney(gatewayFee)}\n`;
            message += `*Total Bayar:* ${formatMoney(totalPrice)}\n`;
            message += `*Saldo Ditambahkan:* ${formatMoney(topupAmount)}\n`;
        } else {
            message += `*Nominal:* ${formatMoney(totalPrice)}\n`;
            message += `*Total Bayar:* ${formatMoney(totalPrice)}\n`;
        }

        message += `\n*Saldo Platform*\n`;
        message += `${formatMoney(newBalance)}\n\n`;
        message += `_Saldo platform telah bertambah dan siap digunakan._`;
        return message;
    }

    /**
     * Format platform balance display for /saldoplatform command
     */
    formatPlatformBalanceDisplay({ balance, totalTopup, totalSpent, recentHistory = [] }) {
        let message = `*Saldo Platform*\n\n`;
        message += `*Tersedia:* ${formatMoney(balance)}\n`;
        message += `*Total Top-Up:* ${formatMoney(totalTopup)}\n`;
        message += `*Total Terpakai:* ${formatMoney(totalSpent)}\n`;

        if (recentHistory.length > 0) {
            message += `\n*Riwayat Terakhir*\n`;
            for (const tx of recentHistory) {
                const sign = tx.amount >= 0 ? '+' : '';
                const typeLabel = this._getBalanceTransactionTypeLabel(tx.type);
                const date = new Date(tx.createdAt).toLocaleDateString('id-ID', { day: '2-digit', month: '2-digit', year: '2-digit' });
                message += `> ${date}  ${typeLabel}  ${sign}${formatMoney(tx.amount)}\n`;
            }
        }

        message += `\n_Gunakan /topupplatform untuk menambah saldo._`;
        return message;
    }

    /**
     * Flash sale line(s) for order confirmation: struck-through original price,
     * savings and countdown. Empty string when no flash sale applies.
     * @private
     */
    _buildFlashSaleLine(flashSale) {
        if (!flashSale) return '';
        let line = `🔥 _Flash Sale: ~${formatMoney(parseInt(flashSale.originalPrice))}~ hemat ${flashSale.savingsPercentage}%_\n`;
        const ends = humanizeCountdownID(flashSale.endsAt);
        if (ends) line += `_⏳ Berakhir ${ends}_\n`;
        return line;
    }

    /**
     * Build tier hint lines for order confirmation display
     * @private
     */
    _buildTierHintLines({ applicableTier, nextTier, allTiers = null }) {
        // Own (non-reseller) variants: the full ladder, like the Telegram bot.
        if (allTiers && allTiers.length > 0) {
            return renderTierLadder(allTiers, applicableTier ? parseInt(applicableTier.min_qty, 10) : null);
        }
        let lines = '';
        if (applicableTier) {
            lines += `_✓ Harga grosir aktif (min ${applicableTier.min_qty} pcs)_\n`;
        } else if (nextTier) {
            lines += `_📦 Beli min ${nextTier.min_qty} pcs untuk harga grosir_\n`;
        }
        return lines;
    }

    /**
     * Get human-readable label for balance transaction type
     * @private
     */
    _getBalanceTransactionTypeLabel(type) {
        const labels = {
            topup: 'Top-Up',
            purchase: 'Pembelian',
            refund: 'Refund',
            withdrawal: 'Penarikan',
            admin_adjustment: 'Penyesuaian',
            settlement_income: 'Settlement',
            settlement_fee: 'Biaya Settlement'
        };
        return labels[type] || type;
    }

    /**
     * Format payment reminder message
     */
    formatPaymentReminderMessage({ transactionId }) {
        let message = `*Waktu Pembayaran Hampir Habis*\n\n`;
        message += `*ID:* \`${transactionId}\`\n`;
        message += `*Sisa Waktu:* 60 detik\n\n`;
        message += `Segera selesaikan pembayaran agar pesanan tidak dibatalkan otomatis.\n\n`;
        message += `_Ketik *batal* untuk membatalkan_`;

        return message;
    }

    /**
     * Format order confirmation message (before payment)
     */
    formatOrderConfirmation({
        productName,
        variantName,
        price,
        stockAvailable,
        orderQuantity,
        totalPrice,
        includeCartEmoji = false,
        confirmationQuestion = null,
        variantLabel = 'Variasi',
        priceLabel = 'Harga',
        showQuantityPrefix = false,
        voucherCode = null,
        voucherDiscount = 0,
        subtotal = null,
        isDiscountCapped = false,
        buyerNotes = null,
        tierHint = null,
        ratingSummary = null,
        flashSale = null
    }) {
        const formattedPrice = formatMoney(parseInt(price));
        const formattedTotal = formatMoney(parseInt(totalPrice));

        let message = `> *Rincian Pesanan*\n\n`;
        message += `*Produk:* ${productName}\n`;
        message += `*${variantLabel}:* ${variantName}\n`;
        const ratingLine = this.formatRatingSummary(ratingSummary);
        if (ratingLine) message += `${ratingLine}\n`;
        // Keep this "Harga: Rp N" line in its plain format — payment handlers
        // still regex-parse it when no order snapshot is available.
        message += `*${priceLabel}:* ${formattedPrice}\n`;
        const flashLine = this._buildFlashSaleLine(flashSale);
        if (flashLine) message += flashLine;
        if (tierHint) {
            message += this._buildTierHintLines(tierHint);
        }
        message += `*Stok:* ${stockAvailable} tersedia\n\n`;
        message += `*Jumlah:* ${showQuantityPrefix ? 'x' : ''}${orderQuantity}\n`;

        if (voucherCode && voucherDiscount > 0) {
            const calculatedSubtotal = subtotal || totalPrice + voucherDiscount;
            message += `*Subtotal:* ${formatMoney(parseInt(calculatedSubtotal))}\n`;
            const cappedNote = isDiscountCapped ? ' (disesuaikan)' : '';
            message += `*Voucher (${voucherCode}):* -${formatMoney(parseInt(voucherDiscount))}${cappedNote}\n`;
        } else if (voucherCode && isDiscountCapped && voucherDiscount === 0) {
            message += `*Voucher (${voucherCode}):* tidak berlaku untuk pesanan ini\n`;
        }

        message += `*Total:* ${formattedTotal}\n`;

        if (buyerNotes) {
            message += `\n*Catatan Pembeli*\n`;
            message += `_"${buyerNotes}"_\n`;
        }

        if (confirmationQuestion) {
            message += `\n_${confirmationQuestion}_`;
        } else {
            message += `\n> Diperbarui pada ${moment().format('HH:mm:ss')} WIB`;
        }

        return message;
    }
}

module.exports = new MessageFormatter();
