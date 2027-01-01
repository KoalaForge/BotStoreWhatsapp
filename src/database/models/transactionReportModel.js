const mongoose = require('mongoose');
const { Schema } = mongoose;

// MUST stay in sync with app/Models/TransactionReport.php (Laravel side).
// Collection: transaction_reports. Timestamp keys overridden to camelCase
// to match Laravel const CREATED_AT = 'createdAt' / UPDATED_AT = 'updatedAt'.

const internalNoteSchema = new Schema({
    text: { type: String, required: true },
    admin_name: { type: String, default: null },
    admin_id: { type: String, default: null },
    created_at: { type: String, default: null }
}, { _id: false });

const transactionReportSchema = new Schema({
    user_id: { type: String, default: null, index: true },
    // false when the report is the tenant's alone (see utils/reportScope.js)
    platform_handled: { type: Boolean },
    owner_id: { type: String, default: null, index: true },
    order_transaction_id: { type: String, required: true, index: true },
    reseller_external_transaction_id: { type: String, default: null },
    subject: { type: String, default: null },
    reporter_name: { type: String, required: true },
    reporter_whatsapp: { type: String, default: null, index: true },
    reporter_email: { type: String, default: null },
    description: { type: String, required: true },
    images: { type: [String], default: [] },
    status: {
        type: String,
        enum: ['todo', 'in_progress', 'completed'],
        required: true,
        default: 'todo',
        index: true
    },
    priority: {
        type: String,
        enum: ['low', 'medium', 'high', 'urgent'],
        required: true,
        default: 'medium'
    },
    sla_deadline: { type: Date, required: true },
    todo_followup_count: { type: Number, default: 0 },
    in_progress_followup_count: { type: Number, default: 0 },
    last_todo_followup_at: { type: Date, default: null },
    last_in_progress_followup_at: { type: Date, default: null },
    in_progress_at: { type: Date, default: null },
    resolution_type: { type: String, default: null },
    resolution_notes: { type: String, default: null },
    resolution_attachment: { type: String, default: null },
    completed_at: { type: Date, default: null },
    internal_notes: { type: [internalNoteSchema], default: [] },
    report_source: {
        type: String,
        enum: ['manual_admin', 'manual_user', 'manual_owner', 'bot'],
        required: true
    },
    bot_id: { type: String, default: null, index: true },
    reporter_telegram_chat_id: { type: String, default: null },
    reporter_telegram_user_id: { type: String, default: null, index: true },
    reporter_telegram_username: { type: String, default: null },
    reporter_telegram_first_name: { type: String, default: null }
}, {
    timestamps: { createdAt: 'createdAt', updatedAt: 'updatedAt' }
});

transactionReportSchema.index({ reporter_whatsapp: 1, status: 1, createdAt: -1 });
transactionReportSchema.index({ reporter_whatsapp: 1, order_transaction_id: 1, status: 1 });
transactionReportSchema.index({ reporter_telegram_user_id: 1, status: 1, createdAt: -1 });
transactionReportSchema.index({ reporter_telegram_user_id: 1, order_transaction_id: 1, status: 1 });
transactionReportSchema.index({ owner_id: 1, status: 1, createdAt: -1 });

module.exports = mongoose.model('TransactionReport', transactionReportSchema, 'transaction_reports');
