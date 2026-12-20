// Durable holiday deferral for non-WhatsApp outbound transports. WhatsApp
// uses its existing dedicated outbox. Never store provider credentials.
import { resolveHolyDayDelay } from './quietHours.ts';

export async function deferOutboundIfRestricted(client, channel, payload, options = {}, now = new Date()) {
    const hold = resolveHolyDayDelay(now);
    if (!hold.shouldDelay) return null;
    const row = await client.asServiceRole.entities.DeferredOutboundMessage.create({
        channel, payload_json: JSON.stringify(payload),
        mirror_ids_json: JSON.stringify(options.mirrorIds || []),
        expires_at: options.expiresAt || '',
        status: 'pending', available_at: hold.scheduledFor.toISOString(),
        claimed_at: '', last_error: ''
    });
    return { scheduled: true, queued: true, scheduled_for: hold.scheduledFor.toISOString(), jobId: row.id };
}

export async function sendEmailOrDefer(client, payload, options = {}) {
    const deferred = await deferOutboundIfRestricted(client, 'email', payload, options);
    if (deferred) return deferred;
    return client.asServiceRole.integrations.Core.SendEmail(payload);
}

export async function sendOneSignalOrDefer(client, payload, mirrorIds = []) {
    const deferred = await deferOutboundIfRestricted(client, 'onesignal', payload, { mirrorIds });
    if (deferred) return Response.json(deferred);
    return sendOneSignal(payload);
}
function sendOneSignal(payload) {
    return fetch('https://onesignal.com/api/v1/notifications', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Authorization: 'Basic ' + Deno.env.get('ONESIGNAL_API_KEY')
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(15000)
    });
}

// Called by the existing hourly scheduled-notification worker, even when
// PendingPushNotification is empty. The CAS ensures concurrent runs cannot
// claim the same deferred delivery. Ambiguous provider outcomes are NEVER
// automatically replayed. True business/security expiration stays in force.
export async function drainDeferredOutbound(client, now = () => new Date()) {
    const initial = now();
    if (resolveHolyDayDelay(initial).shouldDelay) return { processed: 0, deferred: true };
    const db = client.asServiceRole.entities;
    const queue = db.DeferredOutboundMessage;
    const staleBefore = new Date(initial.getTime() - 10 * 60000).toISOString();
    await queue.updateMany({status:'sending', claimed_at:{$lte:staleBefore}}, {$set:{
        status:'unknown', last_error:'Worker interrupted after claim; review before resend'
    }});
    const rows = await queue.filter({status:'pending',available_at:{$lte:initial.toISOString()}}, 'available_at', 30);
    let processed = 0;
    for (const row of rows) {
        const hold = resolveHolyDayDelay(now());
        if (hold.shouldDelay) break;
        const claimed = await queue.updateMany({id:row.id,status:'pending'}, {$set:{
            status:'sending',claimed_at:now().toISOString()
        }});
        if (claimed?.updated !== 1) continue;
        let outcome = 'accepted', error = '', pushAccepted = false;
        try {
            const recheck = resolveHolyDayDelay(now());
            if (recheck.shouldDelay) {
                await queue.updateMany({id:row.id,status:'sending'}, {$set:{
                    status:'pending',available_at:recheck.scheduledFor.toISOString(),claimed_at:''
                }});
                break;
            }
            if (row.expires_at && Date.parse(row.expires_at) <= now().getTime()) {
                outcome = 'expired'; error = 'Original business/security link expired';
            } else {
                const payload = JSON.parse(row.payload_json);
                if (row.channel === 'email') {
                    await client.asServiceRole.integrations.Core.SendEmail(payload);
                } else if (row.channel === 'onesignal') {
                    const resp = await sendOneSignal(payload);
                    const result = await resp.json();
                    if (resp.status === 429) {
                        await queue.updateMany({id:row.id,status:'sending'}, {$set:{
                            status:'pending',available_at:new Date(now().getTime()+15*60000).toISOString(),claimed_at:''
                        }});
                        continue;
                    }
                    if (!resp.ok || !result?.id) {
                        outcome = resp.status >= 500 ? 'unknown' : 'failed';
                        error = 'OneSignal did not confirm acceptance';
                    } else pushAccepted = result.recipients > 0;
                } else if (row.channel === 'firebase') {
                    // Re-resolve current user tokens. Never mirror to WhatsApp.
                    const result = await client.asServiceRole.functions.invoke('sendPushNotification', {
                        ...payload, sendWhatsApp: false
                    });
                    const data = result?.data || result;
                    if (data?.push?.scheduled) {
                        // The endpoint just transferred this dispatch to a new
                        // durable job if the boundary was crossed during lookup.
                        outcome = 'delegated';
                    } else if (data?.success !== true) {
                        outcome = 'unknown'; error = 'Firebase outcome incomplete; review before resend';
                    }
                } else {
                    outcome = 'failed'; error = 'Unsupported deferred channel';
                }
            }
        } catch {
            outcome = 'unknown'; error = 'Provider result not confirmed; review before resend';
        }
        const persisted = await queue.updateMany({id:row.id,status:'sending'}, {$set:{
            status:outcome,last_error:error,
            ...(outcome==='accepted'||outcome==='delegated'?{payload_json:'{}'}:{})
        }});
        if (persisted?.updated === 1 && pushAccepted) {
            for (const id of JSON.parse(row.mirror_ids_json || '[]')) {
                try { await db.InAppNotification.update(id,{push_sent:true}); }
                catch { console.warn('[DeferredOutbound] Push mirror not updated'); }
            }
        }
        processed++;
    }
    return { processed };
}
