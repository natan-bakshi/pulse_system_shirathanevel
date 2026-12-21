import {createClientFromRequest} from 'npm:@base44/sdk@0.8.52';
import {statementKey,initialStatement,parseStatement} from '../../shared/accessibilityStatement.js';
export default async function(req:Request){
 if(req.method!=='POST')return new Response(null,{status:405});
 try{
  const db=createClientFromRequest(req).asServiceRole.entities;
  const [row]=await db.AppSettings.filter({setting_key:statementKey},'-updated_date',1);
  const statement=row?parseStatement(row.setting_value):initialStatement;
  return Response.json({...statement,updated:row?.updated_date||'2026-12-21'},{headers:{'Cache-Control':'no-store'}});
 }catch{return Response.json({error:'Statement unavailable'},{status:503});}
}
