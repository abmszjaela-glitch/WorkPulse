import {ConfigurationError} from '../config/configuration-error.js';
import {checkAuthStorage} from '../services/auth-readiness.js';

try{
  // Dynamic imports keep configuration failures inside the safe diagnostic handler.
  const {supabaseUrl}=await import('../config/environment.js');
  const {loadAuthConfig}=await import('../config/auth.js');
  loadAuthConfig();
  const {default:client}=await import('../config/supabase.js');
  const result=await checkAuthStorage({client,url:supabaseUrl});
  console.log(JSON.stringify({configurationReady:true,...result,liveDataChanged:false},null,2));
  if(result.reason==='SUPABASE_DNS_UNAVAILABLE'){
    console.error('Cannot resolve the configured Supabase hostname. Verify SUPABASE_URL against the project dashboard, check project availability and local DNS/network access. Authentication remains enabled; no credentials or data were changed.');
  }else if(result.reason==='SUPABASE_SERVICE_UNAVAILABLE'){
    console.error('The Supabase API returned a server availability error. Check that the project has finished starting and is healthy before retrying login. This does not indicate an incorrect employee password.');
  }else if(!result.ready){
    console.error('Authentication storage probe failed. Check the HTTP status/code for server-key permissions, project availability or deployed schema. No migration was applied.');
  }else{
    console.log('Authentication configuration and zero-row storage reads passed. Employee credentials and session-creation RPCs were not tested.');
  }
  if(!result.ready)process.exitCode=1;
}catch(error){
  console.error(error instanceof ConfigurationError?`Authentication configuration error: ${error.message}`:'Authentication diagnostic failed; no credentials or database details were logged.');
  process.exitCode=1;
}
