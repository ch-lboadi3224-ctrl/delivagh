// Cloudflare Workers entry. Runs the same Express app as Heroku (index.js).
//
// WhatsApp messages are acknowledged only after they are stored in a per-customer
// Durable Object queue (Inbox), which then processes them in order. This replaces
// Heroku's "reply 200 first, work afterwards", which Workers would cut off.
import { httpServerHandler } from 'cloudflare:node';
import { DurableObject, env, waitUntil } from 'cloudflare:workers';
import * as Sentry from '@sentry/cloudflare';
import runtime from './services/runtime.js';
import './index.js';
import controller from './controllers/whatsappController.js';
import { runFeedbackPrompts } from './services/automationJobs.js';
import { runAgentReminders } from './services/agent/reminders.js';

const sentryOptions = (e) => ({ dsn: e.SENTRY_DSN, sendDefaultPii: true });

runtime.waitUntil = waitUntil;
runtime.enqueueInbound = async (customerKey, item) => {
    await env.INBOX.get(env.INBOX.idFromName(String(customerKey))).enqueue(item);
};

class InboxBase extends DurableObject {
    async enqueue(item) {
        const seq = ((await this.ctx.storage.get('seq')) || 0) + 1;
        await this.ctx.storage.put('seq', seq);
        await this.ctx.storage.put('job:' + String(seq).padStart(12, '0'), item);
        if ((await this.ctx.storage.getAlarm()) == null) await this.ctx.storage.setAlarm(Date.now());
    }

    async alarm() {
        for (;;) {
            const jobs = await this.ctx.storage.list({ prefix: 'job:', limit: 20 });
            if (jobs.size === 0) return;
            for (const [key, i] of jobs) {
                try {
                    await controller.dispatchMetaIncomingMessage({
                        fromNumber: i.fromNumber,
                        incomingMsg: i.incomingMsg,
                        messageId: i.messageId,
                        timestampSec: i.timestampSec,
                        type: i.type,
                        mediaId: i.mediaId,
                        flowRegister: i.type === 'flow_register',
                        phoneNumberId: i.phoneNumberId,
                        quotedId: i.quotedId,
                    });
                    await runtime.drain();
                } catch (e) {
                    console.error('[inbox] message failed:', e && e.message);
                    Sentry.captureException(e);
                }
                await this.ctx.storage.delete(key);
            }
        }
    }
}

export const Inbox = Sentry.instrumentDurableObjectWithSentry(sentryOptions, InboxBase);

const http = httpServerHandler({ port: 3000 });

export default Sentry.withSentry(sentryOptions, {
    fetch: (request, e, ctx) => http.fetch(request, e, ctx),
    // Cron trigger (wrangler.jsonc): replaces the 2-minute timer used on Heroku.
    async scheduled(_controller, _e, ctx) {
        ctx.waitUntil(runFeedbackPrompts().catch(err => console.log('[feedback] tick error:', err.message)));
        ctx.waitUntil(runAgentReminders().catch(err => console.log('[reminders] tick error:', err.message)));
    },
});
