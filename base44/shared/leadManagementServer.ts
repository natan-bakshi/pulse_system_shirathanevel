import {leadManagementKey,parseLeadConfig,initialLeadFields,closedLeadFields,isClosingTransition} from './leadManagement.js';

export async function leadConfig(db:any) {
 const rows=await db.AppSettings.filter({setting_key:leadManagementKey},'-created_date',2);
 return parseLeadConfig(rows);
}

// Attribution is metadata. A lookup failure must never prevent event closing or creation.
export async function leadMutationFields(db:any,previous:any,nextStatus:string,actorId:string,loadedConfig:any=null) {
 if(previous&&!isClosingTransition(previous.status,nextStatus))return {};
 try{
  const config=loadedConfig?parseLeadConfig(Object.hasOwn(loadedConfig,leadManagementKey)?[{setting_key:leadManagementKey,setting_value:loadedConfig[leadManagementKey]}]:[]):await leadConfig(db);
  if(!config.enabled)return {};
  if(previous)return closedLeadFields(config,previous.status,nextStatus,actorId);
  const people=await db.User.filter({role:'admin'});
  return initialLeadFields(config,actorId,people.map(p=>p.id),nextStatus);
 }catch{console.warn('[LeadManagement] attribution unavailable');return {};}
}
