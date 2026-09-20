const $ = id => document.getElementById(id);
function configuredApiUrl() {
  const local = ['localhost', '127.0.0.1'].includes(location.hostname);
  const configured = globalThis.DRIVERMEMORY_CONFIG?.apiUrl;
  const value = (configured || (local ? 'http://127.0.0.1:8000' : 'https://api.drivermemory.com')).trim();
  return value.replace(/\/$/, '');
}

const state = {
  apiUrl: configuredApiUrl(),
  csrf: '', me: null, drivers: [], authEpoch: 0, authBusy: false,
};

function errorDetail(detail) {
  if (typeof detail === 'string') return detail;
  if (typeof detail?.message === 'string') return detail.message;
  if (Array.isArray(detail)) return detail.map(item => {
    const field = Array.isArray(item.loc) ? item.loc.filter(x => x !== 'body').join('.') : '';
    return `${field ? field + ': ' : ''}${item.msg || 'Invalid value'}`;
  }).join('; ');
  return '';
}

async function api(path, opt = {}) {
  const headers = { Accept: 'application/json', ...(opt.body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(opt.headers || {}) };
  if (state.csrf && ['POST', 'PUT', 'PATCH', 'DELETE'].includes((opt.method || 'GET').toUpperCase())) headers['X-CSRF-Token'] = state.csrf;
  let response;
  try { response = await fetch(state.apiUrl + path, { ...opt, credentials: 'include', headers }); }
  catch { throw new Error('Could not reach the DriverMemory API. Check your connection and the API cross-origin configuration.'); }
  let data;
  try { data = await response.json(); } catch { /* A proxy can return HTML instead of JSON. */ }
  if (!response.ok) {
    const missingAuth = response.status === 404 && path.startsWith('/v1/auth/');
    const message = missingAuth
      ? `Account service unavailable: ${path} returned HTTP 404. The API root can be healthy while account routes are missing. Configure this API deployment to run drivermemory.saas_api:app and route /v1/auth/* to it.`
      : errorDetail(data?.detail) || `Request failed (HTTP ${response.status}).`;
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }
  if (!data || typeof data !== 'object' || Array.isArray(data) && path.startsWith('/v1/auth/')) throw new Error('The API returned an invalid JSON response. Check the API deployment and proxy routing.');
  return data;
}

function escapeHtml(v) { return String(v ?? '').replace(/[&<>'"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[c])); }
function pct(v) { return `${Math.round((v || 0) * 100)}%`; }
function connectionMessage(message = '') {
  $('connectionError').textContent = message;
  $('connectionError').classList.toggle('hidden', !message);
}
function showAuth(card = 'loginCard') {
  $('appShell').classList.add('signed-out');
  ['loginCard', 'registerCard', 'inviteCard'].forEach(id => $(id).classList.toggle('hidden', id !== card));
  $('authView').classList.remove('hidden');
  $('appView').classList.add('hidden');
}
function clearSession() {
  state.me = null; state.csrf = ''; state.drivers = [];
  $('connectionIndicator').classList.remove('connected');
  $('connectionLabel').textContent = 'Signed out';
  $('tenantName').textContent = 'Workspace';
  $('rolePill').textContent = 'Signed out';
  $('tenantPill').textContent = 'Pilot';
  $('appShell').classList.add('signed-out');
}
function useSession(session) {
  // Only a successful account-service response establishes frontend state.
  if (!session?.user?.email || !session?.tenant?.name || !session?.tenant?.slug || typeof session.csrf_token !== 'string' || !session.csrf_token) throw new Error('The account service returned an incomplete session. Check that the SaaS API is deployed.');
  state.me = session;
  state.csrf = session.csrf_token;
  connectionMessage();
  $('authView').classList.add('hidden');
  $('appView').classList.remove('hidden');
  $('appShell').classList.remove('signed-out');
  document.querySelectorAll('[data-roles]').forEach(element => {
    const roles = element.dataset.roles.split(',');
    element.classList.toggle('hidden', !roles.includes(session.role));
  });
  $('connectionIndicator').classList.add('connected');
  $('connectionLabel').textContent = session.user.email;
  $('tenantName').textContent = session.tenant.name;
  $('tenantPill').textContent = session.tenant.plan;
  $('rolePill').textContent = session.role;
}
async function refreshWorkspace(epoch, accountCreated = false) {
  try {
    await loadSummary();
  } catch (error) {
    if (epoch !== state.authEpoch) return;
    if (error.status === 401) {
      // Registration may have succeeded even if the browser rejected its cookie.
      clearSession(); showAuth('loginCard');
      $('loginError').textContent = accountCreated
        ? 'Your account was created, but the browser session was not accepted. Sign in to the existing account; do not create it again. Check API cookies and cross-origin settings.'
        : 'Your session was not accepted. Sign in again and check API cookies and cross-origin settings.';
    } else {
      connectionMessage(`You are signed in, but workspace data could not load. ${error.message}`);
    }
    return;
  }
  if (epoch !== state.authEpoch) return;
  // Optional panels must never invalidate an otherwise valid session.
  await Promise.allSettled([loadDrivers(), loadMembers(), loadKeys()]);
}
async function restore() {
  const epoch = ++state.authEpoch;
  const card = new URLSearchParams(location.search).has('invite') ? 'inviteCard' : 'loginCard';
  try {
    const session = await api('/v1/auth/me');
    if (epoch !== state.authEpoch) return;
    useSession(session);
  } catch (error) {
    if (epoch !== state.authEpoch) return;
    clearSession(); showAuth(card);
    // A signed-out 401 is normal. A 404, network failure, or 5xx is not.
    if (error.status !== 401) connectionMessage(error.message);
    return;
  }
  await refreshWorkspace(epoch);
}
async function submitAuth(event, { form, button, errorId, path, payload, passwordId, accountCreated = false, acceptedInvite = false }) {
  event?.preventDefault();
  if (state.authBusy || !$(form).reportValidity()) return;
  state.authBusy = true;
  const epoch = ++state.authEpoch; // Discard a late startup /me response.
  const submit = $(button), originalLabel = submit.textContent;
  ['loginButton', 'registerButton', 'acceptInviteButton'].forEach(id => { $(id).disabled = true; });
  submit.textContent = 'Please wait...';
  $(errorId).textContent = ''; connectionMessage();
  let receivedRegistration = false;
  try {
    const session = await api(path, { method: 'POST', body: JSON.stringify(payload()) });
    if (epoch !== state.authEpoch) return;
    receivedRegistration = accountCreated;
    $(passwordId).value = '';
    // register/login/accept already return user, tenant, role and CSRF token.
    // Do not make a second /me call a prerequisite for entering the workspace.
    useSession(session);
    if (acceptedInvite) history.replaceState({}, '', location.pathname);
    await refreshWorkspace(epoch, accountCreated);
  } catch (error) {
    if (epoch !== state.authEpoch) return;
    if (receivedRegistration) {
      clearSession(); showAuth('loginCard');
      $('loginError').textContent = `Registration returned a response, but completion could not be confirmed. Try signing in before submitting again. ${error.message}`;
    } else $(errorId).textContent = error.message;
  } finally {
    state.authBusy = false;
    ['loginButton', 'registerButton', 'acceptInviteButton'].forEach(id => { $(id).disabled = false; });
    submit.textContent = originalLabel;
  }
}
function login(event) {
  return submitAuth(event, { form: 'loginForm', button: 'loginButton', errorId: 'loginError', path: '/v1/auth/login', passwordId: 'loginPassword', payload: () => ({ email: $('loginEmail').value.trim(), password: $('loginPassword').value, workspace_slug: $('loginWorkspace').value.trim() || null }) });
}
function register(event) {
  return submitAuth(event, { form: 'registerForm', button: 'registerButton', errorId: 'registerError', path: '/v1/auth/register', passwordId: 'registerPassword', accountCreated: true, payload: () => ({ email: $('registerEmail').value.trim(), name: $('registerName').value.trim(), password: $('registerPassword').value, workspace_name: $('workspaceName').value.trim(), workspace_slug: $('workspaceSlug').value.trim().toLowerCase() }) });
}
function acceptInvite(event) {
  return submitAuth(event, { form: 'acceptInviteForm', button: 'acceptInviteButton', errorId: 'inviteError', path: '/v1/auth/invitations/accept', passwordId: 'invitePassword', acceptedInvite: true, payload: () => ({ token: new URLSearchParams(location.search).get('invite'), name: $('inviteName').value.trim(), password: $('invitePassword').value }) });
}
async function logout() {
  ++state.authEpoch;
  try { await api('/v1/auth/logout', { method: 'POST' }); }
  catch (error) { connectionMessage(`Sign out could not be confirmed. ${error.message}`); return; }
  clearSession(); location.reload();
}
async function loadSummary(){const s=await api('/v1/tenant/summary');$('statDrivers').textContent=s.drivers.toLocaleString();$('statTelemetry').textContent=s.telemetry_events.toLocaleString();$('statHuman').textContent=s.human_samples.toLocaleString();$('statReady').textContent=s.personalization_ready_profiles.toLocaleString();$('metaPlan').textContent=s.plan;$('metaStatus').textContent=s.status;$('metaStorage').textContent=s.storage;$('metaAds').textContent=s.ads_samples.toLocaleString()}
function row(d){return `<div class="driver-row" data-driver="${escapeHtml(d.driver_id)}"><div class="driver-name"><strong>${escapeHtml(d.driver_id)}</strong><span>${d.last_seen_at?new Date(d.last_seen_at).toLocaleString():'No timestamp'}</span></div><div class="driver-cell"><strong>${d.total_samples}</strong><span>samples</span></div><div class="driver-cell"><strong>${pct(d.overall_confidence)}</strong><span>confidence</span></div><div class="driver-cell"><strong class="${d.ready_for_personalization?'status-ready':'status-learning'}">${d.ready_for_personalization?'Ready':'Learning'}</strong><span>profile</span></div><div class="driver-arrow">›</div></div>`}
async function loadDrivers(){try{state.drivers=await api('/v1/tenant/drivers');const html=state.drivers.length?state.drivers.map(row).join(''):'<div class="empty-state">No driver telemetry yet.</div>';$('driversList').innerHTML=html;$('recentDrivers').innerHTML=state.drivers.length?state.drivers.slice(0,5).map(row).join(''):html;document.querySelectorAll('[data-driver]').forEach(el=>el.addEventListener('click',()=>{showView('drivers');loadProfile(el.dataset.driver)}))}catch(e){$('driversList').innerHTML=`<div class="empty-state">${escapeHtml(e.message)}</div>`}}
async function loadProfile(id){$('profilePanel').innerHTML='<div class="empty-state">Loading profile…</div>';try{const p=await api(`/v1/drivers/${encodeURIComponent(id)}/profile`);const emb=p.behavioral_embedding||{};const dims=(emb.dimension_names||[]).map((n,i)=>({name:n,value:emb.vector?.[i]||0}));const cov=p.coverage||{};$('profilePanel').innerHTML=`<div class="profile-headline"><div><p class="eyebrow">DriverMemory Profile</p><h3>${escapeHtml(id)}</h3></div><div class="confidence-ring" style="--confidence:${Math.round((emb.confidence||0)*100)}%"><strong>${pct(emb.confidence)}</strong></div></div><div class="exposure-grid"><div class="exposure-card"><span>Human</span><strong>${cov.eligible_human_samples||0}</strong></div><div class="exposure-card"><span>Excluded ADS / assist</span><strong>${cov.excluded_nonhuman_or_unknown_samples||0}</strong></div><div class="exposure-card"><span>Status</span><strong>${p.ready_for_personalization?'Ready':'Learning'}</strong></div></div><p class="eyebrow">8D behavior embedding</p><div class="metric-list">${dims.map(x=>`<div class="metric-item"><span>${escapeHtml(x.name)}</span><b>${x.value.toFixed(2)}</b><div class="metric-track"><i style="--value:${Math.round(x.value*100)}%"></i></div></div>`).join('')}</div>`}catch(e){$('profilePanel').innerHTML=`<div class="empty-state">${escapeHtml(e.message)}</div>`}}
async function loadMembers(){const box=$('membersMessage');box.classList.add('hidden');try{const m=await api('/v1/tenant/members');$('membersList').innerHTML=m.map(x=>`<div class="key-row"><div class="key-name"><strong>${escapeHtml(x.name)}</strong><span>${escapeHtml(x.email)}</span></div><code>${escapeHtml(x.role)}</code><span>${new Date(x.created_at).toLocaleDateString()}</span><span></span></div>`).join('')||'<div class="empty-state">No members.</div>'}catch(e){box.textContent='Your role does not include team administration.';box.classList.remove('hidden');$('membersList').innerHTML='';$('inviteButton').classList.add('hidden')}}
async function createInvite(e){e.preventDefault();try{const out=await api('/v1/tenant/invitations',{method:'POST',body:JSON.stringify({email:$('inviteEmail').value.trim(),role:$('inviteRole').value})});$('inviteDialog').close();const link=`${location.origin}${location.pathname}?invite=${encodeURIComponent(out.token)}`;$('inviteLink').textContent=link;$('inviteSecretDialog').showModal();await loadMembers()}catch(err){alert(err.message)}}
const scopes=['telemetry:write','profile:read','consent:read','consent:write','audit:read','tenant:read'];
async function loadKeys(){const box=$('keysMessage');box.classList.add('hidden');try{const keys=await api('/v1/tenant/api-keys');$('keysList').innerHTML=keys.map(k=>`<div class="key-row"><div class="key-name"><strong>${escapeHtml(k.name)}</strong><span>${k.revoked_at?'Revoked':'Active'} · ${escapeHtml(k.scopes.join(', '))}</span></div><code>dm_live_${escapeHtml(k.prefix)}…</code><span>${k.last_used_at?new Date(k.last_used_at).toLocaleDateString():'Never used'}</span><button class="revoke-button" data-key-id="${k.key_id}" ${k.revoked_at?'disabled':''}>${k.revoked_at?'Revoked':'Revoke'}</button></div>`).join('')||'<div class="empty-state">No API keys.</div>';document.querySelectorAll('[data-key-id]').forEach(b=>b.addEventListener('click',()=>revokeKey(b.dataset.keyId)))}catch(e){box.textContent='Your role does not include API key administration.';box.classList.remove('hidden');$('keysList').innerHTML='';$('newKeyButton').classList.add('hidden')}}
async function createKey(e){e.preventDefault();const selected=[...$('scopeGrid').querySelectorAll('input:checked')].map(i=>i.value);try{const out=await api('/v1/tenant/api-keys',{method:'POST',body:JSON.stringify({name:$('keyName').value.trim(),scopes:selected})});$('keyDialog').close();$('newSecret').textContent=out.token;$('secretDialog').showModal();await loadKeys()}catch(err){alert(err.message)}}
async function revokeKey(id){if(!confirm('Revoke this API key?'))return;try{await api(`/v1/tenant/api-keys/${id}`,{method:'DELETE'});await loadKeys()}catch(e){alert(e.message)}}
function showView(name){document.querySelectorAll('.view').forEach(v=>v.classList.remove('active-view'));document.querySelectorAll('.nav-item').forEach(n=>n.classList.toggle('active',n.dataset.view===name));$(`${name}View`).classList.add('active-view')}
document.querySelectorAll('.nav-item').forEach(b=>b.addEventListener('click',()=>showView(b.dataset.view)));document.querySelectorAll('[data-view-target]').forEach(b=>b.addEventListener('click',()=>showView(b.dataset.viewTarget)));
$('loginForm').addEventListener('submit',login);$('registerForm').addEventListener('submit',register);$('acceptInviteForm').addEventListener('submit',acceptInvite);
$('showRegister').onclick=()=>showAuth('registerCard');$('showLogin').onclick=()=>showAuth('loginCard');$('logoutButton').onclick=logout;$('refreshDrivers').onclick=loadDrivers;$('inviteButton').onclick=()=>$('inviteDialog').showModal();$('inviteForm').addEventListener('submit',createInvite);$('copyInvite').onclick=()=>navigator.clipboard.writeText($('inviteLink').textContent);$('closeInvite').onclick=()=>$('inviteSecretDialog').close();$('newKeyButton').onclick=()=>$('keyDialog').showModal();$('keyForm').addEventListener('submit',createKey);$('copySecret').onclick=()=>navigator.clipboard.writeText($('newSecret').textContent);$('closeSecret').onclick=()=>$('secretDialog').close();$('scopeGrid').innerHTML=scopes.map(s=>`<label class="scope-option"><input type="checkbox" value="${s}" checked> ${s}</label>`).join('');restore();
