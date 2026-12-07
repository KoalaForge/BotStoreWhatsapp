'use strict';

/**
 * Reply with text; in button mode add quick-reply buttons for the next step.
 * A body over ~900 chars is sent whole as text first (a button body is capped),
 * with the buttons in a short follow-up. Failure falls back to the plain text.
 *
 * @param {Object} ctx - WaCtx
 * @param {string} text
 * @param {Array<{id: string, text: string}>} buttons - 1-3 quick replies
 */
async function replyMaybeButtons(ctx, text, buttons) {
    if (await ctx.canUseInteractive?.()) {
        if (text.length > 900) {
            await ctx.reply(text);
            return ctx.replyWithButtons('_Pilih tindakan:_', buttons, { onFallback: () => {} });
        }
        return ctx.replyWithButtons(text, buttons, { onFallback: () => ctx.reply(text) });
    }
    return ctx.reply(text);
}

module.exports = { replyMaybeButtons };
