import {reconcileUnknownGreenSends} from '../../shared/greenUnknownJournalReconciliation.ts';
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.38';
import { withRateLimitRetry } from '../../shared/rateLimitRetry.ts';
import { drainWhatsAppOutbox, reconcileAcceptedWhatsAppMirrors, reconcileAgreementWhatsAppMirrors, reconcileCardSetupWhatsAppMirrors } from '../../shared/whatsappQueueWorker.ts';
import { sweepPendingSupplierAssignmentIntents } from '../../shared/assignmentIntentReconciler.ts';
import { reconcileStalledAgreementEnqueues } from '../../shared/agreementQueueReconciler.ts';
import { reconcileStalledCardSetupEnqueues } from '../../shared/cardSetupQueueReconciler.ts';
import { alertUnknownWhatsAppOutcomes } from '../../shared/whatsappUnknownReviewAlerts.ts';
import {reconcileTerminalButtonFeedback} from '../../shared/whatsappButtonFeedback.ts';
import {trustedGreenButtonQaConfig,
 trustedGreenLegacyPilotConfig,trustedGreenAssignmentProductionConfig} from '../../shared/greenButtonQaLaunch.ts';
import {greenButtonQaScopedV2Enabled} from '../../shared/greenButtonQaScopedV2.ts';

// Invoked by Outbox CREATE workflow, queue wake-up workflow and one 5-minute
// crash watchdog. Does not accept arbitrary message/recipient parameters.
Deno.serve(async (req) => {
  if(req.method!=='POST')return Response.json({success:false,error:'Method not allowed'},{status:405});
  try{
    const client=withRateLimitRetry(createClientFromRequest(req));
    const actor=await client.auth.me().catch(()=>null);
    if(!actor || actor.role!=='admin'){
      return Response.json({success:false,error:'Unauthorized queue worker'},{status:403});
    }
    // Only telemetry reads this hint. The server still selects/locks every job;
    // an untrusted caller cannot specify recipients or bypass the rate limit.
    let request:any={};
    try{request=typeof req.json==='function'?await req.json():{};}catch{}
    const wakeReason=['outbox_create','continue','watchdog'].includes(request?.wakeReason)
      ? request.wakeReason : 'unattributed';
    // Record a harmless invocation heartbeat even while the queue is disabled.
    // This allows us to verify that entity/scheduled workflows actually reach
    // an authenticated worker, without sending a test WhatsApp message.
    const controlRows=await client.asServiceRole.entities.WhatsAppQueueControl.filter({control_key:'global'},'-created_date',2);
    if(controlRows.length!==1)return Response.json({success:false,error:'Queue control missing or duplicated'},{status:409});
    if(wakeReason==='watchdog'){
      // Without this heartbeat, a healthy but empty queue looks as though the
      // worker died days ago. One bounded CAS write per EXISTING watchdog run
      // proves that the scheduled workflow reached authenticated backend code.
      // updateMany does NOT wake the entity UPDATE/continue workflow.
      try{
        await client.asServiceRole.entities.WhatsAppQueueControl.updateMany({
          id:controlRows[0].id
        },{$set:{last_watchdog_at:new Date().toISOString()}});
      }catch(error){
        console.error('[WhatsAppOutbox] Watchdog heartbeat could not be persisted');
      }
    }
    if(wakeReason==='watchdog'&&client.asServiceRole.entities.AppSettings){
      try{
        const {sweepIncompleteClosings}=await import('../../shared/closingCompletion.ts');
        const {enqueueWhatsApp}=await import('../../shared/whatsappOutbox.ts');
        await sweepIncompleteClosings(client,enqueueWhatsApp);
      }catch{console.warn('[ClosingCompletion] sweep deferred');}
    }
    // Disabled/paused queues still have an observable watchdog heartbeat.
    // Preserve the existing no-extra-read behavior while the queue is paused.
    if(!controlRows[0].enabled || controlRows[0].paused){
      return Response.json({success:true,reason:controlRows[0].paused?'paused':'disabled',sent:0});
    }
    // During a burst every new message wakes this function. The worker that
    // holds the lease re-checks the queue when it finishes, so leave at once.
    if(['outbox_create','continue'].includes(wakeReason)&&controlRows[0].lease_owner&&
      Date.parse(controlRows[0].lease_until||'')>Date.now())
      return Response.json({success:true,reason:'busy',sent:0});
    if(wakeReason==='watchdog'&&client.asServiceRole.entities.AppSettings){
      try{
        const {sweepQuotes}=await import('../../shared/quoteFollowup.ts');
        const {enqueueWhatsApp}=await import('../../shared/whatsappOutbox.ts');
        await sweepQuotes(client,enqueueWhatsApp);
      }catch{console.error('[QuoteFollowup] sweep deferred');}
    }
    // Reuse our existing five-minute watchdog for missed durable intents
    // and source-only mirror repairs. None of the repair routines contacts a
    // provider; all scans are bounded and separate from regular queue wakes.
    if(wakeReason==='watchdog'){
      try{await sweepPendingSupplierAssignmentIntents(client,{maxServices:4});}
      catch(error){console.error('[WhatsAppOutbox] intent watchdog unavailable',error instanceof Error?error.name:'unknown');}
      // Rescue stalled agreement source intents using stored receipts only.
      // No replay if a crashed enqueue did not leave an Outbox row.
      try{await reconcileStalledAgreementEnqueues(client,8);}
      catch(error){console.error('[WhatsAppOutbox] stalled agreement journal check unavailable');}
      try{await reconcileStalledCardSetupEnqueues(client,8);}
      catch(error){console.error('[WhatsAppOutbox] stalled card setup journal check unavailable');}
      try{await reconcileAcceptedWhatsAppMirrors(client,10);}
      catch(error){console.error('[WhatsAppOutbox] InApp mirror repair watchdog unavailable');}
      try{await reconcileAgreementWhatsAppMirrors(client,10);}
      catch(error){console.error('[WhatsAppOutbox] agreement mirror repair watchdog unavailable');}
      try{await reconcileCardSetupWhatsAppMirrors(client,10);}
      catch(error){console.error('[WhatsAppOutbox] card mirror repair watchdog unavailable');}
      // Owner notification is source-only; UNKNOWN jobs are never replayed.
      // Run even when there are no queued sends, without a new Cron job.
      // Default OFF; bounded journal read for newly ambiguous sends only.
      if(controlRows[0].green_unknown_recovery_enabled===true){
        try{await reconcileUnknownGreenSends(client,controlRows[0]);}
        catch{console.error('[WhatsAppOutbox] Green journal recovery unavailable');}
      }
      try{await alertUnknownWhatsAppOutcomes(client,{limit:8});}
      catch(error){console.error('[WhatsAppOutbox] unknown-result owner alerts unavailable');}
      // Restore feedback enqueue after a lost DB ACK without another button
      // mutation or a second cron. Source HMAC and terminal receipt required.
      try{await reconcileTerminalButtonFeedback(client,
        Deno.env.get('WHATSAPP_INTERACTIVE_SIGNING_SECRET')||'',4);}
      catch{console.error('[WhatsAppOutbox] bounded button feedback recovery unavailable');}
    }
    const work=await client.asServiceRole.entities.WhatsAppOutbox.filter({
      status:{$in:['queued','retry_wait','sending']}
    },'created_date',1);
    if(!work.length)return Response.json({success:true,reason:'empty',sent:0});
    // Telemetry is not a prerequisite for sending. The previous code returned
    // HTTP 500 without dispatching a queued job when this harmless write failed.
    try{
      await client.asServiceRole.entities.WhatsAppQueueControl.update(
        controlRows[0].id,{last_invoked_at:new Date().toISOString()});
    }catch{console.error('[WhatsAppOutbox] invocation telemetry unavailable');}
    // Single-chat GREEN beta QA. No secret or draft makes this active alone.
    // Requires owner-only queue control flag and FOUR independent server gates.
    // Missing gates preserve legacy sending and cannot activate buttons.
    let qaConfig=null;
    // Extra AppSettings read only when explicit QA gates are armed. Normal
    // messages have ZERO new DB reads; absence/ambiguity fails closed.
    if(controlRows[0].interactive_outbound_live_enabled===true&&
      Deno.env.get('GREEN_BUTTONS_QA_SEND_ENABLED')==='enabled'&&
      Deno.env.get('GREEN_BUTTONS_QA_INBOUND_ENABLED')==='enabled'&&
      (Deno.env.get('GREEN_BUTTONS_QA_ACCOUNT_VERIFIED')==='verified'||
        (Deno.env.get('GREEN_BUTTONS_QA_ACCOUNT_VERIFIED')==='probe_authorized'&&
         Deno.env.get('GREEN_BUTTONS_QA_BETA_PROBE_ENABLED')==='enabled'&&
         Deno.env.get('GREEN_BUTTONS_QA_SCOPED_V2_ENABLED')==='enabled'))&&
      Deno.env.get('GREEN_BUTTONS_QA_OWNER_APPROVED')==='approved'){
      // Production is already owner-gated and VERIFIED. Do not make its
      // availability depend on reading an unrelated single-QA V2 rollout
      // flag. That extra read could fail and silently downgrade otherwise
      // eligible real supplier assignments to the old plain-text transport.
      qaConfig=trustedGreenAssignmentProductionConfig(controlRows[0],
        key=>Deno.env.get(key),'outbound');
      if(!qaConfig){
        try{
          const flags=await client.asServiceRole.entities.AppSettings.filter({
            setting_key:'assignment_intent_v1_enabled'
          },'-created_date',2);
          const durable=(flags.length===1&&flags[0].setting_value==='true')||
            greenButtonQaScopedV2Enabled(key=>Deno.env.get(key));
          // Preserve existing exact-recipient QA and owner-armed pilot
          // unchanged when broad production is OFF.
          qaConfig=await trustedGreenLegacyPilotConfig(controlRows[0],
            key=>Deno.env.get(key),'outbound')||
            trustedGreenButtonQaConfig(controlRows[0],
              key=>Deno.env.get(key),durable);
        }catch{qaConfig=null;}
      }
    }
    // Independent default-OFF owner switch for a first new V2 supplier
    // reminder ACK. Reuse the SAME trusted Green production config and worker
    // instead of another integration, cron, provider call or sender queue.
    const v2ReminderConfig=qaConfig?.legacyProductionApproved===true&&
      controlRows[0].interactive_reminder_v2_outbound_enabled===true&&
      controlRows[0].interactive_reminder_v2_inbound_ever_enabled===true
      ?qaConfig:null;
    const result=await drainWhatsAppOutbox(client,{wakeReason,
      initialControl:controlRows[0],
      ...(qaConfig?{interactiveConfig:qaConfig}:{}),
      ...(v2ReminderConfig?{reminderV2Config:v2ReminderConfig}:{})});
    // A lost telemetry acknowledgement AFTER dispatch is not a send failure.
    try{
      await client.asServiceRole.entities.WhatsAppQueueControl.update(
        controlRows[0].id,{last_invocation_result:result.reason||''});
    }catch{console.error('[WhatsAppOutbox] result telemetry unavailable');}
    return Response.json(result);
  }catch(error){
    console.error('[WhatsAppOutbox] worker failed:',error instanceof Error?error.name:'unknown');
    return Response.json({success:false,error:'WhatsApp queue worker failed; jobs remain in the outbox'}, {status:500});
  }
});
