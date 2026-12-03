import {test} from 'node:test';
import assert from 'node:assert/strict';
import {checkAuthStorage} from '../services/auth-readiness.js';

function client(response){
  const calls=[];
  return {calls,from(name){
    calls.push(name);
    return {select(columns){
      assert.equal(columns,'id');
      return {limit(count){
        assert.equal(count,0);
        return {abortSignal(signal){assert.ok(signal instanceof AbortSignal);return Promise.resolve(response);}};
      }};
    }};
  }};
}
const url='https://fixture.supabase.co';
const resolveHost=async()=>({address:'127.0.0.1'});

test('DNS failures explain unavailable auth storage without querying accounts or exposing raw errors',async()=>{
  const database=client({data:[],error:null,status:200});
  const result=await checkAuthStorage({client:database,url,resolveHost:async()=>{throw Object.assign(new Error('private connection details'),{code:'ENOTFOUND'});}});
  assert.equal(result.reason,'SUPABASE_DNS_UNAVAILABLE');
  assert.equal(result.code,'ENOTFOUND');
  assert.equal(result.ready,false);
  assert.deepEqual(database.calls,[]);
  assert.ok(!JSON.stringify(result).includes('private'));
});

test('authentication readiness uses actual zero-row GET results and rejects empty HEAD-like success',async()=>{
  for(const response of [{data:[],error:null,status:200},{data:null,error:null,status:204}]){
    const database=client(response),result=await checkAuthStorage({client:database,url,resolveHost});
    assert.equal(result.ready,Array.isArray(response.data));
    assert.deepEqual(database.calls,['wp_auth_users','wp_auth_sessions']);
  }
});

test('schema and credential failures return safe HTTP/code diagnostics without database messages',async()=>{
  for(const [status,code] of [[404,'PGRST205'],[401,'PGRST301'],[500,'untrusted-private-value']]){
    const result=await checkAuthStorage({client:client({data:null,status,error:{code,message:'private database message'}}),url,resolveHost});
    assert.equal(result.ready,false);
    assert.equal(result.reason,status>=500?'SUPABASE_SERVICE_UNAVAILABLE':'AUTH_STORAGE_UNAVAILABLE');
    assert.equal(result.checks[0].status,status);
    assert.equal(result.checks[0].code,status===500?'STORAGE_REQUEST_FAILED':code);
    assert.ok(!JSON.stringify(result).includes('private'));
  }
});
