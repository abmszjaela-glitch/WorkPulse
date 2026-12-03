import {lookup} from 'node:dns/promises';

const dnsCodes=new Set(['ENOTFOUND','EAI_AGAIN','ETIMEDOUT','ECONNREFUSED']);
const storageCodes=new Set(['PGRST205','PGRST202','PGRST301','42P01','42501']);

// Read-only diagnostics: return fixed codes, never database messages or user rows.
export async function checkAuthStorage({client,url,resolveHost=lookup}){
  try{
    await resolveHost(new URL(url).hostname);
  }catch(error){
    return {ready:false,reason:'SUPABASE_DNS_UNAVAILABLE',code:dnsCodes.has(error?.code)?error.code:'DNS_FAILED',checks:[]};
  }

  const checks=await Promise.all(['wp_auth_users','wp_auth_sessions'].map(async name=>{
    try{
      const result=await client.from(name).select('id').limit(0).abortSignal(AbortSignal.timeout(10000));
      return {name,ready:!result.error&&Array.isArray(result.data),
        status:Number.isInteger(result.status)?result.status:null,
        code:result.error?(storageCodes.has(result.error.code)?result.error.code:'STORAGE_REQUEST_FAILED'):null};
    }catch{
      return {name,ready:false,status:null,code:'STORAGE_REQUEST_FAILED'};
    }
  }));
  const ready=checks.every(check=>check.ready);
  const reason=ready?null:checks.some(check=>check.status>=500)?'SUPABASE_SERVICE_UNAVAILABLE':'AUTH_STORAGE_UNAVAILABLE';
  return {ready,reason,checks};
}
