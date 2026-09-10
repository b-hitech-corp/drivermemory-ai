const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '../..');
const source = fs.readFileSync(path.join(root, 'app/app.js'), 'utf8');
const html = fs.readFileSync(path.join(root, 'app/index.html'), 'utf8');
const session = { user:{email:'owner@example.test',name:'Owner'}, tenant:{name:'Example Mobility',slug:'example-mobility',plan:'pilot'}, role:'owner', csrf_token:'fixture-csrf' };
const summary = {drivers:0,telemetry_events:0,human_samples:0,personalization_ready_profiles:0,plan:'pilot',status:'active',storage:'sqlite',ads_samples:0};
const response=(status,data)=>({ok:status>=200&&status<300,status,json:async()=>data});
const settle=()=>new Promise(r=>setImmediate(r));
const event=()=>({preventDefault(){}});

function harness(route, search='') {
  const elements=new Map();
  for (const m of html.matchAll(/<[^>]*\bid="([^"]+)"[^>]*>/g)) {
    const classes=new Set((m[0].match(/class="([^"]*)"/)?.[1]||'').split(/\s+/));
    elements.set(m[1], {value:'',textContent:'',innerHTML:'',disabled:false,valid:true,handlers:{},
      classList:{add:(...x)=>x.forEach(v=>classes.add(v)),remove:(...x)=>x.forEach(v=>classes.delete(v)),contains:v=>classes.has(v),toggle(v,on=!classes.has(v)){on?classes.add(v):classes.delete(v)}},
      addEventListener(n,fn){this.handlers[n]=fn},reportValidity(){return this.valid},querySelectorAll(){return[]},showModal(){},close(){}});
  }
  const get=id=>{assert.ok(elements.has(id),`missing #${id}`);return elements.get(id)};
  Object.entries({registerName:'Owner User',registerEmail:'owner@example.test',registerPassword:'strong-password-123',workspaceName:'Example Mobility',workspaceSlug:'Example-Mobility',loginEmail:'owner@example.test',loginPassword:'strong-password-123',inviteName:'Member',invitePassword:'strong-password-123'}).forEach(([k,v])=>get(k).value=v);
  const calls=[];
  const context=vm.createContext({document:{getElementById:get,querySelectorAll:()=>[]},location:{hostname:'app.drivermemory.com',origin:'https://app.drivermemory.com',pathname:'/',search,reload(){}},history:{replaceState(){}},navigator:{clipboard:{writeText:async()=>{}}},URLSearchParams,console,alert(){},confirm:()=>true,
    fetch:async(url,opt)=>{const p=new URL(url).pathname;calls.push({path:p,opt});const custom=route?.(p,opt,calls);if(custom!==undefined)return custom;if(p==='/v1/auth/me')return response(401,{detail:'Authentication required'});if(['/v1/auth/register','/v1/auth/login','/v1/auth/invitations/accept'].includes(p))return response(200,session);if(p==='/v1/tenant/summary')return response(200,summary);return response(200,[]);}});
  vm.runInContext(source,context,{filename:'app/app.js'});
  return {context,get,calls,state:()=>vm.runInContext('state',context)};
}

test('anonymous 401 is normal but auth 404 is surfaced', async()=>{
  let h=harness(); await settle(); assert.equal(h.get('connectionError').classList.contains('hidden'),true);
  h=harness(p=>p==='/v1/auth/me'?response(404,{detail:'Not Found'}):undefined); await settle();
  assert.match(h.get('connectionError').textContent,/HTTP 404.*drivermemory\.saas_api:app/);
});

test('registration uses POST response directly and does not call /me again', async()=>{
  const h=harness(); await settle(); h.context.showAuth('registerCard'); await h.context.register(event());
  assert.equal(h.calls.filter(c=>c.path==='/v1/auth/me').length,1);
  assert.equal(h.calls.filter(c=>c.path==='/v1/auth/register').length,1);
  assert.equal(h.state().me.user.email,'owner@example.test');
  assert.equal(h.state().csrf,'fixture-csrf');
  assert.equal(JSON.parse(h.calls.find(c=>c.path==='/v1/auth/register').opt.body).workspace_slug,'example-mobility');
});

test('late startup /me failure cannot undo successful signup', async()=>{
  let resolveMe; const h=harness(p=>p==='/v1/auth/me'?new Promise(r=>{resolveMe=r}):undefined);
  await h.context.register(event()); resolveMe(response(404,{})); await settle();
  assert.equal(h.state().me.user.email,'owner@example.test');
  assert.equal(h.get('appView').classList.contains('hidden'),false);
});

test('dashboard failure does not erase a valid session', async()=>{
  const h=harness(p=>p==='/v1/tenant/summary'?response(503,{}):undefined); await settle(); await h.context.register(event());
  assert.equal(h.state().me.user.email,'owner@example.test');
  assert.match(h.get('connectionError').textContent,/signed in.*503/i);
});

test('rejected cookie after signup tells user account exists', async()=>{
  const h=harness(p=>p==='/v1/tenant/summary'?response(401,{}):undefined); await settle(); await h.context.register(event());
  assert.equal(h.state().me,null); assert.match(h.get('loginError').textContent,/account was created.*do not create it again/i);
});

test('forms validate, prevent duplicate signup, and submit with credentials', async()=>{
  let resolvePost; const h=harness(p=>p==='/v1/auth/register'?new Promise(r=>{resolvePost=r}):undefined); await settle();
  const first=h.context.register(event()); await h.context.register(event()); assert.equal(h.calls.filter(c=>c.path==='/v1/auth/register').length,1);
  resolvePost(response(200,session)); await first; assert.ok(h.calls.every(c=>c.opt.credentials==='include'));
  const invalid=harness(); await settle(); invalid.get('registerForm').valid=false; await invalid.context.register(event()); assert.equal(invalid.calls.filter(c=>c.path==='/v1/auth/register').length,0);
});

test('FastAPI validation is readable and registration 404 stays on signup', async()=>{
  let h=harness(p=>p==='/v1/auth/register'?response(422,{detail:[{loc:['body','password'],msg:'Too short',input:'secret'}]}):undefined); await settle(); await h.context.register(event()); assert.equal(h.get('registerError').textContent,'password: Too short');
  h=harness(p=>p==='/v1/auth/register'?response(404,{}):undefined); await settle(); h.context.showAuth('registerCard'); await h.context.register(event()); assert.match(h.get('registerError').textContent,/\/v1\/auth\/register.*404/);
});

test('production startup uses SaaS API and account forms use submit events',()=>{
  const docker=fs.readFileSync(path.join(root,'Dockerfile'),'utf8'); assert.match(docker,/drivermemory\.saas_api:app/); assert.match(docker,/DRIVERMEMORY_COOKIE_SECURE=true/); assert.doesNotMatch(docker,/CMD.*drivermemory\.api:app/);
  const h=harness(); for(const id of ['loginForm','registerForm','acceptInviteForm']) assert.equal(typeof h.get(id).handlers.submit,'function');
});
