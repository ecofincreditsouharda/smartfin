/* ── CONFIG ──────────────────────────────────────────────────── */
const WEB_APP_URL = 'https://tgopjjtamvoftzdfvzuc.supabase.co/functions/v1/api';
const IDLE_MS = 60 * 1000;

let session = null, lastSchedule = null, lastMeta = null, lastReceipt = null, curLoanId = '';
let editing = { type:null, id:null }, lastVoucher = null, repLoans = [];
let BANK = 'ECOSMART', APP_NAME = 'ECOSMART', LOGO_URL = 'logo.png';
let HQ_ADDRESS = '', HQ_PHONE = '', COMMON_EMAIL = '';
const $ = id => document.getElementById(id);
const val = id => ($(id) ? $(id).value : '');
function fmtActivityTime(ts){
  if(!ts||ts==='') return '—';
  try{
    // Date-only string (no time component) — show date only
    if(/^\d{4}-\d{2}-\d{2}$/.test(ts.trim())){
      const [y,m,d]=ts.trim().split('-');
      const mo=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][Number(m)-1];
      return d+' '+mo+' '+y;
    }
    // Full timestamp — normalise space separator then parse
    const clean = ts.indexOf('T')===-1 ? ts.replace(' ','T') : ts;
    const dt = new Date(clean);
    if(isNaN(dt.getTime())) return ts;
    // Intl gives correct IST in all browsers
    return dt.toLocaleString('en-IN',{
      timeZone:'Asia/Kolkata',
      day:'2-digit',month:'short',year:'numeric',
      hour:'2-digit',minute:'2-digit',hour12:true
    });
  }catch(e){return ts;}
}
const rupee = n => {
  if(n===''||n==null) return '';
  const num=Number(String(n).replace(/[^0-9.\-]/g,''));
  if(isNaN(num)) return String(n||'');
  const frac=num%1===0?0:2;
  return '\u20b9\u00a0'+num.toLocaleString('en-IN',{minimumFractionDigits:frac,maximumFractionDigits:frac});
};
const esc = s => String(s==null?'':s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const token = () => localStorage.getItem('coop_token') || '';
const isPWA = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

/* ── API ─────────────────────────────────────────────────────── */
async function api(action, payload={}) {
  try {
    const res = await fetch(WEB_APP_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(Object.assign({ action, token: token() }, payload))
    });
    if (!res.ok) {
      const txt = await res.text().catch(()=>'');
      throw new Error(`HTTP ${res.status}: ${res.statusText||txt||'Server error'}`);
    }
    const data = await res.json();
    if (!data.ok) {
      if (/sign in/i.test(data.error||'')) logout();
      throw new Error(data.error || 'Request failed');
    }
    return data;
  } catch(err) {
    // Log the real error so it appears in browser DevTools console
    console.error('[API]', action, err);
    const msg = err.message || '';
    if (msg.includes('Failed to fetch') || msg.includes('NetworkError') || msg.includes('Load failed') || msg.includes('fetch')) {
      throw new Error('Cannot reach server.\n\nOpen browser DevTools (F12) → Console to see the real error.\n\nMost likely: re-deploy the Supabase function:\n  supabase functions deploy api');
    }
    throw err;
  }
}
const summaryHtml = pairs => pairs.map(([k,v])=>`<div><span>${esc(k)}:</span><b style="padding-left:6px">${v}</b></div>`).join('');
/* Dashboard table: fixed equal columns, content centred */
const dashTable = rows => {
  if(!rows||!rows.length) return '<p class="msg" style="text-align:center;padding:24px;color:#9ca3af;font-size:13px">No records found.</p>';
  const cols=Object.keys(rows[0]);
  const isNum=c=>/^(amount|emi|balance|paid|arrears|payout|share capital|total|principal)/i.test(c.trim());
  const pct=Math.floor(100/cols.length)+'%';
  let h='<table class="dash-tbl"><colgroup>'+cols.map(()=>`<col style="width:${pct}">`).join('')+'</colgroup>';
  h+='<thead><tr>'+cols.map(c=>`<th>${esc(c)}</th>`).join('')+'</tr></thead><tbody>';
  rows.forEach(r=>h+='<tr>'+cols.map(c=>`<td>${isNum(c)?rupee(r[c]):esc(r[c])}</td>`).join('')+'</tr>');
  return h+'</tbody></table>';
};
const tableFrom = rows => {
  if (!rows||!rows.length) return '<p class="msg">Nothing to show.</p>';
  const cols=Object.keys(rows[0]);
  // Right-align only clear money/numeric columns; everything else left-aligned
  const isNum=c=>/^(amount|emi|repayable|value|paid|balance|arrears|payout|instalment|principal|interest|closing|opening|rate|min.?bal|outstanding)/i.test(c.trim());
  let h='<table><thead><tr>'+cols.map(c=>`<th${isNum(c)?' class="num"':''}>${esc(c)}</th>`).join('')+'</tr></thead><tbody>';
  rows.forEach(r=>h+='<tr>'+cols.map(c=>{
    const num=isNum(c);
    const v=num?rupee(r[c]):esc(r[c]);
    return `<td${num?' class="num"':''}>${v}</td>`;
  }).join('')+'</tr>');
  return h+'</tbody></table>';
};
const schedTable = sch => {
  const cols=['#','Date','Opening','Interest','Principal','Instalment','Closing'];
  let h='<table><thead><tr>'+cols.map((c,i)=>`<th${i>1?' class="num"':''}>${c}</th>`).join('')+'</tr></thead><tbody>';
  sch.forEach(x=>h+=`<tr><td>${x.period}</td><td style="white-space:nowrap">${x.date}</td>`+
    `<td class="num">${rupee(x.opening)}</td><td class="num">${rupee(x.interest)}</td>`+
    `<td class="num">${rupee(x.principal)}</td><td class="num" style="font-weight:600">${rupee(x.emi)}</td>`+
    `<td class="num">${rupee(x.closing)}</td></tr>`);
  return h+'</tbody></table>';
};
const fileToB64 = f => new Promise((res,rej)=>{const r=new FileReader();r.onload=()=>res(String(r.result).split(',')[1]);r.onerror=rej;r.readAsDataURL(f);});

/* ── SINGLE SESSION (Fix #9) ─────────────────────────────────── */
// BroadcastChannel forces logout on other tabs/windows when a new login happens
const _sessionChannel = ('BroadcastChannel' in window) ? new BroadcastChannel('coop_session') : null;
if(_sessionChannel){
  _sessionChannel.onmessage = e => {
    if(e.data && e.data.type === 'new_login' && session){
      // Another window/tab just logged in — log out this one silently
      clearTimeout(idleTimer);
      localStorage.removeItem('coop_token');
      session=null;
      if($('app'))$('app').hidden=true;
      if($('splash'))$('splash').hidden=false;
      if($('gate'))$('gate').hidden=true;
      if($('loginMsg'))$('loginMsg').textContent='Signed in from another device/tab.';
      setTimeout(()=>{if($('splash'))$('splash').hidden=true;if($('gate'))$('gate').hidden=false;},1400);
    }
  };
}

/* ── IDLE AUTO-LOGOUT ────────────────────────────────────────── */
let idleTimer=null;
function resetIdle(){if(!session)return;clearTimeout(idleTimer);
  idleTimer=setTimeout(()=>{logout();const t=$('inactivity-toast');if(t){t.style.display='block';setTimeout(()=>t.style.display='none',5000);}},IDLE_MS);}
['click','keydown','mousemove','touchstart','scroll'].forEach(ev=>document.addEventListener(ev,resetIdle,{passive:true}));

/* ── BOOT ────────────────────────────────────────────────────── */
window.addEventListener('DOMContentLoaded', async () => {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(()=>{});
  LOGO_URL = new URL('logo.png', location.href).href;
  loadFontSize();
  if ($('loginMsg')) $('loginMsg').textContent='';
  localStorage.removeItem('coop_token');
  // Password toggle for login page — direct button handler (fix #1)
  setupPwToggle('loginPwToggle','loginPw');
  setupPwToggle('cpOldToggle','cp_Old');
  setupPwToggle('cpNewToggle','cp_New');
  // Show PDF button only in PWA
  if ($('r_pdf')) $('r_pdf').style.display = isPWA() ? 'inline-flex' : 'none';
  try{
    const bi=await api('bank_info');
    if(bi.bankName) BANK=bi.bankName;
    if(bi.appName){APP_NAME=bi.appName;localStorage.setItem('coop_app_name',APP_NAME);}
    else{APP_NAME=localStorage.getItem('coop_app_name')||'ECOSMART';}
    TOPBAR_TITLE=bi.topbarTitle||'';
    if(TOPBAR_TITLE) localStorage.setItem('coop_topbar_title',TOPBAR_TITLE);
    else TOPBAR_TITLE=localStorage.getItem('coop_topbar_title')||'';
  }catch(e){APP_NAME=localStorage.getItem('coop_app_name')||'ECOSMART';
    TOPBAR_TITLE=localStorage.getItem('coop_topbar_title')||'';}
  applyBranding(APP_NAME, BANK, TOPBAR_TITLE);
  // Apply app name immediately to login page (Fix 2)
  if($('loginName')) $('loginName').textContent = APP_NAME;
  if($('splashName')) $('splashName').textContent = APP_NAME;
  setTimeout(()=>{$('splash').hidden=true;$('gate').hidden=false;},1600);
});


function setupPwToggle(btnId, inputId) {
  const btn = $(btnId); if (!btn) return;
  btn.addEventListener('click', e => {
    e.preventDefault(); e.stopPropagation();
    const inp = $(inputId); if (!inp) return;
    const show = inp.type === 'password';
    inp.type = show ? 'text' : 'password';
    btn.classList.toggle('active', show);
  });
}

function setViewTitle(title){
  const el=$('view_title');if(el)el.textContent=title;
}
let TOPBAR_TITLE = ''; // separate from APP_NAME — only changes the header
function applyBranding(appName, bankName, topbarTitle){
  // APP_NAME = application/UI name shown in splash, login, nav sidebar
  // TOPBAR_TITLE = header bar title only (can be different from APP_NAME)
  // BANK     = cooperative/bank name used ONLY in printed docs
  if(appName) APP_NAME = appName;
  if(bankName) BANK = bankName;
  if(topbarTitle !== undefined) TOPBAR_TITLE = topbarTitle;
  document.title = TOPBAR_TITLE || APP_NAME;
  if($('splashName'))    $('splashName').textContent    = APP_NAME;
  if($('loginName'))     $('loginName').textContent     = APP_NAME;
  if($('brandName'))     $('brandName').textContent     = TOPBAR_TITLE || APP_NAME;
  if($('nav_bank'))      $('nav_bank').textContent      = APP_NAME;   // sidebar: always APP_NAME
  if($('login_bankname'))$('login_bankname').textContent= BANK;
}

/* ── EVENTS ──────────────────────────────────────────────────── */
document.addEventListener('change',e=>{
  if(e.target.id==='r_Mode'){const _m=e.target.value;const _wrap=$('r_UtrWrap');_wrap.hidden=!['UPI','NEFT','RTGS'].includes(_m);const _lbl=_wrap?.querySelector('label')||_wrap;if(_lbl)_lbl.firstChild&&(_lbl.firstChild.textContent=_m==='UPI'?'UTR Number':'Reference No');}
  if(e.target.id==='rep_sheet')repPeriodToggle();
  if(e.target.id==='e_Category')$('e_ToWrap').hidden=(e.target.value!=='External Expenses');
});
document.addEventListener('blur',async e=>{
  if(e.target.id==='l_Borrower'&&val('l_Borrower').trim()&&!val('l_MemberID').trim()){
    const m=await autofillMember(val('l_Borrower').trim(),null,'l_MemberID');
    if(m&&m.Branch&&$('l_Branch')&&!$('l_Branch').disabled){setSelectValue('l_Branch',m.Branch);loadCollectorsForBranch(m.Branch);}
  }
  if(e.target.id==='l_MemberID'&&val('l_MemberID').trim()&&!val('l_Borrower').trim()){
    const m=await autofillMember(val('l_MemberID').trim(),'l_Borrower',null);
    if(m&&m.Branch&&$('l_Branch')&&!$('l_Branch').disabled){setSelectValue('l_Branch',m.Branch);loadCollectorsForBranch(m.Branch);}
  }
  if(e.target.id==='s_MemberID'&&val('s_MemberID').trim()) await autofillMember(val('s_MemberID').trim(),'s_MemberName',null);
  if(e.target.id==='l_G1MemberID'&&val('l_G1MemberID').trim()) await autofillMember(val('l_G1MemberID').trim(),'l_G1Name',null);
  if(e.target.id==='l_G2MemberID'&&val('l_G2MemberID').trim()) await autofillMember(val('l_G2MemberID').trim(),'l_G2Name',null);
  if(e.target.id==='d_MemberID'&&val('d_MemberID').trim()) await autofillMember(val('d_MemberID').trim(),'d_Depositor',null);
  if(e.target.id==='tf_From'&&val('tf_From').trim()){try{const{account}=await api('savings_lookup',{query:val('tf_From').trim()});if($('tf_FromName'))$('tf_FromName').value=account.MemberName||'';}catch(e){}}
  if(e.target.id==='tf_To'&&val('tf_To').trim()){try{const{account}=await api('savings_lookup',{query:val('tf_To').trim()});if($('tf_ToName'))$('tf_ToName').value=account.MemberName||'';}catch(e){}}
},true);
document.addEventListener('input',e=>{
  if(e.target.id==='r_search')filterLoanList();
  if(e.target.id==='l_search')filterList(allLoans,val('l_search'),'l_list','loan','loans');
  if(e.target.id==='d_search')filterList(allDeposits,val('d_search'),'d_list',null,'deposits');
  if(e.target.id==='s_search')filterList(allSavings,val('s_search'),'s_list');
  if(e.target.id==='m_search')filterList(allMembers,val('m_search'),'m_list','member','member');
});
document.addEventListener('click',e=>{
  const t=e.target, d=t.dataset||{};
  if(t.id==='hamburger') return toggleNav();
  if(t.id==='backdrop')  return toggleNav(false);
  if(t.id==='loginBtn')  return login();
  if(d.view)    return showView(d.view);
  if(d.refresh) return refresh(d.refresh, true);  // manual = show toast
  if(d.clear)   return clearForm(d.clear);
  if(d.edituser) return startUserEdit(d.edituser);
  if(d.rprint)  return printPastReceipt(d.rprint);
  if(d.voucher) return printPastVoucher(d.voucher);
  if(d.photo)   return showPhoto(d.photo);
  if(d.bredit)  return fillBranch(d.bredit);
  if(t.id==='modal_close'||t.id==='modal') return closeModal();
  if(d.edit){const i=d.edit.indexOf(':');return startEdit(d.edit.slice(0,i),d.edit.slice(i+1));}
  if(d.openledger) return openLedger(d.openledger);
  if(d.approveaction) return handleApprovalAction(d.approveaction, d.loanid);
  if(d.resubmit) return resubmitApproval(d.resubmit);
  const map={
    l_preview:previewLoan, l_add:addLoan, l_print:printSchedule, l_min:()=>{$('l_schedCard').hidden=true;},
    d_preview:previewDeposit, d_add:addDeposit, w_go:fdWithdraw, s_open:savingsOpen, st_go:savingsTxn,
    pb_load:loadPassbook, pb_print:printPassbook, tf_go:doTransfer, m_add:addMember,
    e_add:addExpense, e_print:()=>printVoucher(lastVoucher), m_print_detail:printMemberDetail, m_close:()=>{$('m_card').hidden=true;},
    m_delete:deleteMember, ap_submit:submitApproval, ap_clear:clearApprovalForm, ap_clearall:clearApprovalView,
    r_load:()=>openLedger(val('r_LoanId').trim()), r_add:addReceipt,
    r_print:()=>printReceiptObj(lastReceipt), r_pdf:()=>pdfReceiptObj(lastReceipt),
    r_min:minimiseLedger, rep_load:loadReport, rep_print:printReport, rep_audit:loadAudit,
    sh_add:addShare, sh_print:printShareReceipt,
    soc_save:socSave, soc_txn:socTxn, br_save:branchSave,
    set_save:saveSettings, hier_save:saveHierarchy, hier_reset:resetHierarchy,
    u_add:addUser, mp_load:loadModulePerms, mp_save:saveModulePerms, mp_reset_perms:resetModulePerms,
    cp_go:changePw, prof_save:saveProfile, prof_photo_save:saveProfilePhoto,
    reset_go:resetAll, logoutBtn:logout, forceRefreshBtn:forceRefresh
  };
  if(map[t.id]) return map[t.id]();
  if(d.loan)   return showSchedule(d.loan);
  if(d.member) return showMember(d.member);
  if(d.redit)  return openReceiptEdit(
    t.dataset.rno, Number(t.dataset.ramt||0),
    (t.dataset.rdate||'').trim(),
    (t.dataset.rmode||'').trim(),
    (t.dataset.rnote||'').trim(),
    Number(t.dataset.rpen||0),
    (t.dataset.rref||'').trim()
  );
  if(d.reset)  return resetUser(d.reset);
  if(d.toggle) return toggleUser(d.toggle, d.active==='true');
});
function toggleSection(id,btn){
  const el=$(id);if(!el)return;
  const hidden=el.style.display==='none';
  el.style.display=hidden?'':'none';
  if(btn)btn.textContent=hidden?'Minimise':'Expand';
}
function toggleNav(open){const n=$('nav'),b=$('backdrop');
  const show=open===undefined?!n.classList.contains('open'):open;
  n.classList.toggle('open',show);b.classList.toggle('show',show);}

/* ── AUTH ────────────────────────────────────────────────────── */
async function login(){
  const msg=$('loginMsg');
  if(msg){ msg.style.color='#6b7280'; msg.textContent='Signing in…'; }
  try{
    const{token:tk,user}=await api('login',{userId:val('loginId').trim(),password:val('loginPw')});
    localStorage.setItem('coop_token',tk); $('loginPw').value='';
    if(msg){ msg.textContent=''; msg.style.color=''; }
    if(_sessionChannel) _sessionChannel.postMessage({type:'new_login',userId:user.userId});
    start(user);
  }catch(err){
    if(msg){ msg.style.color='#dc2626'; msg.textContent=err.message||'Login failed.'; }
    console.error('[Login error]', err);
  }
}
async function forceRefresh(){
  if('caches' in window){const ks=await caches.keys();await Promise.all(ks.map(k=>caches.delete(k)));}
  if(session) localStorage.removeItem('modperms_'+session.userId);
  showToast('Cache cleared — reloading','ok');
  setTimeout(()=>location.reload(true),800);
}
function logout(){
  clearTimeout(idleTimer);localStorage.removeItem('coop_token');session=null;
  $('app').hidden=true;$('splash').hidden=false;$('gate').hidden=true;
  $('loginMsg').textContent='';
  setTimeout(()=>{$('splash').hidden=true;$('gate').hidden=false;},1400);
}

/* ── MODULE PERMISSIONS (localStorage per userId) ────────────── */
const ALL_MODULES=['dashboard','members','loans','repayments','deposits','savings','shares','transfers','society','expenses','reports','approvals','loan-history','notices','foir','member-portal-admin','settings','users','activity','account'];
const DEFAULT_MODULES={
  Admin: ALL_MODULES,
  CEO: ['dashboard','members','loans','loan-history','notices','foir','repayments','deposits','savings','shares','transfers','society','expenses','reports','approvals','account'],
  BranchManager: ['dashboard','members','loans','loan-history','notices','foir','repayments','deposits','savings','shares','transfers','expenses','reports','approvals','settings','account'],
  Operator: ['dashboard','members','loans','foir','repayments','deposits','savings','shares','expenses','account'],
  Collector: ['dashboard','repayments','account'],
  Director: ['dashboard','loans','reports','approvals','account'],
};
function getModulePerms(userId, role){
  const key='modperms_'+userId;
  // Admin always gets ALL modules — no cache
  if(role==='Admin') return ALL_MODULES.slice();
  const defaults=(DEFAULT_MODULES[role]||['dashboard','account']).slice();
  const stored=localStorage.getItem(key);
  if(stored){
    try{
      const cached=JSON.parse(stored);
      // Use stored permissions as-is (admin's explicit choices).
      // Only include modules that exist in ALL_MODULES (filter out stale/removed modules).
      return cached.filter(m=>ALL_MODULES.includes(m));
    }catch(e){}
  }
  return defaults;
}
function setModulePerms(userId, perms){ localStorage.setItem('modperms_'+userId, JSON.stringify(perms)); }
function applyModulePerms(userId, role){
  const allowed=getModulePerms(userId,role);
  document.querySelectorAll('.navbtn[data-view]').forEach(b=>{
    const v=b.dataset.view;
    // Explicitly show OR hide — never leave stale hidden state
    b.style.display=allowed.includes(v)?'block':'none';
  });
}

/* ── START (after login) ─────────────────────────────────────── */
async function start(user){
  session=user;
  if(user.bankName){ BANK=user.bankName; }
  try{
    const bi2=await api('bank_info');
    if(bi2.appName){APP_NAME=bi2.appName;localStorage.setItem('coop_app_name',APP_NAME);}
    else{APP_NAME=localStorage.getItem('coop_app_name')||'ECOSMART';}
  }catch(e){APP_NAME=localStorage.getItem('coop_app_name')||'ECOSMART';}
  applyBranding(APP_NAME, BANK);
  $('gate').hidden=true;$('splash').hidden=true;$('app').hidden=false;resetIdle();
  const role=user.role;
  if(role==='Admin') localStorage.removeItem('modperms_'+user.userId);
  const canWrite    =['Admin','CEO','BranchManager','Operator','Collector'].includes(role);
  const canReport   =canWrite;
  const canSettings =['Admin','CEO','BranchManager'].includes(role);
  const canSociety  =['Admin','CEO','BranchManager'].includes(role);
  const isAdmin     =role==='Admin';

  const roleLabel=role.replace(/([a-z])([A-Z])/g,'$1 $2');
  const branchLabel=(role!=='Admin'&&role!=='Director')?' · '+esc(user.branch||'—'):'';

  // Topbar: show avatar + name + sign out
  const avatar=localStorage.getItem('avatar_'+user.userId);
  const avatarHtml=avatar
    ?`<img src="${avatar}" class="topbar-avatar" title="My profile" onclick="showView('account')" />`
    :`<div class="topbar-avatar-placeholder" title="My profile" onclick="showView('account')">${esc((user.name||'?')[0].toUpperCase())}</div>`;
  $('who').innerHTML=
    `${avatarHtml}`+
    `<div style="text-align:right"><div style="font-size:13px;font-weight:600;color:#111827">${esc(user.name)}</div>`+
    `<div style="font-size:11px;color:#6b7280">${esc(roleLabel)}${branchLabel}</div></div>`+
    `<button id="forceRefreshBtn" style="margin-left:4px;font-size:11px;padding:3px 8px;background:#f3f4f6;border:1px solid #d1d5db;border-radius:5px;cursor:pointer" title="Clear app cache and reload">Reload</button>`+
    `<button id="logoutBtn" style="margin-left:4px">Sign out</button>`;

  // Sidebar last-login + avatar (PWA)
  if($('nav_lastlogin')){
    const avHtml=avatar
      ?`<img src="${avatar}" class="nl-avatar" />`
      :`<div class="nl-avatar-ph">${esc((user.name||'?')[0].toUpperCase())}</div>`;
    $('nav_lastlogin').innerHTML=
      avHtml+
      `<div class="nl-info">`+
      `<div class="nl-name">${esc(user.name)}</div>`+
      `<div class="nl-role">${esc(roleLabel)}${branchLabel}</div>`+
      (user.lastLogin?`<div class="nl-login">Last login: ${esc(user.lastLogin)}</div>`:'')+
      `</div>`;
  }

  // Role-based visibility
  document.querySelectorAll('.add-only').forEach(el    =>el.style.display=canWrite    ?'':'none');
  document.querySelectorAll('.report-only').forEach(el =>el.style.display=canReport   ?'':'none');
  document.querySelectorAll('.settings-only').forEach(el=>el.style.display=canSettings?'':'none');
  document.querySelectorAll('.society-only').forEach(el =>el.style.display=canSociety  ?'':'none');
  document.querySelectorAll('.admin-only').forEach(el  =>el.style.display=isAdmin     ?'':'none');
  if(role==='Director'){
    document.querySelectorAll('.no-director').forEach(el=>el.style.display='none');
    document.querySelectorAll('.no-director-passbook').forEach(el=>el.style.display='none');
    document.querySelectorAll('.report-only').forEach(el=>el.style.display='block');
  }
  const canApproval=['Admin','CEO','BranchManager','Director'].includes(role);
  document.querySelectorAll('.approval-role').forEach(el=>{
    // Skip navbtn elements — applyModulePerms handles nav visibility
    if(el.classList.contains('navbtn')) return;
    if(!canApproval){el.style.display='none';return;}
    if(role==='Director'&&el.classList.contains('add-only')){el.style.display='none';return;}
    el.style.display=(el.tagName==='BUTTON')?'inline-flex':'block';
  });
  // Apply per-user module permissions (overrides defaults)
  if(role!=='Admin'){try{const pr=await api('user_get_perms',{userId:user.userId});if(pr&&pr.perms&&pr.perms.length)setModulePerms(user.userId,pr.perms);}catch(e){}}
  applyModulePerms(user.userId, role);
  // Show PDF button in PWA
  if($('r_pdf')) $('r_pdf').style.display=isPWA()?'inline-flex':'none';
  // applyBranding already sets nav_bank to APP_NAME — no need to repeat here
  populateBranchSelects(); populateCollectorSelect();
  loadProfile();
  checkApprovalNotifications();
  showView('dashboard');
}

/* ── RECEIPT TOAST ─────────────────────────────────────────── */
function showReceiptToast(receipt){
  const existing=document.getElementById('receipt_toast');
  if(existing) existing.remove();
  const d=document.createElement('div');
  d.id='receipt_toast';
  d.style.cssText='position:fixed;top:20px;left:50%;transform:translateX(-50%);background:#fff;border:2px solid #16a34a;border-radius:14px;padding:16px 24px;z-index:9999;box-shadow:0 8px 32px rgba(0,0,0,.18);text-align:center;min-width:260px;animation:slideDown .3s ease';
  d.innerHTML='<div style="font-size:28px;margin-bottom:6px">✅</div>'+
    '<div style="font-size:16px;font-weight:700;color:#16a34a;margin-bottom:4px">Receipt Added</div>'+
    '<div style="font-size:13px;font-weight:600;color:#0f172a;font-family:monospace">'+esc(receipt.receiptNo||'')+'</div>'+
    '<div style="font-size:12px;color:#6b7280;margin-top:4px">'+rupee(receipt.amount||0)+' · '+esc(receipt.mode||'')+'</div>';
  document.body.appendChild(d);
  setTimeout(()=>{d.style.animation='slideUp .3s ease';setTimeout(()=>d.remove(),300);},3000);
}

/* ── LOANS + MEMBERS SUB-TABS ─────────────────────────────── */
function switchLoansTab(tab, btn){
  ['add-loan','active-loans','closed-loans'].forEach(t=>{
    const p=document.getElementById('loans-panel-'+t);
    if(p) p.style.display=(t===tab)?'':'none';
  });
  document.querySelectorAll('#view-loans .subnav-btn').forEach(b=>b.classList.remove('active'));
  if(btn) btn.classList.add('active');
  if(tab==='closed-loans'){
    loadLoanHistory(); return;
  }
  if(tab==='active-loans'){
    const _targetEl=document.getElementById('l_active_list');
    if(!allLoans||!allLoans.length){
      if(_targetEl) _targetEl.innerHTML='<p class="msg">Loading…</p>';
      api('loans_list').then(({rows})=>{allLoans=rows||[];renderLoanSubList('active');})
        .catch(err=>{if(_targetEl)_targetEl.innerHTML='<p class="err">'+err.message+'</p>';});
    } else {
      renderLoanSubList('active');
    }
  }
}
function switchMembersTab(tab, btn){
  ['add-member','members-list','defranchised'].forEach(t=>{
    const p=document.getElementById('members-panel-'+t);
    if(p) p.style.display=(t===tab)?'':'none';
  });
  document.querySelectorAll('#view-members .subnav-btn').forEach(b=>b.classList.remove('active'));
  if(btn) btn.classList.add('active');
  if(tab==='members-list') loadMembersList();
  if(tab==='defranchised') loadDefranchisedList();
}
function renderLoanSubList(type){
  const target=type==='active'?'l_active_list':'l_all_list';
  const searchId=type==='active'?'l_active_search':'l_all_search';
  const q=(document.getElementById(searchId)?.value||'').toLowerCase();
  const rows=(allLoans||[]).filter(r=>{
    if(type==='active'&&(r['Status']||'').toLowerCase()==='closed') return false;
    if(!q) return true;
    return Object.values(r).some(v=>String(v).toLowerCase().includes(q));
  });
  const el=document.getElementById(target);
  if(!rows.length){el.innerHTML='<p class="msg">No loans found.</p>';return;}
  const cols=['Loan ID','Borrower','Branch','Amount','Balance','Status'];
  const money=/amount|balance/i;
  let h='<table><thead><tr>'+cols.map(c=>'<th>'+c+'</th>').join('')+'<th></th></tr></thead><tbody>';
  rows.forEach(r=>{
    const lid=esc(r['Loan ID']||'');
    h+='<tr style="cursor:pointer" data-lid="'+lid+'" onclick="openLoanFromSubList(this)">';
    cols.forEach(c=>{h+='<td style="white-space:nowrap">'+(money.test(c)?rupee(r[c]||0):esc(r[c]||''))+'</td>';});
    h+='<td><button class="ghost" style="font-size:10px;padding:2px 6px" data-lid="'+lid+'" onclick="event.stopPropagation();openLoanFromSubList(this)">Open</button></td></tr>';
  });
  el.innerHTML=h+'</tbody></table>';
}
function _showRestructLetterOptions(){
  const rem=String(window._lastLedgerRemarks||'');
  const m=rem.match(/\[RESTRUCTURED FROM (\S+) on ([^\]]+)\]/);
  if(m){ _doRestructLetterFromLedger(m[1],m[2]); return; }
  const today=new Date().toISOString().split('T')[0];
  openModal('Print Restructuring Letter',
    '<p style="font-size:13px;margin:0 0 14px">Original loan ID not found in remarks.<br>Please enter it:</p>'
    +'<div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:14px">'
    +'<label style="font-size:12px;font-weight:700;color:var(--muted);display:flex;flex-direction:column;gap:4px">Original Loan ID<input id="_rl_oldid" placeholder="e.g. ECO00025" style="font-size:14px;padding:8px 10px;border:1.5px solid var(--border);border-radius:var(--r-sm);font-family:inherit" /></label>'
    +'<label style="font-size:12px;font-weight:700;color:var(--muted);display:flex;flex-direction:column;gap:4px">Restructure Date<input id="_rl_date" type="date" value="'+today+'" style="font-size:14px;padding:8px 10px;border:1.5px solid var(--border);border-radius:var(--r-sm);font-family:inherit" /></label>'
    +'</div>'
    +'<div style="display:flex;gap:8px">'
    +'<button class="primary" onclick="_printRestructLetterManual()">Print letter</button>'
    +'<button class="ghost" onclick="closeModal()">Cancel</button>'
    +'</div>'
  );
}
function _printRestructLetterManual(){
  const oldId=(document.getElementById('_rl_oldid')?.value||'').trim().toUpperCase();
  const dt=(document.getElementById('_rl_date')?.value||new Date().toISOString().split('T')[0]);
  if(!oldId){showToast('Please enter the original loan ID','warn');return;}
  closeModal();
  _doRestructLetterFromLedger(oldId,dt);
}
function _doRestructLetterFromLedger(oldLid,restDate){
  const lf=(allLoans||[]).find(l=>(l['Loan ID']||l.loan_id)===lastLedgerLoanId)||{};
  const r={
    oldLoanId:oldLid, newLoanId:lastLedgerLoanId,
    borrower:lf.Borrower||lf.borrower||'', memberId:lf['Member ID']||lf.member_id||'',
    asOf:restDate, outstandingPrincipal:lf.Amount||lf.amount||0,
    newPrincipal:lf.Amount||lf.amount||0,
    arrearsTotal:0, arrearOption:'A', payMode:'Cash', payRef:'', arrearReceiptNo:'',
    suggestedTenure:lf.tenure_months||'—',
    current:{ratePct:'—',method:'—',frequency:'—'},
    next:{ratePct:lf.rate_annual!=null?(Number(lf.rate_annual)*100).toFixed(2)+'%':'—',
      method:lf.method||lf.Method||'Flat',
      frequency:lf.frequency||lf.Frequency||'Monthly',
      tenureMonths:lf.tenure_months||'—', emi:lf.custom_emi||'—',
      firstDue:lf.first_emi_date||restDate, lastDue:'—', totalRepayable:0},
    old:{emi:'—',remainingPayable:'—'}
  };
  printRestructureLetter(r);
}
function printRestructureLetterFromClosed(i){
  const item=lhAllLoans[i]; if(!item) return;
  const l=item.loan;
  const rem=String(l.remarks||'');
  const m=rem.match(/\[RESTRUCTURED INTO (\S+) on ([^\]]+)\]/);
  if(!m){showToast('Could not find restructure details in loan remarks','err');return;}
  const newLid=m[1], restDate=m[2];
  const r={
    oldLoanId:l.loan_id, newLoanId:newLid, borrower:l.borrower, memberId:l.member_id||'',
    asOf:restDate, outstandingPrincipal:l.amount, newPrincipal:l.amount,
    arrearsTotal:0, arrearOption:'A', payMode:'Cash', payRef:'', arrearReceiptNo:'',
    suggestedTenure:l.tenure_months||'—',
    current:{ratePct:(l.rate_annual!=null?(Number(l.rate_annual)*100).toFixed(2):0),
      method:l.method||'Flat',frequency:l.frequency||'Monthly'},
    next:{ratePct:(l.rate_annual!=null?(Number(l.rate_annual)*100).toFixed(2):0),
      method:l.method||'Flat',frequency:l.frequency||'Monthly',
      tenureMonths:l.tenure_months||'—',emi:l.custom_emi||'—',
      firstDue:l.first_emi_date||restDate,lastDue:'—',totalRepayable:l.totalRepayable||0},
    old:{emi:'—',remainingPayable:'—'}
  };
  printRestructureLetter(r);
}
function openLoanFromSubList(el){const lid=el.dataset.lid||el.closest("[data-lid]")?.dataset.lid||"";if(!lid)return;showView("repayments");setTimeout(()=>openLedger(lid),200);}
function filterActiveLoans(){renderLoanSubList('active');}
function filterAllLoans(){renderLoanSubList('all');}
function loadDefranchisedList(){
  const el=document.getElementById('m_def_list');if(!el)return;
  el.innerHTML='<p class="msg">Loading…</p>';
  api('members_list').then(({rows})=>{
    const defranchised=(rows||[]).filter(r=>(r._status||'').includes('Defranchis'));
    if(!defranchised.length){el.innerHTML='<p class="msg">No defranchised members.</p>';return;}
    let h='<table><thead><tr><th>Member ID</th><th>Full Name</th><th>Phone</th><th>Branch</th><th></th></tr></thead><tbody>';
    defranchised.forEach(r=>{
      h+=`<tr style="background:#fef2f2;opacity:.8">
        <td style="font-weight:600">${esc(r['Member ID']||'')}</td>
        <td style="color:#dc2626">${esc(r['Full Name']||'')}</td>
        <td>${esc(r.Phone||'')}</td>
        <td>${esc(r.Branch||'')}</td>
        <td><button class="ghost" style="font-size:10px;padding:2px 6px;color:#16a34a" onclick="toggleDefranchise('${esc(r['Member ID']||'')}','${esc(r['Full Name']||'')}',true)">Reinstate</button></td>
      </tr>`;
    });
    el.innerHTML=h+'</tbody></table>';
  }).catch(err=>{el.innerHTML='<p class="err">'+err.message+'</p>';});
}
async function toggleDefranchise(memberId, name, isCurrentlyDefranchised){
  const action=isCurrentlyDefranchised?'Reinstate':'Defranchise';
  const colour=isCurrentlyDefranchised?'#16a34a':'#dc2626';
  const msg=isCurrentlyDefranchised
    ?'Member <b>'+esc(name)+'</b> will be reinstated as an active member.'
    :'Member <b>'+esc(name)+'</b> will be marked as <b>Defranchised</b>. Their name stays in the list but highlighted in red.';
  window._defParams={mid:memberId,def:defranchise};
  openModal(action+' Member',
    '<div style="padding:4px 0">'+
    '<div style="text-align:center;font-size:36px;margin-bottom:10px">'+(isCurrentlyDefranchised?'✅':'⚠️')+'</div>'+
    '<p style="font-size:13px;color:#374151;text-align:center;margin-bottom:14px">'+msg+'</p>'+
    '<div style="display:flex;gap:10px;justify-content:flex-end">'+
      '<button class="ghost" onclick="closeModal()">Cancel</button>'+
      '<button class="primary" style="background:'+colour+'" onclick="_defParams&&confirmDefranchise(_defParams.mid,_defParams.def)">'+action+'</button>'+
    '</div></div>'
  );
}
async function confirmDefranchise(memberId, defranchise){
  try{
    await api('member_defranchise',{memberId, defranchise});
    showToast('Member '+(defranchise?'defranchised':'reinstated'),'ok');
    closeModal();
    loadMembersList();
  }catch(err){showToast('Error: '+err.message,'err');}
}
function filterMembersList(){
  const q=(document.getElementById('m_search')?.value||'').toLowerCase().trim();
  if(!allMembers||!allMembers.length) return;
  const filtered=q?allMembers.filter(r=>Object.values(r).some(v=>String(v).toLowerCase().includes(q))):allMembers;
  renderListHtml(filtered,'m_list','member','member');
}
function loadMembersList(){
  const el=document.getElementById('m_list');
  if(!el){console.warn('m_list element not found');return;}
  el.innerHTML='<p class="msg">Loading members…</p>';
  api('members_list').then(({rows})=>{
    allMembers=rows||[];
    if(!allMembers.length){el.innerHTML='<p class="msg">No members found.</p>';return;}
    const q=(document.getElementById('m_search')?.value||'').toLowerCase().trim();
    const display=q?allMembers.filter(r=>Object.values(r).some(v=>String(v).toLowerCase().includes(q))):allMembers;
    renderListHtml(display,'m_list','member','member');
  }).catch(err=>{
    console.error('membersList error:',err);
    el.innerHTML='<p class="err">'+esc(err.message)+'</p>';
  });
}

/* ── NAVIGATION ──────────────────────────────────────────────── */
async function populateBranchSelects(){
  let names=[];
  try{const{branches}=await api('branches_list');names=(branches||[]).map(b=>b.Branch).filter(Boolean);}catch(e){}
  if(!names.length) names=['Main Branch'];
  const locked=(session.role==='BranchManager'||session.role==='Operator');
  document.querySelectorAll('select.branch-select').forEach(sel=>{
    const cur=sel.value;
    sel.innerHTML=names.map(n=>`<option>${esc(n)}</option>`).join('');
    if(locked&&session.branch){if(!names.includes(session.branch))sel.innerHTML+=`<option>${esc(session.branch)}</option>`;sel.value=session.branch;sel.disabled=true;}
    else if(cur&&names.includes(cur)) sel.value=cur;
  });
}
const VIEW_TITLES={dashboard:'Dashboard',members:'Members',loans:'Loans',repayments:'Repayments',
  deposits:'Fixed Deposits',savings:'Savings',shares:'Share Capital',transfers:'Transfers',
  society:'Society Bank',expenses:'Expenses',reports:'Reports',approvals:'Loan Approvals',foir:'FOIR Calculator','member-portal-admin':'Members Portal','loan-history':'Loan History',
  settings:'Settings',users:'Users',activity:'Activity Log',account:'My Account'};
function showView(v){
  if(v==='account'){const saved=localStorage.getItem(FS_KEY)||'14';
    const rng=document.getElementById('fs_range');if(rng)rng.value=saved;
    const lbl=document.getElementById('fs_label');if(lbl)lbl.textContent=saved+'px';}
  document.querySelectorAll('.view').forEach(s=>s.hidden=true);
  const vEl=$('view-'+v); if(!vEl) return;
  vEl.hidden=false;
  document.querySelectorAll('.navbtn').forEach(b=>b.classList.toggle('active',b.dataset.view===v));
  setViewTitle(VIEW_TITLES[v]||v);
  toggleNav(false); refresh(v);
}
function refresh(v, manual=false){
  if(v==='dashboard')   loadDashboard();
  if(v==='members'){loadList('members_list','m_list','member','member').then(()=>{if(manual)showToast('Members refreshed','ok');});}
  if(v==='loans'){loadLoansList();}
  if(v==='loan-history'){loadLoanHistory();}
  if(v==='notices'){loadOverdueLoans(Number($('notice_days')?.value||7));}
  if(v==='foir'){initFOIR();}
  if(v==='member-portal-admin'){loadMemberPortalAdmin();}
  if(v==='deposits')    loadList('deposits_list','d_list',null,'deposits');
  if(v==='savings')     loadSavingsList();
  if(v==='shares'){loadShareSummary();loadSharesList();}
  if(v==='activity'){_actAllRows=[];loadActivityLog(true);}
  if(v==='expenses'){api('expenses_list').then(r=>{expAllRows=r.rows||[];renderExpensesTable(expAllRows);}).catch(e=>$('e_list').innerHTML=`<p class='err'>${e.message}</p>`);}
  if(v==='repayments')  loadRepaymentLoans();
  if(v==='society'&&session.role) loadSociety();
  if(v==='approvals')   loadApprovals();
  if(v==='reports'){
    repPeriodToggle();
    document.querySelectorAll('.audit-only').forEach(e=>e.hidden=!AUDIT_ROLES.includes(session.role));
    if(!val('rep_from')){
      const now=new Date(); const fyYear=now.getMonth()>=3?now.getFullYear():now.getFullYear()-1;
      $('rep_from').value=`${fyYear}-04-01`; $('rep_to').value=now.toISOString().split('T')[0];
    }
  }
  if(v==='users'&&session.role==='Admin'){loadUsers();loadUserDropdown();}
  if(v==='settings'&&['Admin','CEO','BranchManager'].includes(session.role)){loadSettings();loadBranches();if(session.role==='Admin')loadHierarchy();}
}

/* ── TOAST ───────────────────────────────────────────────────── */
function showToast(msg,type){
  let t=$('app-toast');
  if(!t){t=document.createElement('div');t.id='app-toast';document.body.appendChild(t);}
  t.textContent=msg; t.className='toast toast-'+(type||'ok')+' toast-show';
  clearTimeout(t._timer); t._timer=setTimeout(()=>{t.className='toast';},4000);
}

/* ── DASHBOARD ───────────────────────────────────────────────── */
// ── MONTHLY INTEREST DETAIL ─────────────────────────────────────
let _intFrom='', _intTo='';
function openInterestDetail(){
  const now=new Date();
  _intFrom=_intFrom||`${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-01`;
  const last=new Date(now.getFullYear(),now.getMonth()+1,0);
  _intTo=_intTo||`${last.getFullYear()}-${String(last.getMonth()+1).padStart(2,'0')}-${String(last.getDate()).padStart(2,'0')}`;
  showView('interest-detail');
  // Set date inputs after the section is visible
  setTimeout(()=>{
    const fi=document.getElementById('int_from');
    const ti=document.getElementById('int_to');
    if(fi&&!fi.value) fi.value=_intFrom;
    if(ti&&!ti.value) ti.value=_intTo;
    _loadInterestDetail(_intFrom,_intTo);
  },0);
}
function _intSetThisMonth(){
  const now=new Date();
  const f=`${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-01`;
  const last=new Date(now.getFullYear(),now.getMonth()+1,0);
  const t=`${last.getFullYear()}-${String(last.getMonth()+1).padStart(2,'0')}-${String(last.getDate()).padStart(2,'0')}`;
  const fi=document.getElementById('int_from');const ti=document.getElementById('int_to');
  if(fi)fi.value=f;if(ti)ti.value=t;
  _intFrom=f;_intTo=t;_loadInterestDetail(f,t);
}
function _intSetThisFY(){
  const now=new Date();
  const fyYear=now.getMonth()>=3?now.getFullYear():now.getFullYear()-1;
  const f=`${fyYear}-04-01`;const t=`${fyYear+1}-03-31`;
  const fi=document.getElementById('int_from');const ti=document.getElementById('int_to');
  if(fi)fi.value=f;if(ti)ti.value=t;
  _intFrom=f;_intTo=t;_loadInterestDetail(f,t);
}
async function _loadInterestDetail(from,to){
  const body=document.getElementById('int_body');
  const sumEl=document.getElementById('int_summary');
  if(body) body.innerHTML='<p class="msg">Loading…</p>';
  if(sumEl) sumEl.innerHTML='';
  try{
    const{rows,totals,fromDate,toDate}=await api('monthly_interest_detail',{fromDate:from,toDate:to});
    _intFrom=fromDate;_intTo=toDate;
    // Summary tiles
    const tile=(label,val,col)=>`<div class="stat" style="border-top-color:${col};cursor:default">`
      +`<span>${label}</span><b>${rupee(val)}</b></div>`;
    if(sumEl) sumEl.innerHTML=
      tile('Total Interest',totals.interest,'var(--blue)')
      +tile('Total EMI Due',totals.emi,'var(--head)')
      +tile('Total Principal',totals.principal,'#7c3aed')
      +tile('Collected in Period',totals.paid,'var(--ok)');
    if(!rows.length){
      if(body) body.innerHTML='<p class="msg">No loans had instalments due in this period.</p>';
      return;
    }
    let h='<table>'
      +'<thead><tr>'
      +'<th>Loan ID</th><th>Borrower</th><th>Branch</th>'
      +'<th style="text-align:center">Rate %</th><th style="text-align:center">Freq</th><th style="text-align:center">EMIs</th>'
      +'<th class="num" style="color:var(--blue)">Interest (₹)</th>'
      +'<th class="num">Principal (₹)</th>'
      +'<th class="num">EMI Due (₹)</th>'
      +'<th class="num">Collected (₹)</th>'
      +'<th style="text-align:center">Status</th>'
      +'</tr></thead><tbody>';
    rows.forEach(r=>{
      const diff=r['Paid']-r['EMI Due'];
      const paidCol=diff<-0.5?'color:var(--danger)':diff>0.5?'color:var(--ok)':'';
      const statusCol=r['Status']==='Active'?'color:var(--ok)':'color:var(--muted)';
      h+=`<tr>`
        +`<td style="font-family:monospace;font-size:11px">${esc(r['Loan ID'])}</td>`
        +`<td style="font-weight:600">${esc(r['Borrower'])}</td>`
        +`<td style="font-size:12px;color:var(--muted)">${esc(r['Branch'])}</td>`
        +`<td style="text-align:center">${r['Rate (%)'].toFixed(1)}%</td>`
        +`<td style="text-align:center;font-size:11px;color:var(--muted)">${esc(r['Frequency'])}</td>`
        +`<td style="text-align:center">${r['Instalments']}</td>`
        +`<td class="num" style="font-weight:700;color:var(--blue)">${rupee(r['Interest'])}</td>`
        +`<td class="num">${rupee(r['Principal'])}</td>`
        +`<td class="num">${rupee(r['EMI Due'])}</td>`
        +`<td class="num" style="font-weight:700;${paidCol}">${rupee(r['Paid'])}</td>`
        +`<td style="text-align:center;font-size:11px;${statusCol}">${esc(r['Status'])}</td>`
        +`</tr>`;
    });
    // Totals row
    h+=`<tr style="background:var(--chip-bg);font-weight:700;border-top:2px solid var(--border)">`
      +`<td colspan="6" style="padding:8px 10px">TOTAL (${rows.length} loans)</td>`
      +`<td class="num" style="color:var(--blue)">${rupee(totals.interest)}</td>`
      +`<td class="num">${rupee(totals.principal)}</td>`
      +`<td class="num">${rupee(totals.emi)}</td>`
      +`<td class="num">${rupee(totals.paid)}</td>`
      +`<td></td></tr>`;
    h+='</tbody></table>';
    if(body) body.innerHTML=h;
  }catch(err){if(body) body.innerHTML=`<p class="err">${err.message}</p>`;}
}
function _applyInterestFilter(){
  const f=document.getElementById('int_from')?.value;
  const t=document.getElementById('int_to')?.value;
  if(!f||!t){showToast('Please set both From and To dates','warn');return;}
  _intFrom=f;_intTo=t;_loadInterestDetail(f,t);
}

async function loadDashboard(){
  $('dash').innerHTML='<p class="msg">Loading…</p>';$('dash_overdue').innerHTML='';
  try{const{stats,overdue,extraStats}=await api('dashboard_stats');
    const mkStat=(l,v,c,nav,sub='')=>`<div class="stat ${c}" onclick="${nav.startsWith('_')?nav.slice(1)+'()':"showView('"+nav+"')"}">`+
      `<span>${l}</span><b>${v}</b></div>`;
    let html=
      mkStat('Active Loans',stats.activeLoanCount||stats.loanCount,'ok','loans')+
      mkStat('Total Disbursed',rupee(stats.totalDisbursed),'','loans')+
      mkStat('Due This Month',rupee(stats.dueThisMonth),'','repayments')+
      mkStat('Collected This Month',rupee(stats.collectedThisMonth||0),'ok','repayments')+
      mkStat('Loans in Arrears',stats.overdueCount,stats.overdueCount?'warn':'ok','repayments')+
      mkStat('Total Arrears',rupee(stats.totalArrears),stats.totalArrears>0?'warn':'ok','repayments');
    if(extraStats){
      html+=
        ((['Admin','CEO'].includes(session?.role))?mkStat('Monthly Interest Earned',rupee(extraStats.interestDueMonth),'','_openInterestDetail'):
          mkStat('Interest Due This Month',rupee(extraStats.interestDueMonth),'','repayments'))+
        mkStat('Principal Due This Month',rupee(extraStats.principalDueMonth),'','repayments')+
        mkStat('New Loans This Month',extraStats.newLoansThisMonth,'ok','loans')+
        mkStat('FDs Held (active)',rupee(extraStats.totalFDHeld),'','deposits')+
        mkStat('Total Savings Balance',rupee(extraStats.totalSavingsBalance),'','savings')+
        mkStat('Share Capital Collected',rupee(extraStats.totalShareCapital),'ok','shares');
      if(extraStats.expiringFDs&&extraStats.expiringFDs.length)
        $('dash_overdue').innerHTML+=
          '<h3 style="margin-top:16px;color:#d97706">FDs Expiring in Next 30 Days ('+extraStats.expiringFDs.length+')</h3>'+
          dashTable(extraStats.expiringFDs);
    }
    $('dash').innerHTML=html;
    $('dash_overdue').innerHTML=overdue&&overdue.length
      ?'<h3 style="font-size:13px;font-weight:700;color:#dc2626;margin:12px 0 6px">Loans with Missed EMIs (arrears as of today)</h3>'+dashTable(overdue)
      :'<p class="msg" style="color:#16a34a;padding:12px">All EMIs up to date — no arrears.</p>';
    if(extraStats&&extraStats.newLoansDetail&&extraStats.newLoansDetail.length){
      $('dash_overdue').innerHTML+='<h3 style="margin-top:16px">New Loans This Month</h3>'+dashTable(extraStats.newLoansDetail);}
  }catch(err){$('dash').innerHTML=`<p class="err">${err.message}</p>`;}
}

/* ── GENERIC LIST ────────────────────────────────────────────── */
async function loadList(action,target,linkKind,editKey){
  try{const _r=await api(action);const rows=_r.rows||_r.data||[];
    if(action==='loans_list')    allLoans=rows;
    if(action==='deposits_list') allDeposits=rows;
    if(action==='savings_list'){
      allSavings=rows;
      // Format Rate as % for display (stored as decimal e.g. 0.04 → 4.00%)
      rows.forEach(r=>{ if(r.Rate!==undefined) r.Rate=(Number(r.Rate)*100).toFixed(2)+'%'; });
    }
    if(action==='members_list')  allMembers=rows;
    renderListHtml(rows,target,linkKind,editKey);
  }catch(err){$(target).innerHTML=`<p class="err">${err.message}</p>`;}
}
let allLoans=[],allDeposits=[],allSavings=[],allMembers=[];
function filterList(rows,query,target,linkKind,editKey){
  const q=(query||'').toLowerCase().trim();
  const filtered=!q?rows:rows.filter(r=>Object.values(r).some(v=>String(v).toLowerCase().includes(q)));
  renderListHtml(filtered,target,linkKind,editKey);
}
function renderListHtml(rows,target,linkKind,editKey){
  if(!rows||!rows.length){$(target).innerHTML='<p class="msg">Nothing to show.</p>';return;}
  const cols=Object.keys(rows[0]).filter(c=>!c.startsWith('_')); const money=/amount|emi|repayable|value|paid|balance|arrears|min|capital|collected|interest|total|fee|charge|penalty|principal|rate(?!\s*%)/i;
  const hasBtn=linkKind||editKey;
  let h='<table><tr>'+cols.map(c=>`<th>${esc(c)}</th>`).join('')+(hasBtn?'<th></th>':'')+' </tr>';
  rows.forEach(r=>{const id=r[cols[0]];
    const _isDef=(r['_status']||r._status||'').toLowerCase().includes('defranchis');
    h+='<tr'+(editKey==='member'&&_isDef?' style="opacity:.55;background:#fef2f2"':'')+'>'+ cols.map(c=>{
      if(money.test(c)) return `<td class="num">${rupee(r[c])}</td>`;
      if(c===cols[0]&&linkKind==='member') return `<td style="font-weight:600">${esc(r[c]||'')}</td>`;
      if(c==='Photo'||c==='ID Proof') return `<td style="color:${r[c]==='Yes'?'#16a34a':'#9ca3af'};font-weight:600">${r[c]}</td>`;
      return `<td>${esc(r[c]||'')}</td>`;
    }).join('');
    if(hasBtn){h+='<td>';
      if(linkKind==='loan'){
        h+=`<button class="ghost" data-loan="${esc(id)}">Schedule</button> `;
        if(['Admin','CEO'].includes(session.role)) h+=`<button class="ghost" style="color:#dc2626" onclick="deleteLoan('${esc(id)}')">Delete</button> `;
      }
      // member view handled by editKey block (avoids duplication)
      if(editKey==='expenses') h+=`<button class="ghost" data-voucher="${esc(id)}">Voucher</button> `;
      if(editKey){
        h+='<div style="display:flex;flex-direction:column;gap:2px">';
        if(editKey==='member'){
        const _ms=(r['_status']||'').toLowerCase();
        const _isDefMem=_ms.includes('defranchis');
        h+=`<button class="ghost" style="font-size:10px;padding:2px 6px;min-width:46px" onclick="viewMember('${esc(id)}')">View</button>`;
        h+=`<button class="ghost" style="font-size:10px;padding:2px 6px;min-width:46px;margin-top:2px;color:${_isDefMem?'#16a34a':'#dc2626'}" onclick="toggleDefranchise('${esc(id)}','${esc(r['Full Name']||'')}',${_isDefMem})">${_isDefMem?'Reinstate':'Defranchise'}</button>`;
      }
        h+=`<button class="ghost" style="font-size:10px;padding:2px 6px;min-width:46px" data-edit="${esc(editKey)}:${esc(id)}">Edit</button>`;
        if(editKey==='deposits') h+=`<button class="ghost" style="font-size:10px;padding:2px 6px" onclick="printFDCertificate('${esc(id)}')">Certificate</button>`;
        h+='</div>';
      }
      h+='</td>';}h+='</tr>';});
  $(target).innerHTML=h+'</table>';
}

/* ── CLEAR FORMS ─────────────────────────────────────────────── */
function clearForm(section){
  const maps={
    members:['m_FullName','m_DOB','m_Phone','m_Branch','m_Address','m_Aadhaar','m_PAN','m_BankName','m_BankAccount','m_IFSC','m_ShareCapitalCollected'],
    loans:['l_Borrower','l_MemberID','l_LoanType','l_Amount','l_RatePct','l_TenureMonths','l_SanctionDate','l_DisbursementDate','l_FirstEMIDate','l_CustomEMI','l_G1Name','l_G1MemberID','l_G2Name','l_G2MemberID','l_NewId'],
    deposits:['d_MemberID','d_Depositor','d_Amount','d_RatePct','d_TenureMonths','d_StartDate','d_PayoutMode','d_Nominee','d_Remarks'],
    savings:['s_MemberID','s_MemberName','s_Rate','s_MinBalance','s_OpenDate','s_Nominee','s_NewId'],
  shares:['sh_MemberID','sh_MemberName','sh_Shares','sh_AmtPerShare','sh_Total','sh_Date','sh_Note'],
    expenses:['e_Date','e_Description','e_Amount','e_Remarks','e_To'],
    passbook:['pb_SavingsID','pb_from','pb_to'],
  };
  (maps[section]||[]).forEach(id=>{if($(id))$(id).value='';});
  if(section==='members'&&$('m_Photo'))$('m_Photo').value='';
  if(section==='loans'){$('l_add').hidden=true;if($('l_schedCard'))$('l_schedCard').hidden=true;$('l_msg').textContent='';if($('l_NewIdWrap'))$('l_NewIdWrap').style.display='none';}
  if(section==='deposits'){$('d_add').hidden=true;if($('d_prev'))$('d_prev').innerHTML='';$('d_msg').textContent='';}
  if(section==='members'){$('m_msg').textContent='';clearEdit();}
  if(section==='passbook'){$('pb_summary').innerHTML='';if($('pb_rows'))$('pb_rows').innerHTML='';}
}
const EDIT_BTN={loans:'l_add',deposits:'d_add',expenses:'e_add',member:'m_add',savings:'s_open'};
const EDIT_VIEW={loans:'loans',deposits:'deposits',expenses:'expenses',member:'members',savings:'savings'};
const EDIT_MSG={loans:'l_msg',deposits:'d_msg',expenses:'e_msg',member:'m_msg',savings:'s_msg'};
function clearEdit(){
  editing={type:null,id:null};
  setText('l_add','Confirm & Save');$('l_add').hidden=true;
  setText('d_add','Confirm & Save');$('d_add').hidden=true;
  setText('e_add','Add expense');
  setText('m_add','Add member');
  setText('s_open','Open account');
  // Hide all edit-mode UI elements
  ['l_NewIdWrap','m_NewIdWrap','m_CurIdWrap','s_NewIdWrap'].forEach(id=>{const el=$(id);if(el)el.style.display='none';});
  if($('m_NewId'))$('m_NewId').value='';
  ['l_cancel_edit','d_cancel_edit','m_cancel_edit'].forEach(id=>{const el=$(id);if(el)el.style.display='none';});
}
function cancelEdit(section){
  clearForm(section);
  clearEdit();
  const msgs={loans:'l_msg',deposits:'d_msg',expenses:'e_msg',member:'m_msg'};
  const msgEl=$(msgs[section]);if(msgEl)msgEl.textContent='';
  const viewId={loans:'loans',deposits:'deposits',expenses:'expenses',member:'members'}[section];
  const formCard=document.querySelector('#view-'+viewId+' .card.add-only');
  if(formCard)formCard.scrollIntoView({behavior:'smooth',block:'start'});
}
function setText(id,t){if($(id))$(id).textContent=t;}
async function startEdit(key,id){
  try{
    showView(EDIT_VIEW[key]);
    if(key==='member'){const{member}=await api('member_get',{memberId:id});fillMember(member);}
    else{const{fields}=await api('reg_get',{key,id});fillReg(key,fields,id);}
    editing={type:key,id};
    const btn=EDIT_BTN[key];
    if(key==='member'){setText(btn,'Update member');}else{$(btn).hidden=false;setText(btn,'Update');}
    $(EDIT_MSG[key]).textContent='Editing '+id+' — change fields, then Update.';
    const cBtnId={loans:'l_cancel_edit',deposits:'d_cancel_edit',expenses:'e_cancel_edit',member:'m_cancel_edit'}[key];
    const cBtn=$(cBtnId);if(cBtn)cBtn.style.display='inline-flex';
  }catch(err){alert(err.message);}
}
function fillReg(key,f,id){
  if(key==='loans'){setV('l_Borrower',f.Borrower);setV('l_MemberID',f.MemberID||f.member_id);setV('l_LoanType',f.LoanType||f.loan_type);
    setV('l_Branch',f.Branch||f.branch);setV('l_Amount',f.Amount||f.amount);setV('l_RatePct',(Number(f.RateAnnual||f.rate_annual)||0)*100);
  if($('l_PenaltyRate'))$('l_PenaltyRate').value=(Number(f.penalty_rate||f.PenaltyRate||0.03)*100).toFixed(1);
  if($('l_EnquiryCode'))$('l_EnquiryCode').value=f.enquiry_code||f.EnquiryCode||'';
    setV('l_TenureMonths',f.TenureMonths||f.tenure_months);setV('l_Method',f.Method||f.method||'Flat');setV('l_Frequency',f.Frequency||f.frequency||'Monthly');
    setV('l_SanctionDate',f.SanctionDate||f.sanction_date);setV('l_DisbursementDate',f.DisbursementDate||f.disbursement_date);
    setV('l_FirstEMIDate',f.FirstEMIDate||f.first_emi_date);setV('l_CustomEMI',f.CustomEMI||f.custom_emi);
    // Show Change Loan ID field for BM, CEO, Admin (fix #5)
    if(['BranchManager','CEO','Admin'].includes(session.role)){
      if($('l_NewIdWrap'))$('l_NewIdWrap').style.display='';
      setV('l_NewId','');
      if($('l_NewId'))$('l_NewId').placeholder='leave blank to keep '+id;
    }
  }
  if(key==='deposits'){setV('d_Depositor',f.Depositor);setV('d_MemberID',f.MemberID);setV('d_DepositType',f.DepositType);
    setV('d_Branch',f.Branch);setV('d_Amount',f.Amount);setV('d_RatePct',(Number(f.RateAnnual)||0)*100);
    setV('d_TenureMonths',f.TenureMonths);setV('d_StartDate',f.StartDate);setV('d_PayoutMode',f.PayoutMode);setV('d_Remarks',f.Remarks);}
  if(key==='expenses'){setV('e_Date',f.Date);setV('e_Category',f.Category);setV('e_Description',f.Description);
    setV('e_Branch',f.Branch);setV('e_Amount',f.Amount);setV('e_Remarks',f.Remarks);
    $('e_ToWrap').hidden=(f.Category!=='External Expenses');}
}
function fillMember(m){setV('m_FullName',m.FullName);setV('m_DOB',m.DOB&&m.DOB.length>10?'':m.DOB);setV('m_Phone',m.Phone);
  setSelectValue('m_Branch',m.Branch);setV('m_Address',m.Address);setV('m_Aadhaar','');$('m_Aadhaar').placeholder='unchanged ('+(m.Aadhaar||'')+') — type to replace';
  setV('m_PAN',m.PAN);setV('m_BankName',m.BankName);setV('m_BankAccount',m.BankAccount);setV('m_IFSC',m.IFSC);
  setV('m_ShareCapitalCollected',m.ShareCapitalCollected||0);
  if($('m_MemberType'))$('m_MemberType').value=m.MemberType||'Original Member';
  if($('m_ShareCapitalMember')){$('m_ShareCapitalMember').value=m.ShareCapitalMember||'No';toggleShareCapital(m.ShareCapitalMember||'No');}
  // Show current Member ID as read-only, and Change ID field for Admin/CEO (Issue 1)
  const curIdWrap=$('m_CurIdWrap');if(curIdWrap){curIdWrap.style.display='';$('m_CurId')&&($('m_CurId').value=m.MemberID||'');}
  if(['Admin','CEO'].includes(session.role)){if($('m_NewIdWrap'))$('m_NewIdWrap').style.display='';setV('m_NewId','');if($('m_NewId'))$('m_NewId').placeholder='leave blank to keep '+m.MemberID;}
  else{if($('m_NewIdWrap'))$('m_NewIdWrap').style.display='none';}
  if(curIdWrap)curIdWrap.style.display='';}
function setV(id,v){if($(id))$(id).value=(v==null?'':v);}
function setSelectValue(sid,value){const sel=$(sid);if(!sel||!value)return;sel.value=value;if(sel.value!==value){const o=document.createElement('option');o.value=value;o.textContent=value;sel.appendChild(o);sel.value=value;}}

/* ── REPAYMENTS ──────────────────────────────────────────────── */
async function loadRepaymentLoans(){
  try{const{rows}=await api('loans_list');repLoans=rows;renderLoanList();}
  catch(err){$('r_loanlist').innerHTML=`<p class="err">${err.message}</p>`;}
}
function filterLoanList(){renderLoanList();}
function renderLoanList(){
  const q=(val('r_search')||'').toLowerCase();
  const rows=repLoans.filter(r=>!q||Object.values(r).some(v=>String(v).toLowerCase().includes(q)));
  if(!rows.length){$('r_loanlist').innerHTML='<p class="msg">No matching loans.</p>';return;}
  const cols=Object.keys(rows[0]); const money=/amount|emi|repayable|interest|total|principal|balance|paid/i;
  let h='<table><tr>'+cols.map(c=>`<th>${esc(c)}</th>`).join('')+'<th></th></tr>';
  rows.forEach(r=>{const _lid=esc(r[cols[0]]);h+=`<tr style="cursor:pointer" onclick="openLedger('${_lid}')">` +cols.map(c=>`<td>${money.test(c)?rupee(r[c]):esc(r[c])}</td>`).join('')+`<td><div style="display:flex;flex-direction:column;gap:2px"><button class="ghost" style="font-size:10px;padding:2px 5px" onclick="event.stopPropagation();openLedger('${_lid}')">Collect</button><button class="ghost" style="font-size:10px;padding:2px 5px" onclick="event.stopPropagation();openLedger('${_lid}')">View</button></div></td></tr>`;});
  $('r_loanlist').innerHTML=h+'</table>';
}
function openLedger(id){
  if(!id)return;
  var _p=document.getElementById('r_prepCard');
  var _rs=document.getElementById('r_restructCard');
  var _ov=document.getElementById('rs_overlay');
  if(_p) _p.hidden=true;
  if(_rs) _rs.hidden=true;
  if(_ov) _ov.style.display='none';
  $('r_LoanId').value=id;
  loadLedger();
}
function minimiseLedger(){['r_ledgerHead','r_addCard','r_recCard','r_schedCard'].forEach(x=>$(x).hidden=true);}
function buildReceiptSortBar(count){
  const sd=receiptSortOrder==='desc';
  const on="background:#1a3a8f;color:#fff;border-color:#1a3a8f";
  return ["<div style=\"display:flex;align-items:center;gap:8px;margin-bottom:6px\">",
    "<span style=\"font-size:11px;color:#6b7280;font-weight:600\">Sort:</span>",
    "<button class=\"ghost\" style=\"font-size:11px;padding:2px 10px;"+(sd?on:"")+" data-so=\"desc\" onclick=\"setSortOrder(this)\">Newest First</button>",
    "<button class=\"ghost\" style=\"font-size:11px;padding:2px 10px;"+(!sd?on:"")+" data-so=\"asc\" onclick=\"setSortOrder(this)\">Oldest First</button>",
    "<span style=\"margin-left:auto;font-size:11px;color:#9ca3af\">"+count+" receipt(s)</span>",
    "</div>"].join("");
}
function setSortOrder(btn){receiptSortOrder=btn.dataset.so;loadLedger();}
async function loadLedger(){
  const id=val('r_LoanId').trim();if(!id)return;curLoanId=id;
  try{const{ledger}=await api('repayment_ledger',{loanId:id});const s=ledger.summary;
    lastLedgerLoanId=id;$('r_ledgerHead').hidden=false;_rsMountLoanActions();$('r_ledgerTitle').textContent='Ledger — '+id;
    $('r_summary').innerHTML=summaryHtml([['Total Payable',rupee(s.totalPayable)],['Total EMI Paid',rupee(s.totalPaid)],
      ['Penalties Charged',s.totalPenalty>0?rupee(s.totalPenalty):'—'],
      ['Total Collected (EMI + Penalty)',rupee(Number(s.totalPaid||0)+Number(s.totalPenalty||0))],
      ['Balance Remaining',rupee(s.balanceRemaining)],['Scheduled Due To-Date',rupee(s.scheduledDueToDate)],
      ['Arrears / (Advance)',rupee(s.arrears)],['Next Due',s.nextDueDate+' · '+rupee(s.nextDueAmount)]]);
    $('r_addCard').hidden=(session.role==='Director');$('r_receiptBox').hidden=true;
    // ── Restructure badge ──────────────────────────────────────────
    window._lastLedger=ledger;
    _rcMountMenu();
    window._lastLedgerRemarks=String(ledger.loanRemarks||'');
    const _rBadge=document.getElementById('r_restructure_badge');
    if(_rBadge){
      const _rm=window._lastLedgerRemarks.match(/\[RESTRUCTURED FROM (\S+) on ([^\]]+)\]/);
      if(_rm){
        _rBadge.style.display='flex';
        _rBadge.innerHTML='<span style="font-size:12px;color:#7c3aed;font-weight:700">🔄 Restructured from <b>'+esc(_rm[1])+'</b> on '+esc(_rm[2])+'</span>'
          +'<button class="ghost" style="font-size:11px;padding:3px 8px;color:#7c3aed;border-color:#ddd6fe;margin-left:8px" onclick="printRestructureLetterFromLedger()">🖨 Print restructuring letter</button>';
      } else { _rBadge.style.display='none'; _rBadge.innerHTML=''; }
    }
    const _canEditRec=['Admin','CEO','BranchManager'].includes(session?.role||'');
    // Balance warning or close prompt
    const bal=ledger.summary.balanceRemaining||0;
    if($('r_closeLoanWrap')) $('r_closeLoanWrap').style.display=(_canEditRec&&bal<=0)?'inline-flex':'none';
    // Show warning when balance > 0
    if($('r_bal_warn')){
      if(bal>0){$('r_bal_warn').style.display='block';$('r_bal_warn').textContent='Balance remaining: '+rupee(bal);}
      else {$('r_bal_warn').style.display='none';}
    }
    // Sort receipts
    const _sorted=[...(ledger.receipts||[])].sort((a,b)=>{
      const da=new Date(a._rawDate||a.Date||0).getTime();
      const db2=new Date(b._rawDate||b.Date||0).getTime();
      return receiptSortOrder==='asc'?da-db2:db2-da;
    });
    const sortBar=buildReceiptSortBar(_sorted.length);
    let rh='<table style="table-layout:fixed;width:100%;border-collapse:separate;border-spacing:0">'
      +'<colgroup><col style="width:18%"><col style="width:7%"><col style="width:8%"><col style="width:7%"><col style="width:8%"><col style="width:7%"><col style="width:12%"><col style="width:auto"><col style="width:52px"></colgroup>'
      +'<thead><tr><th style="position:sticky;top:0;background:#f3f4f6;box-shadow:0 1px 0 #e2e8f0">Receipt No</th><th style="position:sticky;top:0;background:#f3f4f6;box-shadow:0 1px 0 #e2e8f0">Date</th><th class="num" style="position:sticky;top:0;background:#f3f4f6;box-shadow:0 1px 0 #e2e8f0">Amount</th><th class="num" style="position:sticky;top:0;background:#f3f4f6;box-shadow:0 1px 0 #e2e8f0">Penalty</th><th class="num" style="position:sticky;top:0;background:#f3f4f6;box-shadow:0 1px 0 #e2e8f0">Total</th><th style="position:sticky;top:0;background:#f3f4f6;box-shadow:0 1px 0 #e2e8f0">Mode</th><th style="position:sticky;top:0;background:#f3f4f6;box-shadow:0 1px 0 #e2e8f0">UTR / Ref No</th><th style="position:sticky;top:0;background:#f3f4f6;box-shadow:0 1px 0 #e2e8f0">Note</th><th style="position:sticky;top:0;background:#f3f4f6;box-shadow:0 1px 0 #e2e8f0"></th></tr></thead><tbody>';
        _sorted.forEach(x=>rh+=`<tr style="white-space:nowrap"><td style="font-size:10px;overflow:hidden;text-overflow:ellipsis">${esc(x.Receipt)}</td><td>${esc(x.Date)}</td><td class="num">${rupee(x.Amount)}</td>`+
      `<td class="num" style="color:${Number(x.Penalty||0)>0?'#dc2626':'#9ca3af'}">${Number(x.Penalty||0)>0?rupee(x.Penalty):'—'}</td>`+
      `<td class="num" style="font-weight:600">${rupee(Number(x.Amount||0)+Number(x.Penalty||0))}</td>`+
      `<td style="font-size:11px">${esc(x.Mode||'')} </td><td style="font-size:10px;font-family:monospace;color:#374151;overflow:hidden;text-overflow:ellipsis">${esc(x.Ref||'—')}</td><td style="color:#6b7280;overflow:hidden;text-overflow:ellipsis">${esc(x.Note||'')} </td>`+
      `<td><div style="display:flex;flex-direction:column;gap:2px">`+
        `<button class="ghost" style="font-size:10px;padding:1px 4px" data-rprint="${esc(x.Receipt)}">Print</button>`+

        (_canEditRec?`<button class="ghost" style="font-size:10px;padding:1px 4px" data-redit="1" data-rno="${esc(x.Receipt)}" data-ramt="${x.Amount}" data-rdate="${esc(x._rawDate||x.Date)}" data-rmode="${esc(x.Mode||'')} " data-rnote="${esc(x.Note||'')} " data-rpen="${x.Penalty||0}" data-rref="${esc(x.Ref||'')} ">Edit</button>`:'')+
        (_canEditRec?`<button class="ghost" style="font-size:10px;padding:1px 4px;color:#dc2626" data-rdel="${esc(x.Receipt)}" data-ramt="${x.Amount}" data-rmode="${esc(x.Mode||'')}" data-rdate="${esc(x._rawDate||x.Date)}" onclick="confirmDeleteReceipt(this)">Delete</button>`:'')+
      `</div></td>`
      +`</tr>`);
    $('r_recCard').hidden=false;$('r_receipts').innerHTML=rh+'</tbody></table>';
    const _selEl=$('r_sort_sel');if(_selEl)_selEl.value=receiptSortOrder;
    $('r_schedCard').hidden=false;$('r_sched').innerHTML=schedTable(ledger.schedule);
  }catch(err){alert(err.message);}
}
async function addReceipt(){
  const id=val('r_LoanId').trim();if(!id){alert('Load a loan first.');return;}
  const mode=val('r_Mode');
  const _rAmt=Number(val('r_Amount')||0);
  if(!_rAmt||_rAmt<=0){alert('Please enter an amount greater than zero.');return;}
  if(mode==='UPI'&&!val('r_Utr').trim()){alert('Please enter the UTR number for UPI.');return;}
  if(['NEFT','RTGS'].includes(mode)&&!val('r_Utr').trim()){alert('Please enter the reference for '+mode+'.');return;}
  $('r_msg').textContent='Saving…';
  try{
    const res=await api('repayment_add',{repayment:{LoanID:id,Date:val('r_Date'),
      Amount:val('r_Amount'),Mode:mode,Ref:val('r_Utr'),Note:val('r_Note'),PenaltyAmount:val('r_Penalty')||0,PenaltyType:val('r_PenaltyType')}});
    // Duplicate UTR detected
    if(res.duplicate){
      $('r_msg').textContent='';
      const e=res.existingReceipt||{};
      openModal('⚠️ Duplicate '+esc(res.mode)+' Reference',
        '<div style="padding:4px 0">'+
        '<p style="font-size:13px;color:#dc2626;font-weight:700;text-align:center;margin-bottom:12px">This reference number has already been recorded.</p>'+
        '<div style="background:#fef2f2;border:2px solid #fecaca;border-radius:10px;padding:14px;text-align:center;margin-bottom:14px">'+
          '<div style="font-size:11px;color:#9ca3af;margin-bottom:4px">'+esc(res.mode)+' Reference / UTR Number</div>'+
          '<div style="font-size:22px;font-weight:800;font-family:monospace;color:#dc2626;letter-spacing:.05em">'+esc(res.utrNumber)+'</div>'+
        '</div>'+
        '<table style="width:100%;border-collapse:collapse;font-size:12px;margin-bottom:14px;background:#f9fafb;border-radius:8px;overflow:hidden">'+
          '<tr style="background:#f3f4f6"><td style="padding:8px 12px;color:#6b7280;font-weight:600;width:45%">Existing Receipt No.</td><td style="padding:8px 12px;font-weight:700">'+esc(e.receiptNo||'—')+'</td></tr>'+
          '<tr><td style="padding:8px 12px;color:#6b7280;font-weight:600">Loan ID</td><td style="padding:8px 12px">'+esc(e.loanId||'—')+'</td></tr>'+
          '<tr style="background:#f3f4f6"><td style="padding:8px 12px;color:#6b7280;font-weight:600">Payment Date</td><td style="padding:8px 12px">'+esc(e.date||'—')+'</td></tr>'+
          '<tr><td style="padding:8px 12px;color:#6b7280;font-weight:600">Amount</td><td style="padding:8px 12px;font-weight:700">'+rupee(e.amount||0)+'</td></tr>'+
        '</table>'+
        '<p style="font-size:11px;color:#6b7280;text-align:center;margin-bottom:14px">Please verify with the member. If this is a different transaction, please check the UTR number and try again.</p>'+
        '<div style="text-align:center"><button class="primary" onclick="closeModal()">OK, Go Back</button></div>'+
        '</div>'
      );
      return;
    }
    const receipt=res.receipt;
    $('r_msg').textContent='';
    lastReceipt=receipt;
    $('r_Amount').value='';$('r_Utr').value='';$('r_Note').value='';
    // Clean toast notification - auto-dismisses
    showReceiptToast(receipt);
    loadLedger();
    loadRepaymentLoans();
    if($('r_pdf'))$('r_pdf').style.display=isPWA()?'inline-flex':'none';
  }catch(err){$('r_msg').textContent='';alert(err.message);}
}
const receiptSummary=r=>{
  const pairs=[['Bank',esc(r.bankName)],['Receipt No.',esc(r.receiptNo)],['Date',esc(r.date)],
    ['Borrower',esc(r.borrower)],['Mode',esc(r.mode)+(r.ref?' ('+esc(r.ref)+')':'')],['This payment',rupee(r.amount)]];
  if(r.penalty&&Number(r.penalty)>0) pairs.push(['Penalty',rupee(r.penalty)+(r.penaltyType?' ('+esc(r.penaltyType)+')':'')]);
  pairs.push(['EMIs paid till now',r.emisPaid],['Amount paid till now',rupee(r.amountPaidTillNow)],
    ['Pending loan amount',rupee(r.pendingAmount)]);
  if(r.arrears&&Number(r.arrears)>0) pairs.push(['Arrears (overdue)',`<b style="color:#dc2626">${rupee(r.arrears)}</b>`]);
  pairs.push(['Operator',esc(r.operator)]);
  return summaryHtml(pairs);
};
async function sharePastReceipt(receiptNo){
  try{const{receipt}=await api('receipt_print',{loanId:curLoanId,receiptNo});pdfReceiptObj(receipt);}
  catch(err){showToast('Error: '+err.message,'err');}
}
async function printPastReceipt(receiptNo){
  try{const{receipt}=await api('receipt_print',{loanId:curLoanId,receiptNo});printReceiptObj(receipt);}
  catch(err){alert(err.message);}
}
/* ── PRINT FUNCTIONS ─────────────────────────────────────────── */
/* PWA-safe print via srcdoc + onload */
function printTable(title, tableHtml){
  const now=new Date().toLocaleDateString('en-IN',{timeZone:'Asia/Kolkata',day:'2-digit',month:'short',year:'numeric'});
  const body=
    `<div style="display:flex;align-items:center;gap:12px;border-bottom:2px solid #111;padding-bottom:10px;margin-bottom:12px">`+
    `<img src="${LOGO_URL}" style="width:44px;height:44px;object-fit:contain" onerror=\"this.style.display=\'none\'\"/>`+
    `<div><div style="font-size:17px;font-weight:700">${esc(BANK)}</div>`+
    `<div style="font-size:12px;font-weight:600">${esc(title)}</div></div></div>`+
    tableHtml+
    `<div style="margin-top:14px;border-top:1px solid #aaa;padding-top:5px;font-size:9px;color:#888;text-align:center">Printed on ${now} · ${esc(BANK)}</div>`;
  const css=
    `@page{size:A4 landscape;margin:1.2cm}`+
    `*{box-sizing:border-box}body{font-family:Arial,sans-serif;font-size:10px;margin:0}`+
    `table{width:100%;border-collapse:collapse}th{background:#1a3a8f;color:#fff;font-size:9px;`+
    `text-transform:uppercase;padding:5px 7px;text-align:left;border:1px solid #aaa}`+
    `td{padding:4px 7px;border:1px solid #ddd;font-size:10px}`+
    `tr:nth-child(even) td{background:#f5f7fc}`;
  printDoc(body,css,'');
}
function getCurrentTableHtml(listId){
  const el=$(listId);if(!el)return'<p>No data.</p>';
  const tbl=el.querySelector('table');
  return tbl?tbl.outerHTML:'<p>No data to print.</p>';
}
function printDoc(inner,pageCss,extraCss){
  const base=`body{font-family:Arial,sans-serif;color:#000}
    .hd{display:flex;align-items:center;gap:14px;border-bottom:2px solid #333;padding-bottom:8px;margin-bottom:12px}
    .hd .lg{width:60px;height:60px;object-fit:contain}
    .hd h2{margin:0;font-size:20px}.hd h3{margin:2px 0 0;font-weight:normal;font-size:13px;color:#444}
    table{width:100%;border-collapse:collapse;margin-top:8px}
    th,td{border:1px solid #999;padding:4px 6px;text-align:right}
    th:nth-child(2),td:nth-child(2){text-align:left}th:first-child,td:first-child{text-align:left}
    table.meta td{border:0;text-align:left;padding:3px 6px}
    .sign{margin-top:44px;text-align:right;font-size:12px}
    .foot{margin-top:14px;border-top:1px solid #999;padding-top:6px;font-size:10px;color:#333;text-align:center}`;
  const html=`<!DOCTYPE html><html><head><meta charset="utf-8"><style>@page{}${pageCss}${base}${extraCss||''}</style></head><body>${inner}</body></html>`;
  const frame=document.createElement('iframe');
  frame.style.cssText='position:fixed;right:0;bottom:0;width:1px;height:1px;border:0;opacity:0';
  frame.srcdoc=html;
  let printed=false;
  function doPrint(){if(printed)return;printed=true;
    try{frame.contentWindow.focus();frame.contentWindow.print();}catch(e){}
    setTimeout(()=>{try{frame.remove();}catch(e){}},2000);}
  frame.onload=()=>setTimeout(doPrint,120);
  document.body.appendChild(frame);
  setTimeout(()=>{if(!printed)doPrint();},900);
}
function buildReceiptHtml(r){
  if(!r) return '';
  const inr=n=>'\u20b9'+Number(n||0).toLocaleString('en-IN',{minimumFractionDigits:2,maximumFractionDigits:2});
  const D='--------------------------------';
  return `<div class="rc">`+
    `<img src="${LOGO_URL}" class="rl" onerror=\"this.style.display=\'none\'\"/>`+
    `<div class="bn">${esc(BANK)}</div>`+
    `<div class="st">Loan Repayment Receipt</div>`+
    `<pre>${D}\nReceipt : ${esc(r.receiptNo)}\nDate    : ${esc(r.date)}\nLoan ID : ${esc(r.loanId)}\nBorrower: ${esc(r.borrower)}\nMode    : ${esc(r.mode)}${r.ref?' ('+esc(r.ref)+')':''}\n${D}\nThis EMI: ${inr(r.amount)}\n`+
    (r.penalty&&Number(r.penalty)>0?`Penalty : ${inr(r.penalty)} (${esc(r.penaltyType||'Late')})\nTotal   : ${inr(Number(r.amount||0)+Number(r.penalty||0))}\n`:'')+
    `${D}\nEMIs    : ${r.emisPaid}\nPaid    : ${inr(r.amountPaidTillNow)}\nBalance : ${inr(r.pendingAmount)}\n`+
    (r.arrears&&Number(r.arrears)>0?`ARREARS : ${inr(r.arrears)}\n`:'')+
    `${D}\nOperator: ${esc(r.operator)}\n${D}\n      ** THANK YOU **\n Computer Generated Receipt\n   No Signature Required</pre></div>`;
}
const receiptCss=`@page{size:72mm auto;margin:2mm 3mm}*{margin:0;padding:0;box-sizing:border-box}body{font-family:'Courier New',Courier,monospace;font-size:8.5pt;color:#000;width:66mm;background:#fff}.rc{width:100%;text-align:center}.rl{width:32px;height:32px;object-fit:contain;display:block;margin:2px auto 3px}.bn{font-size:11pt;font-weight:bold;letter-spacing:.5px;margin-bottom:1px}.st{font-size:8pt;margin-bottom:3px;font-style:italic}pre{font-family:'Courier New',Courier,monospace;font-size:8pt;white-space:pre;text-align:left;margin-top:4px;line-height:1.45}`;
function printReceiptObj(r){
  if(!r){alert('No receipt selected.');return;}
  printDoc(buildReceiptHtml(r),receiptCss,'');
}
/* PDF receipt (PWA only) — Portrait credit-card size via blob URL (#8) */
function pdfReceiptObj(r){
  if(!r){alert('No receipt selected.');return;}
  const rcss=["@page{size:76mm 127mm;margin:2mm 3mm}",
    "*{margin:0;padding:0;box-sizing:border-box}",
    "body{font-family:'Courier New',Courier,monospace;font-size:8pt;color:#000;width:72mm}",
    ".rc{width:100%;text-align:center}.rl{width:30px;height:30px;object-fit:contain;display:block;margin:2px auto 3px}",
    ".bn{font-size:10pt;font-weight:bold}.st{font-size:7.5pt}",
    "pre{font-size:7.5pt;white-space:pre;line-height:1.45}"].join("");
  printDoc(buildReceiptHtml(r), rcss, '');
}

function printHeader(subtitle){
  return `<div class="hd"><img src="${LOGO_URL}" class="lg" onerror=\"this.style.display=\'none\'\"/>`+
    `<div><h2>${esc(BANK)}</h2><h3>${esc(subtitle)}</h3></div></div>`;
}
function printSchedule(){
  if(!lastSchedule){alert('Load or preview a schedule first.');return;}
  const m=lastMeta||{};
  const info=`<table class="meta" style="width:100%">`+
    `<tr><td style="width:50%"><b>Borrower:</b> ${esc(m.borrower)}</td>`+
    `<td style="text-align:right"><b>Member ID:</b> ${esc(m.memberId)}</td></tr>`+
    `<tr><td><b>Loan Type:</b> ${esc(m.loanType)}</td>`+
    `<td style="text-align:right"><b>Tenure:</b> ${esc(m.tenure)} months (${esc(m.method)} · ${esc(m.frequency)})</td></tr></table>`;
  const sign=`<div class="sign">_______________________<br>Branch Manager Signature</div>`;
  const foot=`<div class="foot">${esc(m.branch)} Branch${m.branchAddress?' — '+esc(m.branchAddress):''}${m.branchPhone?' · Phone: '+esc(m.branchPhone):''}${m.email?' · Email: '+esc(m.email):''}</div>`;
  printDoc(printHeader('Amortization Schedule')+info+schedTable(lastSchedule)+sign+foot,'@page{size:A4;margin:1cm}','.hd{text-align:center;display:block}.hd h2{font-size:18px}body{font-size:9pt}table{font-size:9pt}th,td{font-size:9pt;padding:3px 5px}');
}

/* ── LOANS ───────────────────────────────────────────────────── */
async function populateCollectorSelect(branch){
  if(!$('l_Collector'))return;
  try{const{collectors}=await api('collectors_by_branch',{branch:branch||val('l_Branch')||''});
    $('l_Collector').innerHTML='<option value="">— select collector —</option>'+
      (collectors||[]).map(u=>`<option value="${esc(u.userId)}">${esc(u.name)} (${esc(u.branch)})</option>`).join('');
  }catch(e){}
}
async function loadCollectorsForBranch(branch){await populateCollectorSelect(branch);}
async function autofillMember(query,nameId,memberIdId){
  if(!query)return null;
  try{const{member}=await api('member_lookup',{query});
    if(nameId&&$(nameId))$(nameId).value=member.FullName||'';
    if(memberIdId&&$(memberIdId))$(memberIdId).value=member.MemberID||'';
    return member;
  }catch(e){return null;}
}
function roundCustomEMI(){
  const el=$('l_CustomEMI');if(!el||!el.value)return;
  const v=Number(el.value);if(!isNaN(v)&&v>0)el.value=String(Math.round(v));
}
function loanFromForm(){return{Borrower:val('l_Borrower'),MemberID:val('l_MemberID'),LoanType:val('l_LoanType'),
  Branch:val('l_Branch'),Amount:val('l_Amount'),RateAnnual:Number(val('l_RatePct'))/100,TenureMonths:val('l_TenureMonths'),
  Method:val('l_Method'),Frequency:val('l_Frequency'),SanctionDate:val('l_SanctionDate'),
  DisbursementDate:val('l_DisbursementDate'),FirstEMIDate:val('l_FirstEMIDate'),CustomEMI:val('l_CustomEMI'),
  Collector:val('l_Collector'),G1Name:val('l_G1Name'),G1MemberID:val('l_G1MemberID'),
  G2Name:val('l_G2Name'),G2MemberID:val('l_G2MemberID'),Recommendation:val('l_Recommendation'),
  PenaltyRate:val('l_PenaltyRate')?Number(val('l_PenaltyRate')):null,
  EnquiryCode:val('l_EnquiryCode')||''};}
async function previewLoan(){
  $('l_msg').textContent='Calculating…';
  try{const{result,meta}=await api('loan_preview',{loan:loanFromForm()});
    renderSchedule('PREVIEW (not yet saved)',result,meta);$('l_add').hidden=false;
    $('l_msg').textContent='Preview ready — review, then Confirm & Save.';
  }catch(err){$('l_msg').textContent='';alert(err.message);}
}
async function addLoan(){
  // FOIR EnquiryCode required for new loans (not edits or previews)
  if(editing.type!=='loans'){
    const _eCode=val('l_EnquiryCode').trim();
    if(!_eCode){
      alert('FOIR Enquiry Code is required before creating a Loan ID.\nPlease enter the Enquiry Code (e.g. ENQ-24-001).');
      if($('l_EnquiryCode'))$('l_EnquiryCode').focus();
      $('l_msg').textContent='';
      return;
    }
  }
  $('l_msg').textContent='Saving…';
  try{
    if(editing.type==='loans'){
      const fields=loanFromForm();
      const newId=val('l_NewId').trim();
      if(newId&&['CEO','Admin'].includes(session.role)) fields.NewLoanId=newId;
      const res=await api('reg_edit',{key:'loans',id:editing.id,fields});
      const finalId=res.id||newId||editing.id;
      if(res.renamed) showToast('Loan ID renamed to '+finalId,'ok');
      else showToast('Loan '+finalId+' updated','ok');
      $('l_msg').textContent='Updated '+finalId;clearEdit();
      if(lastLedgerLoanId===editing.id||lastLedgerLoanId===(res.id||editing.id)) loadLedger();
      loadLoansList();
      return;
    }
    const{id}=await api('loans_add',{loan:loanFromForm()});
    $('l_msg').textContent='Saved '+id;$('l_add').hidden=true;
    await loadList('loans_list','l_list','loan','loans');showSchedule(id);
    // Auto-fill approval form with new Loan ID (#6)
    if($('ap_LoanId'))$('ap_LoanId').value=id;
  }catch(err){$('l_msg').textContent='';alert(err.message);}
}
async function deleteLoan(id){
  const safeId=esc(id);
  openModal('Delete Loan',
    `<div style="padding:8px 0">
      <p style="font-size:14px;color:#374151;margin:0 0 8px">Delete loan <b>${safeId}</b>?</p>
      <p style="font-size:12px;color:#dc2626;background:#fef2f2;padding:8px 12px;border-radius:6px;margin:0 0 16px">
        This permanently deletes the loan and all repayment records. Cannot be undone.
      </p>
      <div style="display:flex;gap:8px;justify-content:flex-end">
        <button class="ghost" onclick="closeModal()">Cancel</button>
        <button class="primary" style="background:#dc2626" onclick="confirmDeleteLoan('${safeId}')">Delete permanently</button>
      </div></div>`
  );
}
async function confirmDeleteLoan(id){
  closeModal();
  try{await api('loan_delete',{id});showToast('Loan '+id+' deleted','ok');loadList('loans_list','l_list','loan','loans');}
  catch(err){showToast('Error: '+err.message,'err');}
}
async function showSchedule(id){
  try{const{result,meta}=await api('loan_schedule',{loanId:id});renderSchedule(id,result,meta);}
  catch(err){alert(err.message);}
}
function renderSchedule(title,result,meta){
  const s=result.summary;lastSchedule=result.schedule;lastMeta=meta||{};
  $('l_schedCard').hidden=false;$('l_schedTitle').textContent='Schedule — '+title;
  $('l_summary').innerHTML=summaryHtml([
    [s.frequency==='Daily'?'Daily Instalment':'Effective Instalment',rupee(s.effEMI)],
    [s.frequency==='Daily'?'Total Days':'Tenure (months)',s.frequency==='Daily'?s.tenureDays||s.effTenure:s.effTenure+' mo'],
    ['Total Interest',rupee(s.totalInterest)],['Total Repayable',rupee(s.totalRepayable)],
    ['Extra-Day Interest',rupee(s.extraInterest)+' ('+s.extraDays+' d)']]);
  lastMeta.tenure=s.nominalTenure;lastMeta.method=s.method;lastMeta.frequency=s.frequency;
  $('l_sched').innerHTML=schedTable(result.schedule);
  $('l_schedCard').scrollIntoView({behavior:'smooth'});
}

/* ── FIXED DEPOSITS ──────────────────────────────────────────── */
function depositFromForm(){return{Depositor:val('d_Depositor'),MemberID:val('d_MemberID'),DepositType:'Fixed Deposit',
  Branch:val('d_Branch'),Amount:val('d_Amount'),RateAnnual:Number(val('d_RatePct'))/100,TenureMonths:val('d_TenureMonths'),
  StartDate:val('d_StartDate'),PayoutMode:val('d_PayoutMode'),Remarks:val('d_Remarks'),Nominee:val('d_Nominee')};}
async function previewDeposit(){
  $('d_msg').textContent='Calculating…';
  try{const{result}=await api('deposit_preview',{deposit:depositFromForm()});
    $('d_prev').innerHTML=summaryHtml([['Principal',rupee(result.principal)],['Rate',result.annualRatePct+' %'],
      ['Tenure',result.tenureMonths+' mo'],['Maturity (compound)',rupee(result.maturityCompound)],
      ['Maturity (simple)',rupee(result.maturitySimple)]]);
    $('d_add').hidden=false;$('d_msg').textContent='Estimate shown — Confirm & Save to record it.';
  }catch(err){$('d_msg').textContent='';alert(err.message);}
}
async function addDeposit(){
  $('d_msg').textContent='Saving…';
  try{
    if(editing.type==='deposits'){await api('reg_edit',{key:'deposits',id:editing.id,fields:depositFromForm()});
      $('d_msg').textContent='Updated '+editing.id;clearEdit();return loadList('deposits_list','d_list',null,'deposits');}
    const{id}=await api('deposits_add',{deposit:depositFromForm()});
    $('d_msg').textContent='Saved '+id;$('d_add').hidden=true;loadList('deposits_list','d_list',null,'deposits');
  }catch(err){$('d_msg').textContent='';alert(err.message);}
}
async function fdWithdraw(){
  $('w_msg').textContent='Saving…';
  try{const{withdrawalNo,payout}=await api('fd_withdraw',{withdrawal:{DepositID:val('w_DepositID'),
    Type:val('w_Type'),Date:val('w_Date'),ReducedRate:val('w_ReducedRate')?Number(val('w_ReducedRate'))/100:'',
    PayoutAmount:val('w_Payout'),Note:val('w_Note')}});
    $('w_msg').textContent=withdrawalNo+' · payout '+rupee(payout);
  }catch(err){$('w_msg').textContent='';alert(err.message);}
}

/* ── SAVINGS ─────────────────────────────────────────────────── */
async function startSavingsEdit(savingsId){
  try{
    const{fields}=await api('reg_get',{key:'savings',id:savingsId});
    // Fill form
    setV('s_MemberID',    fields.MemberID||'');
    setV('s_MemberName',  fields.MemberName||'');
    setSelectValue('s_Branch', fields.Branch||'');
    setV('s_Rate',        fields.Rate||'');
    setV('s_MinBalance',  fields.MinBalance||'');
    setV('s_OpenDate',    fields.OpenDate||'');
    setV('s_Nominee',     fields.Nominee||'');
    if($('s_Remarks'))setV('s_Remarks', fields.Remarks||'');
    // Show change ID field
    const cidWrap=$('s_NewIdWrap');
    if(cidWrap){cidWrap.style.display='';setV('s_NewId','');if($('s_NewId'))$('s_NewId').placeholder='Leave blank to keep '+savingsId;}
    else{
      // Create it dynamically if not in HTML
    }
    editing={type:'savings',id:savingsId};
    const btn=$('s_open');if(btn){setText('s_open','Update Account');btn.hidden=false;}
    const msg=$('s_msg');if(msg)msg.textContent='Editing '+savingsId+' — change fields then Update.';
    // Show cancel button
    const cBtn=$('s_cancel_edit');if(cBtn)cBtn.style.display='inline-flex';
    // Scroll to form
    const card=document.querySelector('#view-savings .card.add-only');
    if(card)card.scrollIntoView({behavior:'smooth',block:'start'});
  }catch(err){showToast('Error: '+err.message,'err');}
}

async function savingsOpen(){
  $('s_msg').textContent='Saving…';
  try{
    if(editing.type==='savings'){
      // EDIT MODE
      const newId=($('s_NewId')&&val('s_NewId').trim())||'';
      const fields={MemberID:val('s_MemberID'),MemberName:val('s_MemberName'),
        Branch:val('s_Branch'),Rate:val('s_Rate'),MinBalance:val('s_MinBalance'),
        Nominee:val('s_Nominee'),NewSavingsID:newId};
      if($('s_Remarks'))fields.Remarks=val('s_Remarks');
      const res=await api('reg_edit',{key:'savings',id:editing.id,fields});
      $('s_msg').textContent='Updated '+(res.id||editing.id);
      if(newId&&newId!==editing.id) showToast('Savings ID renamed to '+newId,'ok');
      clearEdit();setText('s_open','Open Account');
      const cBtn=$('s_cancel_edit');if(cBtn)cBtn.style.display='none';
      const cidWrap=$('s_NewIdWrap');if(cidWrap)cidWrap.style.display='none';
      loadSavingsList();return;
    }
    // ADD MODE
    const{savingsId}=await api('savings_open',{account:{MemberID:val('s_MemberID'),MemberName:val('s_MemberName'),
      Branch:val('s_Branch'),Rate:Number(val('s_Rate'))/100,MinBalance:val('s_MinBalance'),
      OpenDate:val('s_OpenDate'),Nominee:val('s_Nominee')}});
    $('s_msg').textContent='Opened '+savingsId;loadSavingsList();
  }catch(err){$('s_msg').textContent='';alert(err.message);}
}
async function savingsTxn(){
  $('st_msg').textContent='Saving…';
  try{const{txnNo,balance}=await api('savings_txn',{txn:{SavingsID:val('st_SavingsID'),Type:val('st_Type'),
    Amount:val('st_Amount'),Date:val('st_Date'),Note:val('st_Note')}});
    $('st_msg').textContent=txnNo+' · balance '+rupee(balance);$('st_Amount').value='';
    if(val('pb_SavingsID')===val('st_SavingsID'))loadPassbook();
  }catch(err){$('st_msg').textContent='';alert(err.message);}
}
async function closeSavingsAccount(savingsId){
  const sid=esc(savingsId);
  openModal('Close Savings Account',
    `<div style="padding:8px 0">
      <p style="font-size:14px;color:#374151;margin:0 0 8px">Close account <b>${sid}</b>?</p>
      <p style="font-size:12px;color:#6b7280;background:#fef3c7;padding:8px 12px;border-radius:6px;margin:0 0 16px">
        Remaining balance will be auto-withdrawn and posted to Society Bank.
      </p>
      <div style="display:flex;gap:8px;justify-content:flex-end">
        <button class="ghost" onclick="closeModal()">Cancel</button>
        <button class="primary" style="background:#dc2626" onclick="confirmCloseSavings('${sid}')">Close Account</button>
      </div></div>`
  );
}
async function confirmCloseSavings(savingsId){
  closeModal();
  try{
    const res=await api('savings_close',{savingsId});
    showToast('Account '+savingsId+' closed. Balance returned: '+rupee(res.balanceReturned),'ok');
    loadList('savings_list','s_list');
  }catch(err){showToast('Error: '+err.message,'err');}
}
async function loadPassbook(){
  const id=val('pb_SavingsID').trim();if(!id)return;
  try{const{passbook}=await api('savings_passbook',{savingsId:id});
    $('pb_summary').innerHTML=summaryHtml([['Member',esc(passbook.account.Member)],['Savings ID',esc(passbook.account.SavingsID||'')],['Balance',rupee(passbook.account.Balance)],['Min Balance',rupee(passbook.account.MinBalance)]]);
    const from=val('pb_from'),to=val('pb_to');
    let rows=passbook.rows;
    if(from)rows=rows.filter(r=>r.Date>=from);if(to)rows=rows.filter(r=>r.Date<=to);
    $('pb_rows').innerHTML=tableFrom(rows);
    // Enrich account with branch from session if not returned
    const acct=Object.assign({Branch:session?.branch||''},passbook.account);
    $('pb_rows').dataset.passbook=JSON.stringify({account:acct,rows});
  }catch(err){alert(err.message);}
}
function printPassbook(){
  const raw=$('pb_rows').dataset.passbook;if(!raw){alert('Load a passbook first.');return;}
  const{account,rows}=JSON.parse(raw);
  // Format DOB nicely
  const fmtDob=d=>{if(!d)return'—';try{const dt=new Date(d);const M=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];return`${String(dt.getDate()).padStart(2,'0')}-${M[dt.getMonth()]}-${dt.getFullYear()}`;}catch(e){return d;}};
  const hd=
    `<div class="pb-header">`+
    `<img src="${LOGO_URL}" style="width:60px;height:60px;object-fit:contain;display:block;margin:0 auto 6px" onerror=\"this.style.display=\'none\'\"/>`+
    `<h2 style="margin:0;font-size:20px;letter-spacing:-.5px">${esc(BANK)}</h2>`+
    `<h3 style="margin:4px 0 0;font-weight:400;font-size:13px;color:#444">Savings Passbook</h3>`+
    `</div>`+
    `<table class="pb-meta">`+
    `<tr><td class="lbl">Savings ID</td><td class="val">${esc(account.SavingsID||'—')}</td>`+
    `    <td class="lbl">Member ID</td><td class="val">${esc(account.MemberID||'—')}</td></tr>`+
    `<tr><td class="lbl">Member Name</td><td class="val" colspan="3">${esc(account.Member||'—')}</td></tr>`+
    `<tr><td class="lbl">Date of Birth</td><td class="val">${fmtDob(account.DOB)}</td>`+
    `    <td class="lbl">Branch</td><td class="val">${esc(account.Branch||session?.branch||'—')}</td></tr>`+
    `<tr><td class="lbl">Address</td><td class="val" colspan="3">${esc(account.Address||'—')}</td></tr>`+
    `<tr><td class="lbl">Phone</td><td class="val">${esc(account.Phone||'—')}</td>`+
    `    <td class="lbl">Min Balance</td><td class="val">${rupee(account.MinBalance)}</td></tr>`+
    `<tr><td class="lbl">Current Balance</td><td class="val" colspan="3" style="font-weight:700;font-size:13px">${rupee(account.Balance)}</td></tr>`+
    `</table>`;
  let t='<table class="pb-txn"><tr><th>Txn No</th><th>Date</th><th>Type</th><th>Amount (₹)</th><th>Balance (₹)</th><th>Note</th></tr>';
  rows.forEach(r=>t+=`<tr><td>${esc(r.TxnNo)}</td><td>${esc(r.Date)}</td><td>${esc(r.Type)}</td><td style="text-align:right">${rupee(r.Amount)}</td><td style="text-align:right">${rupee(r.Balance)}</td><td>${esc(r.Note||'')}</td></tr>`);
  t+='</table>';
  const pbCss=
    `@page{size:A4;margin:1.2cm}`+
    `body{font-size:10px;font-family:Arial,sans-serif;color:#000;`+
    `border:3px double #222;padding:16px;margin:0;min-height:calc(100vh - 2.4cm)}`+
    `.pb-header{text-align:center;border-bottom:2px solid #333;padding-bottom:10px;margin-bottom:12px}`+
    `table.pb-meta{width:100%;border-collapse:collapse;margin-bottom:14px}`+
    `table.pb-meta td{padding:5px 8px;border:1px solid #ccc;font-size:10px;vertical-align:top}`+
    `table.pb-meta td.lbl{background:#f5f5f5;font-weight:700;color:#333;width:100px}`+
    `table.pb-meta td.val{min-width:120px}`+
    `table.pb-txn{width:100%;border-collapse:collapse}`+
    `table.pb-txn th{background:#e8eef8;color:#1a3a8f;font-size:9px;text-transform:uppercase;`+
    `font-weight:700;padding:5px 6px;border:1px solid #bbb;text-align:left}`+
    `table.pb-txn td{padding:4px 6px;border:1px solid #ddd;font-size:9.5px}`+
    `table.pb-txn tr:nth-child(even) td{background:#fafbff}`;
  printDoc(hd+t,pbCss,'');
}

/* ── TRANSFERS ───────────────────────────────────────────────── */
async function doTransfer(){
  $('tf_msg').textContent='Transferring…';
  try{const{txnNo,fromBalance,toBalance}=await api('transfer',{fromId:val('tf_From'),toId:val('tf_To'),amount:val('tf_Amount'),date:val('tf_Date'),note:val('tf_Note')});
    $('tf_msg').textContent=`${txnNo} · from ${rupee(fromBalance)} · to ${rupee(toBalance)}`;$('tf_Amount').value='';
  }catch(err){$('tf_msg').textContent='';alert(err.message);}
}



/* ══════════════════════════════════════════════════
   SHARE CAPITAL MODULE
   ════════════════════════════════════════════════ */
let lastShareReceipt = null;

// Refresh handler
async function refreshSharesView() {
  await Promise.all([loadShareSummary(), loadSharesList()]);
}

async function loadShareSummary() {
  const el = $('sh_summary_list');
  if (!el) return;
  el.innerHTML = '<p class="msg">Loading…</p>';
  try {
    const { rows, total, setupRequired } = await api('share_summary');
    if (setupRequired) { showShareSetup(); return; }
    if (!rows || !rows.length) { el.innerHTML = '<p class="msg">No share capital recorded yet.</p>'; return; }
    el.innerHTML = dashTable(rows) +
      `<div style="text-align:right;font-weight:700;font-size:14px;padding:10px 6px;border-top:2px solid var(--border)">
        Total Share Capital: ${rupee(total)}</div>`;
  } catch(err) {
    el.innerHTML = `<p class="err">${err.message}</p>`;
    if (err.message.includes('share_txns')) showShareSetup();
  }
}

// Store raw share txn data for edit
let shareRows = [];
async function loadSharesList() {
  const el = $('sh_list');
  if (!el) return;
  el.innerHTML = '<p class="msg">Loading…</p>';
  try {
    const { rows, setupRequired, rawRows } = await api('shares_list');
    if (setupRequired) { el.innerHTML = ''; return; }
    if (!rows || !rows.length) { el.innerHTML = '<p class="msg">No transactions yet.</p>'; return; }
    // Store raw for editing
    shareRows = rawRows || [];
    const canEdit = ['Admin','CEO'].includes(session?.role||'');
    let h = '<table><thead><tr>' +
      ['Txn No','Date','Member ID','Member Name','Shares','Per Share (₹)','Total (₹)','Note']
        .map(c=>`<th>${c}</th>`).join('') +
      (canEdit ? '<th></th>' : '') +
      '</tr></thead><tbody>';
    rows.forEach((r,i) => {
      h += '<tr>' +
        `<td>${esc(r['Txn No'])}</td>` +
        `<td>${esc(r['Date'])}</td>` +
        `<td>${esc(r['Member ID'])}</td>` +
        `<td>${esc(r['Member Name'])}</td>` +
        `<td style="text-align:right">${esc(String(r['Shares']))}</td>` +
        `<td class="num">${rupee(r['Per Share'])}</td>` +
        `<td class="num">${rupee(r['Total'])}</td>` +
        `<td>${esc(r['Note']||'')}</td>`;
      if (canEdit) {
        h += `<td style="white-space:nowrap">` +
          `<button class="ghost" onclick="editShareTxn('${esc(r['Txn No'])}')">Edit</button> ` +
          `<button class="ghost" style="color:#dc2626" onclick="deleteShareTxn('${esc(r['Txn No'])}','${esc(r['Member Name'])}')">Delete</button>` +
          `</td>`;
      }
      h += '</tr>';
    });
    el.innerHTML = h + '</tbody></table>';
  } catch(err) {
    el.innerHTML = `<p class="err">${err.message}</p>`;
  }
}

function showShareSetup() {
  const msg = $('sh_setup_msg');
  if (msg) msg.hidden = false;
}

// Auto-calculate total when shares or amount changes
function toggleShareCapital(v){
  const wrap=$('m_ShareCapitalCollectedWrap');
  if(!wrap)return;
  wrap.style.display=v==='Yes'?'':'none';
  if(v!=='Yes'&&$('m_ShareCapitalCollected'))$('m_ShareCapitalCollected').value='0';
}
function recalcShareTotal() {
  const s = Number(val('sh_Shares') || 0);
  const p = Number(val('sh_AmtPerShare') || 0);
  if ($('sh_Total')) $('sh_Total').value = s > 0 && p > 0 ? rupee(s * p).replace('\u20b9\u00a0','') : '';
}

// Auto-fill member name when member ID is entered
document.addEventListener('change', async e => {
  if (e.target.id === 'sh_MemberID' && val('sh_MemberID').trim()) {
    try {
      const { member } = await api('member_get', { memberId: val('sh_MemberID').trim() });
      setV('sh_MemberName', member.FullName);
    } catch(err) { setV('sh_MemberName', ''); showToast('Member not found','err'); }
  }
  if (e.target.id === 'sh_Shares' || e.target.id === 'sh_AmtPerShare') recalcShareTotal();
});
document.addEventListener('input', e => {
  if (e.target.id === 'sh_Shares' || e.target.id === 'sh_AmtPerShare') recalcShareTotal();
});

// ── SHARE EDIT ──────────────────────────────────────────────────────────────
let editingShareTxno = null;

function editShareTxn(txnNo) {
  const raw = shareRows.find(r => r.txn_no === txnNo);
  if (!raw) { alert('Transaction data not found. Refresh and try again.'); return; }
  editingShareTxno = txnNo;
  // Fill form fields
  setV('sh_MemberID',    raw.member_id);
  setV('sh_MemberName',  raw.member_name);
  setV('sh_Shares',      raw.shares);
  setV('sh_AmtPerShare', raw.amount_per_share);
  setV('sh_Date',        raw.date);
  setV('sh_Note',        raw.note || '');
  recalcShareTotal();
  // Update UI to "edit mode"
  const btn = $('sh_add');
  if (btn) { btn.textContent = 'Update Shares'; }
  $('sh_msg').textContent = 'Editing ' + txnNo + ' — change fields and click Update Shares.';
  if ($('sh_cancel_edit')) $('sh_cancel_edit').style.display = 'inline-flex';
  // Scroll to form
  const card = document.querySelector('#view-shares .card.add-only');
  if (card) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function cancelShareEdit() {
  editingShareTxno = null;
  ['sh_MemberID','sh_MemberName','sh_Shares','sh_AmtPerShare','sh_Total','sh_Date','sh_Note']
    .forEach(id => { if ($(id)) $(id).value = ''; });
  if ($('sh_Shares')) $('sh_Shares').value = '1';
  $('sh_msg').textContent = '';
  const btn = $('sh_add'); if (btn) btn.textContent = 'Issue Shares';
  if ($('sh_cancel_edit')) $('sh_cancel_edit').style.display = 'none';
  if ($('sh_receipt')) $('sh_receipt').hidden = true;
}

async function deleteShareTxn(txnNo, memberName) {
  openModal('Delete Share Transaction',
    `<div style="padding:8px 0">` +
    `<p style="font-size:14px;color:#374151;margin:0 0 8px">Delete transaction <b>${esc(txnNo)}</b>?</p>` +
    `<p style="font-size:12px;color:#dc2626;background:#fef2f2;padding:8px 12px;border-radius:6px;margin:0 0 16px">` +
    `This will reverse the share capital for <b>${esc(memberName)}</b> and remove the Society Bank entry.</p>` +
    `<div style="display:flex;gap:8px;justify-content:flex-end">` +
    `<button class="ghost" onclick="closeModal()">Cancel</button>` +
    `<button class="primary" style="background:#dc2626" onclick="confirmDeleteShare('${esc(txnNo)}')">Yes, delete</button>` +
    `</div></div>`
  );
}

async function confirmDeleteShare(txnNo) {
  closeModal();
  try {
    const res = await api('share_delete', { txnNo });
    showToast('Transaction ' + txnNo + ' deleted. Share capital updated.', 'ok');
    await loadShareSummary();
    await loadSharesList();
  } catch(err) { showToast('Error: ' + err.message, 'err'); }
}

async function addShare() {
  const btn = $('sh_add');
  if (!val('sh_MemberID').trim()) { alert('Please enter a Member ID.'); return; }
  if (!val('sh_Shares') || Number(val('sh_Shares')) < 1) { alert('Enter number of shares.'); return; }
  if (!val('sh_AmtPerShare') || Number(val('sh_AmtPerShare')) <= 0) { alert('Enter amount per share.'); return; }
  if (btn) { btn.disabled = true; btn.textContent = 'Saving…'; }
  $('sh_msg').textContent = 'Saving…';
  try {
    let res;
    if (editingShareTxno) {
      // EDIT MODE
      res = await api('share_edit', {
        txnNo:          editingShareTxno,
        shares:         Number(val('sh_Shares')),
        amountPerShare: Number(val('sh_AmtPerShare')),
        date:           val('sh_Date') || new Date().toISOString().split('T')[0],
        note:           val('sh_Note')
      });
      editingShareTxno = null;
      if ($('sh_cancel_edit')) $('sh_cancel_edit').style.display = 'none';
      $('sh_msg').textContent = '';
      showToast('Transaction updated. All values recalculated.', 'ok');
      if ($('sh_receipt')) $('sh_receipt').hidden = true;
      // Clear and reload
      ['sh_MemberID','sh_MemberName','sh_Shares','sh_AmtPerShare','sh_Total','sh_Date','sh_Note']
        .forEach(id => { if ($(id)) $(id).value = ''; });
      if ($('sh_Shares')) $('sh_Shares').value = '1';
      const btn2=$('sh_add');if(btn2)btn2.textContent='Issue Shares';
      await loadShareSummary(); await loadSharesList(); return;
    } else {
      // ADD MODE
      res = await api('share_add', {
        memberId:       val('sh_MemberID').trim(),
        shares:         Number(val('sh_Shares')),
        amountPerShare: Number(val('sh_AmtPerShare')),
        date:           val('sh_Date') || new Date().toISOString().split('T')[0],
        note:           val('sh_Note')
      });
    }
    lastShareReceipt = res;
    $('sh_msg').textContent = '';
    showToast('Shares issued — Txn ' + res.txnNo, 'ok');
    // Show receipt
    const rv = $('sh_receiptView');
    if (rv) rv.innerHTML = summaryHtml([
      ['Txn No',        esc(res.txnNo)],
      ['Member ID',     esc(res.memberId)],
      ['Member Name',   esc(res.memberName)],
      ['Date',          esc(res.date)],
      ['Shares Issued', String(res.shares)],
      ['Amount per Share', rupee(res.amountPerShare)],
      ['Total Amount',  rupee(res.totalAmount)],
      ['New Share Capital', rupee(res.newShareCapital)]
    ]);
    if ($('sh_receipt')) $('sh_receipt').hidden = false;
    // Clear form
    ['sh_MemberID','sh_MemberName','sh_Shares','sh_AmtPerShare','sh_Total','sh_Note'].forEach(id=>{if($(id))$(id).value='';});
    if ($('sh_Shares')) $('sh_Shares').value = '1';
    // Refresh lists
    await loadShareSummary();
    await loadSharesList();
  } catch(err) {
    $('sh_msg').textContent = '';
    alert('Error: ' + err.message);
    if (err.message.includes('share_txns')) showShareSetup();
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Issue Shares'; }
  }
}

function printShareReceipt() {
  const r = lastShareReceipt;
  if (!r) { alert('No receipt to print.'); return; }
  const body =
    `<div class="sh-hd"><img src="${LOGO_URL}" class="sh-logo" onerror=\"this.style.display=\'none\'\"/>` +
    `<div><div class="sh-bname">${esc(BANK)}</div><div class="sh-title">Share Capital Receipt</div></div></div>` +
    `<table class="sh-tbl">` +
    `<tr><td class="k">Receipt No</td><td class="v">${esc(r.txnNo)}</td><td class="k">Date</td><td class="v">${esc(r.date)}</td></tr>` +
    `<tr><td class="k">Member ID</td><td class="v">${esc(r.memberId)}</td><td class="k">Member Name</td><td class="v"><b>${esc(r.memberName)}</b></td></tr>` +
    `<tr><td class="k">Shares Issued</td><td class="v">${r.shares}</td><td class="k">Amount per Share</td><td class="v">${rupee(r.amountPerShare)}</td></tr>` +
    `<tr><td class="k" colspan="2">Total Amount Paid</td><td class="v" colspan="2" style="font-size:16px;font-weight:700">${rupee(r.totalAmount)}</td></tr>` +
    `<tr><td class="k" colspan="2">Cumulative Share Capital</td><td class="v" colspan="2">${rupee(r.newShareCapital)}</td></tr>` +
    `</table>` +
    `<div class="sh-sign">` +
    `<div><div class="sh-line"></div>Member Signature</div>` +
    `<div><div class="sh-line"></div>Authorised Signatory</div>` +
    `</div>` +
    `<div class="sh-foot">This is an official share capital receipt issued by ${esc(BANK)}</div>`;
  const css =
    `@page{size:A5 landscape;margin:1cm}` +
    `body{font-family:Arial,sans-serif;font-size:11px;border:3px double #111;padding:16px;margin:0}` +
    `.sh-hd{display:flex;align-items:center;gap:14px;border-bottom:2px solid #111;padding-bottom:10px;margin-bottom:12px}` +
    `.sh-logo{width:52px;height:52px;object-fit:contain}` +
    `.sh-bname{font-size:18px;font-weight:700}.sh-title{font-size:12px;color:#555;margin-top:2px}` +
    `.sh-tbl{width:100%;border-collapse:collapse;margin-bottom:18px}` +
    `.sh-tbl td{padding:7px 10px;border:1px solid #ccc;font-size:11px}` +
    `.sh-tbl td.k{background:#f0f0f0;font-weight:700;width:22%;font-size:10px;text-transform:uppercase}` +
    `.sh-sign{display:flex;justify-content:space-around;margin-top:40px;text-align:center;font-size:11px}` +
    `.sh-line{border-top:1px solid #333;width:160px;margin:0 auto 4px}` +
    `.sh-foot{margin-top:16px;border-top:1px solid #aaa;padding-top:5px;font-size:9px;color:#777;text-align:center}`;
  printDoc(body, css, '');
}



/* ══════════════════════════════════════════════════
   ACTIVITY LOG MODULE (Admin only)
   ════════════════════════════════════════════════ */
async function testActivityLog(){
  const el=$('act_list');if(!el)return;
  el.innerHTML='<p class="msg">Testing audit_log table…</p>';
  try{
    const res=await api('activity_test');
    if(res.canWrite){
      el.innerHTML=`<p style="color:#16a34a;padding:12px;background:#f0fdf4;border-radius:8px;font-size:13px">audit_log has ${res.rowCount||0} row(s). Loading activity log…</p>`;
      setTimeout(loadActivityLog,800);
    } else {
      el.innerHTML=`<div style="padding:14px;background:#fef2f2;border-radius:8px"><p style="color:#dc2626;font-weight:600;margin:0 0 8px">Error: ${esc(res.error||'Unknown')}</p>`+
        `<p style="font-size:12px;color:#374151;margin:0 0 8px">Run this SQL in your Supabase SQL Editor:</p>`+
        `<pre style="font-size:11px;background:#1f2937;color:#f9fafb;padding:10px;border-radius:6px;overflow:auto;margin:0">GRANT ALL ON public.audit_log TO service_role;\nCREATE POLICY IF NOT EXISTS "service_role_all" ON public.audit_log FOR ALL TO service_role USING (true) WITH CHECK (true);</pre></div>`;
    }
  }catch(err){el.innerHTML=`<p class="err">${esc(err.message)}</p>`;}
}
let _actAllRows=[];
async function loadActivityLog(forceRefresh) {
  const el = $('act_list'); if (!el) return;
  el.innerHTML = '<p class="msg">Loading…</p>';
  const filterUserId = val('act_user_filter') || '';
  const fromDate     = val('act_from') || '';
  const toDate       = val('act_to')   || '';
  try {
    // Use cached rows for client-side filter; fetch fresh on first load or explicit refresh
    let _aRes;
    if (_actAllRows.length > 0 && !forceRefresh) {
      let filtered = _actAllRows;
      if (filterUserId) filtered = filtered.filter(r=>(r['User']||'')=== filterUserId);
      if (fromDate) filtered = filtered.filter(r=>(r['_ts']||'')>=fromDate);
      if (toDate)   filtered = filtered.filter(r=>(r['_ts']||'')<=toDate+'T23:59:59Z');
      _aRes = { rows: filtered, users:[...new Set(_actAllRows.map(r=>r['User']||'').filter(Boolean))].sort(), setupRequired:false };
    } else {
      _aRes = await api('activity_log', { userName:'', fromDate:'', toDate:'', limit:500 });
      if (_aRes.rows && !_aRes.setupRequired) {
        _actAllRows = _aRes.rows;
        let filtered = _actAllRows;
        if (filterUserId) filtered = filtered.filter(r=>(r['User']||'')=== filterUserId);
        if (fromDate) filtered = filtered.filter(r=>(r['_ts']||'')>=fromDate);
        if (toDate)   filtered = filtered.filter(r=>(r['_ts']||'')<=toDate+'T23:59:59Z');
        _aRes = {..._aRes, rows:filtered};
      }
    }
    const { rows, users, setupRequired } = _aRes;
    const _actErr = _aRes.errorMsg||'';
    if (setupRequired) {
      const msg = $('act_setup_msg'); if (msg) msg.hidden = false;
      el.innerHTML = `<p class="err">Activity log not available${_actErr?' — '+esc(_actErr):''}. Click Test to diagnose.</p>`;
      return;
    }
    // Populate user dropdown from backend-returned unique users
    const sel = $('act_user_filter');
    if (sel && users && users.length) {
      const cur = sel.value;
      sel.innerHTML = '<option value="">All users</option>' +
        users.map(u => `<option value="${esc(u)}" ${cur===u?'selected':''}>${esc(u)}</option>`).join('');
      if (cur) sel.value = cur;
    }
    if (!rows || !rows.length) {
      el.innerHTML = '<p class="msg">No activity recorded yet.</p>';
      return;
    }
    let h = '<table><thead><tr>' +
      ['Time','User','Action','Target','Detail',''].map(c=>`<th>${c}</th>`).join('') +
      '</tr></thead><tbody>';
    rows.forEach(r => {
      // Support both "Action" and "action" keys for safety
      const action = r.Action||r.action||'';
      const c = action.includes('Deleted')?'#dc2626':action.includes('Added')?'#16a34a':action.includes('Edited')?'#d97706':'#374151';
      const rId=r._id||'';const rSrc=r._source||'audit_log';const rTgt=r.Target||r.target||'';
      h += `<tr><td style="white-space:nowrap;font-size:11px">${fmtActivityTime(r.Time||r.time||'')}</td>` +
        `<td><b>${esc(r.User||r.user||'')}</b></td>` +
        `<td style="color:${c};font-weight:600">${esc(action)}</td>` +
        `<td>${esc(rTgt)}</td>` +
        `<td style="color:#6b7280;font-size:12px">${esc(r.Detail||r.detail||'')}</td>` +
        `<td><button class="ghost" style="font-size:10px;padding:1px 5px;color:#dc2626" onclick="deleteActivityEntry('${esc(rSrc)}','${esc(rId)}','${esc(rTgt)}','${esc(action)}')" title="Delete this entry">✕</button></td></tr>`;
    });
    el.innerHTML = h + `</tbody></table><div style="font-size:11px;color:#6b7280;padding:6px 4px">${rows.length} entries shown</div>`;
  } catch(err) {
    el.innerHTML = `<p class="err">${err.message}</p>`;
    if (err.message.includes('audit_log')) { const msg=$('act_setup_msg');if(msg)msg.hidden=false; }
  }
}


/* ── EXPENSES FILTER ────────────────────────────────────── */
async function deleteActivityEntry(source, id, target, action){
  if(!confirm('Delete this activity entry?\n\nAction: '+action+'\nTarget: '+target+'\n\nThis cannot be undone.')) return;
  try{
    await api('activity_delete_entry',{source, id, target, action});
    showToast('Entry deleted','ok');
    // Remove from cached rows and re-render
    _actAllRows = _actAllRows.filter(r=>(r._id&&r._id!==id)||(r.Target!==target||r.Action!==action));
    loadActivityLog();
  }catch(err){showToast('Error: '+err.message,'err');}
}

async function deleteActivityRange(){
  const from=val('act_del_from');
  const to=val('act_del_to');
  if(!from||!to){showToast('Please select both From and To dates','err');return;}
  if(from>to){showToast('From date must be before To date','err');return;}
  openModal('Confirm Delete Range',
    '<div style="padding:8px 0">'+
    '<div style="text-align:center;font-size:36px;margin-bottom:12px">⚠️</div>'+
    '<p style="font-size:14px;color:#374151;margin-bottom:8px;text-align:center">Delete <b>ALL data</b> from <b>'+esc(from)+'</b> to <b>'+esc(to)+'</b>?</p>'+
    '<p style="font-size:12px;color:#dc2626;text-align:center;margin-bottom:20px">This includes loans, repayments, members, expenses, savings transactions and activity logs created in this period. <b>Cannot be undone.</b></p>'+
    '<div style="display:flex;gap:10px;justify-content:flex-end">'+
    '<button class="ghost" onclick="closeModal()">Cancel</button>'+
    '<button class="primary" style="background:#dc2626" id="del_range_btn" data-from="'+esc(from)+'" data-to="'+esc(to)+'" onclick="confirmDeleteRange(this.dataset.from,this.dataset.to)">Yes, Delete Everything</button>'+
    '</div></div>'
  );
}
async function confirmDeleteRange(from, to){
  closeModal();
  try{
    const res=await api('activity_delete_range',{fromDate:from,toDate:to});
    _actAllRows=[];
    loadActivityLog(true);
    // Show restore option with batch ID
    const batchId=res.batchId||'';
    openModal('Range Deleted ✓',
      '<div style="text-align:center;padding:8px 0">'+
      '<div style="font-size:36px;margin-bottom:10px">🗑️</div>'+
      '<p style="font-size:13px;color:#374151;margin-bottom:14px">'+esc(res.message||'Deleted')+'</p>'+
      (batchId?
        '<div style="background:#fef3c7;border:1px solid #fcd34d;border-radius:8px;padding:12px;margin-bottom:14px">'+
        '<div style="font-size:11px;font-weight:700;color:#92400e;margin-bottom:4px">RESTORE KEY — Save this!</div>'+
        '<div style="font-size:13px;font-family:monospace;color:#0f172a;word-break:break-all" id="batch_id_display">'+esc(batchId)+'</div>'+
        '<button class="ghost" style="font-size:11px;margin-top:6px" onclick="copyBatchId(this)" data-bid="'+esc(batchId)+'">📋 Copy</button>'+
        '</div>'+
        '<button class="primary" style="background:#d97706;margin-right:8px" data-bid="'+esc(batchId)+'" onclick="restoreBatchFromBtn(this)">↩ Restore This Delete</button>':'')+
      '<button class="ghost" style="margin-top:10px" onclick="closeModal()">Close</button>'+
      '</div>'
    );
  }catch(err){showToast('Error: '+err.message,'err');}
}
function restoreBatchFromBtn(btn){restoreRange(btn.dataset.bid);}
async function restoreRange(batchId){
  if(!batchId){showToast('No batch ID','err');return;}
  if(!confirm('Restore all data from this batch? This will re-insert all deleted records.')) return;
  try{
    closeModal();
    const res=await api('activity_restore_range',{batchId});
    showToast('Restored '+res.restoredCount+' records','ok');
    _actAllRows=[];
    loadActivityLog(true);
  }catch(err){showToast('Error: '+err.message,'err');}
}

let expAllRows = [];
// Override renderListHtml for expenses to cache rows
const _origLoadList = loadList;
async function loadExpensesWithCache(){
  const r = await api('expenses_list');
  expAllRows = r.rows||[];
  renderExpensesTable(expAllRows);
}
let _expRows=[];  // cached for index-based edit/print access
function renderExpensesTable(rows){
  if(!rows.length){$('e_list').innerHTML='<p class="msg">No expenses.</p>';return;}
  _expRows=rows;
  let h='<table><thead><tr>'
    +'<th style="width:28px"><input type="checkbox" id="exp_chk_all" title="Select all" onchange="_expToggleAll(this.checked)"/></th>'
    +'<th>Expense ID</th><th>Date</th><th>Category</th><th>To / Payee</th>'
    +'<th>Description</th><th>Branch</th><th class="num">Amount (₹)</th><th>Remarks</th><th></th>'
    +'</tr></thead><tbody>';
  rows.forEach((r,i)=>{
    const id=esc(r['Expense ID']||r.expense_id||'');
    h+=`<tr>`
      +`<td><input type="checkbox" class="exp-chk" data-idx="${i}"/></td>`
      +`<td style="font-size:11px;font-family:monospace">${id}</td>`
      +`<td style="white-space:nowrap">${esc(r.Date||r.date||'')}</td>`
      +`<td>${esc(r.Category||r.category||'')}</td>`
      +`<td style="max-width:110px;overflow:hidden;text-overflow:ellipsis">${esc(r.To||r.to_party||'—')}</td>`
      +`<td style="max-width:140px;overflow:hidden;text-overflow:ellipsis">${esc(r.Description||r.description||'')}</td>`
      +`<td>${esc(r.Branch||r.branch||'')}</td>`
      +`<td class="num">${rupee(r.Amount||r.amount||0)}</td>`
      +`<td style="max-width:110px;overflow:hidden;text-overflow:ellipsis;color:var(--muted);font-size:12px">${esc(r.Remarks||r.remarks||'')}</td>`
      +`<td style="white-space:nowrap">`
        +`<button class="ghost" style="font-size:11px;padding:2px 7px;margin-right:3px" onclick="_expPrintOne(${i})">🖨</button>`
        +`<button class="ghost" style="font-size:11px;padding:2px 7px;margin-right:3px" onclick="openEditExpense(_expRows[${i}])">Edit</button>`
        +`<button class="ghost" style="font-size:11px;padding:2px 7px;color:var(--danger);border-color:#fca5a5" onclick="confirmDeleteExpense('${id}')">Delete</button>`
      +`</td>`
      +`</tr>`;
  });
  h+='</tbody></table>';
  $('e_list').innerHTML=h;
}
function _expToggleAll(v){document.querySelectorAll('.exp-chk').forEach(c=>c.checked=v);}
function _expPrintOne(i){const r=_expRows[i];if(!r)return;printVoucher(_expRowToVoucher(r));}
function _expRowToVoucher(r){
  return {expenseNo:r['Expense ID']||r.expense_id||'',
    date:r.Date||r.date||'',to:r.To||r.to_party||'',
    category:r.Category||r.category||'',
    description:r.Description||r.description||'',
    amount:r.Amount||r.amount||0,
    branch:r.Branch||r.branch||'',
    bankName:BANK, branchAddress:'', branchPhone:'', email:''};
}
function printSelectedVouchers(){
  const checked=[...document.querySelectorAll('.exp-chk:checked')];
  if(!checked.length){showToast('Select at least one expense first','warn');return;}
  const vouchers=checked.map(c=>_expRowToVoucher(_expRows[Number(c.dataset.idx)]));
  _printMultiVouchers(vouchers);
}
function _printMultiVouchers(vouchers){
  const css=`@page{size:A4;margin:1cm}body{font-family:Arial,sans-serif;font-size:11px;color:#000}.vh{text-align:center;border-bottom:2px solid #222;padding-bottom:10px;margin-bottom:12px}.vl{width:52px;height:52px;object-fit:contain;display:block;margin:0 auto 4px}.vbank{font-size:18px;font-weight:bold;letter-spacing:.5px}.vtitle{font-size:14px;font-weight:700;margin-top:4px;letter-spacing:2px;text-transform:uppercase;border:1px solid #444;display:inline-block;padding:2px 14px}table.vmeta{width:100%;border-collapse:collapse;margin:12px 0}table.vmeta td{padding:5px 8px;border:1px solid #ccc;font-size:11px}.vl-col{color:#555;width:80px;font-weight:600}.vc-col{font-weight:bold;width:180px}.vr-col{font-weight:bold;text-align:right;width:120px}table.vamt{width:100%;border-collapse:collapse;margin-top:8px}table.vamt th{background:#f0f0f0;border:1px solid #aaa;padding:5px 8px;font-size:11px;text-align:right}table.vamt th:first-child{text-align:left}table.vamt td{border:1px solid #ccc;padding:5px 8px;text-align:right}table.vamt td:first-child{text-align:left}.vtot td{border-top:2px solid #444;background:#f9f9f9}.vsign{display:flex;justify-content:space-between;margin-top:48px;font-size:11px;text-align:center}.vline{border-top:1px solid #333;width:160px;margin:0 auto 4px}.vfoot{margin-top:16px;border-top:1px solid #aaa;padding-top:6px;font-size:9px;color:#555;text-align:center}.page-break{page-break-after:always;border:3px double #222;padding:16px;margin-bottom:1cm}`;
  const body=vouchers.map((v,idx)=>`<div class="${idx<vouchers.length-1?'page-break':''}"`
    +` style="border:3px double #222;padding:16px${idx>0?';margin-top:1cm':''}">`
    +`<div class="vh"><img src="${LOGO_URL}" class="vl" onerror="this.style.display='none'"/>`
    +`<div class="vbank">${esc(BANK)}</div><div class="vtitle">EXPENSE VOUCHER</div></div>`
    +`<table class="vmeta"><tr><td class="vl-col">Voucher No.</td><td class="vc-col">${esc(v.expenseNo)}</td>`
    +`<td class="vl-col" style="text-align:right">Date</td><td class="vr-col">${esc(v.date)}</td></tr>`
    +`<tr><td class="vl-col">To</td><td class="vc-col">${esc(v.to)}</td>`
    +`<td class="vl-col" style="text-align:right">Category</td><td class="vr-col">${esc(v.category)}</td></tr></table>`
    +`<table class="vamt"><tr><th>Description</th><th>Amount (₹)</th></tr>`
    +`<tr><td>${esc(v.description||v.category)}</td><td>${rupee(v.amount)}</td></tr>`
    +`<tr class="vtot"><td><b>Total</b></td><td><b>${rupee(v.amount)}</b></td></tr></table>`
    +`<div class="vsign"><div><div class="vline"></div>Receiver Signature</div>`
    +`<div><div class="vline"></div>Branch Manager Signature</div></div>`
    +`<div class="vfoot">${esc(v.branch)} Branch</div></div>`
  ).join('');
  printDoc(body,css,'');
}
function filterExpenses(){
  const q    = (val('e_search')||'').toLowerCase();
  const from = val('e_from');
  const to   = val('e_to');
  let filtered = expAllRows;
  if(from) filtered = filtered.filter(r=>(r.Date||r.date||'')>=from);
  if(to)   filtered = filtered.filter(r=>(r.Date||r.date||'')<=to);
  if(q)    filtered = filtered.filter(r=>Object.values(r).some(v=>String(v||'').toLowerCase().includes(q)));
  const info=$('e_filter_info');
  if(info){
    const parts=[];
    if(q)parts.push(`"${q}"`);if(from)parts.push(`from ${from}`);if(to)parts.push(`to ${to}`);
    info.textContent=parts.length?`${filtered.length} of ${expAllRows.length} expenses (${parts.join(', ')})`:'';}
  renderExpensesTable(filtered);
}


/* ── SHARE SUMMARY FILTER ───────────────────────────────── */
let shareSummaryRows = [];
const _origLoadShareSummary = loadShareSummary;
async function loadShareSummary(){
  const el=$('sh_summary_list');if(!el)return;
  el.innerHTML='<p class="msg">Loading…</p>';
  try{
    const{rows,total,setupRequired}=await api('share_summary');
    if(setupRequired){showShareSetup();return;}
    shareSummaryRows=rows||[];
    renderShareSummary(shareSummaryRows,total);
  }catch(err){el.innerHTML=`<p class="err">${err.message}</p>`;if(err.message.includes('share_txns'))showShareSetup();}
}
function renderShareSummary(rows,total){
  const el=$('sh_summary_list');if(!el)return;
  if(!rows.length){el.innerHTML='<p class="msg">No share capital recorded yet.</p>';return;}
  el.innerHTML=dashTable(rows)+
    `<div style="text-align:right;font-weight:700;font-size:14px;padding:10px 6px;border-top:2px solid var(--border)">Total Share Capital: ${rupee(total||rows.reduce((a,r)=>a+Number(r['Share Capital Collected']||0),0))}</div>`;
}
function filterShareSummary(q){
  q=(q||'').toLowerCase();
  const filtered=q?shareSummaryRows.filter(r=>Object.values(r).some(v=>String(v||'').toLowerCase().includes(q))):shareSummaryRows;
  const total=filtered.reduce((a,r)=>a+Number(r['Share Capital Collected']||0),0);
  renderShareSummary(filtered,total);
}

/* ── KEYBOARD SHORTCUTS ─────────────────────────────────────── */
document.addEventListener('keydown',e=>{
  if(e.key==='Escape'&&editing.type){
    const section={loan:'loans',deposit:'deposits',expense:'expenses',member:'members'}[editing.type];
    if(section)cancelEdit(section);
    return;
  }
  if((e.ctrlKey||e.metaKey)&&e.key==='r'){
    const active=document.querySelector('.navbtn.active');
    if(active&&active.dataset.view){e.preventDefault();refresh(active.dataset.view,true);}
    return;
  }
});


/* ══ LOANS — active/closed filter ══════════════════════════════ */
let lastLedgerLoanId=null;
let lhAllLoans=[];
let lhCurrentLoan=null;
let editingReceipt=null;

async function loadLoansList(){
  const showClosed=($('l_show_closed')&&$('l_show_closed').checked)||false;
  const el=$('l_list');if(el)el.innerHTML='<p class="msg">Loading…</p>';
  try{
    const{rows}=await api('loans_list',{showClosed});
    allLoans=rows||[];
    if(!rows||!rows.length){if(el)el.innerHTML='<p class="msg">No loans.</p>';return;}
    const canMod=['Admin','CEO'].includes(session?.role||'');
    const canEdit=['Admin','CEO','BranchManager'].includes(session?.role||'');
    let h='<table style="table-layout:fixed;width:100%"><colgroup>'+
      '<col style="width:85px"><col style="width:90px"><col style="width:62px">'+
      '<col style="width:80px"><col style="width:78px"><col style="width:70px"><col style="width:64px"><col style="width:76px"></colgroup>'+
      '<thead><tr><th>Loan ID</th><th>Borrower</th><th>Method</th>'+
      '<th class="num">Repayable</th><th class="num">Paid</th>'+
      '<th class="num">Balance</th><th>Status</th><th style="width:70px">Actions</th></tr></thead><tbody>';
    rows.forEach(r=>{
      const closed=r.Status==='Closed';
      const badge=closed
        ?'<span style="background:#dcfce7;color:#16a34a;padding:1px 6px;border-radius:8px;font-size:10px;font-weight:700">CLOSED</span>'
        :'<span style="background:#dbeafe;color:#1d4ed8;padding:1px 6px;border-radius:8px;font-size:10px;font-weight:700">ACTIVE</span>';
      const id=esc(r['Loan ID']||'');
      h+=`<tr${closed?' style="color:#9ca3af"':''}>`+
        `<td style="white-space:nowrap;font-size:11px;font-weight:600"><a href="#" onclick="showLoanDetail('${id}');return false" style="color:var(--primary);text-decoration:underline;text-underline-offset:2px">${id}</a></td>`+
        `<td style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(r.Borrower||'')}</td>`+
        `<td style="font-size:11px">${esc(r.Method||'')}</td>`+
        `<td class="num">${rupee(r['Total Repayable'])}</td>`+
        `<td class="num">${rupee(r['Total Paid'])}</td>`+
        `<td class="num"${r.Balance>0?' style="color:#dc2626"':''}>${rupee(r.Balance)}</td>`+
        `<td>${badge}</td>`+
        `<td style="white-space:nowrap">`+
          `<div style="display:flex;flex-direction:column;gap:2px">`+
            `<button class="ghost" style="font-size:10px;padding:2px 6px" data-loan="${id}">Schedule</button>`+
            (!closed&&canEdit?`<button class="ghost" style="font-size:10px;padding:2px 6px" data-edit="loans:${id}">Edit</button>`:'')+
            (canMod?`<button class="ghost" style="font-size:10px;padding:2px 6px;color:#dc2626" onclick="deleteLoan('${id}')">Delete</button>`:'')+
          `</div>`+
        `</td></tr>`;
    });
    if(el)el.innerHTML=h+'</tbody></table>';
  }catch(err){if(el)el.innerHTML=`<p class="err">${err.message}</p>`;}
}

/* ══ LOAN HISTORY ════════════════════════════════════════════ */
async function loadLoanHistory(){
  const el=$('lh_list');if(!el)return;
  el.innerHTML='<p class="msg">Loading closed loans…</p>';
  try{
    const{loans}=await api('closed_loans');
    lhAllLoans=loans||[];
    renderLoanHistoryList(lhAllLoans);
  }catch(err){el.innerHTML=`<p class="err">${err.message}</p>`;}
}

function renderLoanHistoryList(loans){
  const el=$('lh_list');if(!el)return;
  if(!loans||!loans.length){el.innerHTML='<p class="msg">No closed loans yet.</p>';return;}
  let h='<table><thead><tr><th>Loan ID</th><th>Borrower</th><th>Branch</th><th class="num">Principal</th>'+
    '<th class="num">Repayable</th><th class="num">Total Paid</th><th>Closed On</th><th></th></tr></thead><tbody>';
  loans.forEach(item=>{
    const l=item.loan;
    h+=`<tr><td>${esc(l.loan_id)}</td><td>${esc(l.borrower)}</td><td>${esc(l.branch||'')}</td>`+
      `<td class="num">${rupee(l.amount)}</td><td class="num">${rupee(l.totalRepayable)}</td>`+
      `<td class="num">${rupee(l.totalPaid)}</td><td>${esc(l.closedOn||'—')}</td>`+
      `<td><button class="ghost" onclick="showClosedLoanDetail(${loans.indexOf(item)})">Details</button></td></tr>`;
  });
  el.innerHTML=h+'</tbody></table>';
}

function filterLoanHistory(q){
  q=(q||'').toLowerCase();
  const f=q?lhAllLoans.filter(item=>(item.loan.loan_id||'').toLowerCase().includes(q)||(item.loan.borrower||'').toLowerCase().includes(q)):lhAllLoans;
  renderLoanHistoryList(f);
}

function showClosedLoanDetail(idx){
  const item=lhAllLoans[idx];if(!item)return;
  lhCurrentLoan=item;
  const l=item.loan;
  const title=$('lh_detail_title');if(title)title.textContent=`${l.loan_id} — ${l.borrower}`;
  let h=summaryHtml([
    ['Loan ID',esc(l.loan_id)],['Borrower',esc(l.borrower)],['Branch',esc(l.branch||'')],
    ['Method',esc(l.method||'')],['Principal',rupee(l.amount)],
    ['Total Interest',rupee(l.totalInterest)],['Total Repayable',rupee(l.totalRepayable)],
    ['Total Paid',rupee(l.totalPaid)],['Disbursed On',esc(l.disbursement_date||'—')],
    ['Closed On',`<b style="color:#16a34a">${esc(l.closedOn||'—')}</b>`]
  ]);
  h+='<h3 style="margin:14px 0 6px;font-size:13px;font-weight:700">Repayment Receipts</h3>';
  h+='<div class="scrolly-list"><table><thead><tr><th>Receipt No</th><th>Date</th><th class="num">Amount</th>'+
    '<th class="num">Penalty</th><th class="num" style="position:sticky;top:0;background:#f3f4f6;box-shadow:0 1px 0 #e2e8f0">Total</th><th>Mode</th><th>Note</th></tr></thead><tbody>';
  item.receipts.forEach(r=>{
    h+=`<tr><td>${esc(r.receipt_no)}</td><td>${esc(r.date)}</td>`+
      `<td class="num">${rupee(r.amount)}</td><td class="num">${r.penalty>0?rupee(r.penalty):'—'}</td>`+
      `<td>${esc(r.mode||'')}</td><td>${esc(r.note||'')}</td></tr>`;
  });
  h+='</tbody></table></div>';
  const el=$('lh_detail_content');if(el)el.innerHTML=h;
  // Reactivate button for admins
  if(['Admin','CEO','BranchManager'].includes(session?.role||'')){
    const li=item.loan.loan_id;
    if(el)el.innerHTML+=`<div style="margin-top:16px"><button class="ghost" style="color:#d97706;border:1px solid #d97706" onclick="reactivateLoan('${esc(li)}')">Reactivate this loan</button></div>`;
  }
  const card=$('lh_detail_card');if(card){card.hidden=false;card.scrollIntoView({behavior:'smooth'});}
}

function printClosedLoan(){
  if(!lhCurrentLoan)return;
  const item=lhCurrentLoan;const l=item.loan;
  const now=new Date().toLocaleDateString('en-IN',{timeZone:'Asia/Kolkata',day:'2-digit',month:'short',year:'numeric'});
  let rows='';
  item.receipts.forEach((r,i)=>{
    rows+=`<tr><td>${i+1}</td><td>${esc(r.receipt_no)}</td><td>${esc(r.date)}</td>`+
      `<td style="text-align:right">${rupee(r.amount)}</td>`+
      `<td style="text-align:right">${r.penalty>0?rupee(r.penalty):'—'}</td>`+
      `<td>${esc(r.mode||'')}</td><td>${esc(r.note||'')}</td></tr>`;
  });
  const info=`<table style="width:100%;border-collapse:collapse;margin-bottom:14px;font-size:10px"><tbody>`+
    `<tr><td style="padding:3px 8px;color:#555;font-weight:600;text-transform:uppercase;font-size:9px;width:140px">Loan ID</td><td>${esc(l.loan_id)}</td><td style="padding:3px 8px;color:#555;font-weight:600;text-transform:uppercase;font-size:9px;width:140px">Borrower</td><td>${esc(l.borrower)}</td></tr>`+
    `<tr><td style="padding:3px 8px;color:#555;font-weight:600;text-transform:uppercase;font-size:9px">Principal</td><td>${rupee(l.amount)}</td><td style="padding:3px 8px;color:#555;font-weight:600;text-transform:uppercase;font-size:9px">Total Repayable</td><td>${rupee(l.totalRepayable)}</td></tr>`+
    `<tr><td style="padding:3px 8px;color:#555;font-weight:600;text-transform:uppercase;font-size:9px">Disbursed On</td><td>${esc(l.disbursement_date||'—')}</td><td style="padding:3px 8px;color:#555;font-weight:600;text-transform:uppercase;font-size:9px">Closed On</td><td style="color:#16a34a;font-weight:700">${esc(l.closedOn||'—')}</td></tr>`+
    `</tbody></table>`;
  const tbl=`<table style="width:100%;border-collapse:collapse"><thead><tr>`+
    ['#','Receipt No','Date','Amount (₹)','Penalty','Mode','Note'].map(c=>`<th style="background:#1a3a8f;color:#fff;padding:5px 7px;text-align:left;font-size:9px">${c}</th>`).join('')+
    `</tr></thead><tbody>${rows}</tbody></table>`;
  const body=
    `<div style="display:flex;align-items:center;gap:12px;border-bottom:3px double #111;padding-bottom:10px;margin-bottom:12px">`+
    `<img src="${LOGO_URL}" style="width:52px;height:52px;object-fit:contain" onerror=\"this.style.display=\'none\'\"/>`+
    `<div><div style="font-size:18px;font-weight:700">${esc(BANK)}</div>`+
    `<div style="font-size:13px;font-weight:600;margin-top:2px">Loan Closure Statement</div></div></div>`+
    info+tbl+
    `<div style="margin-top:40px;display:flex;justify-content:flex-end">`+
    `<div style="text-align:center"><div style="border-top:1px solid #333;width:180px;margin:0 auto 4px"></div>Authorised Signatory</div></div>`+
    `<div style="margin-top:12px;border-top:1px solid #aaa;padding-top:4px;font-size:9px;color:#888;text-align:center">Printed on ${now} · ${esc(BANK)}</div>`;
  printDoc(body,'@page{size:A4;margin:1.2cm}*{box-sizing:border-box}body{font-family:Arial,sans-serif;font-size:10px;margin:0}td,th{font-size:10px}','');
}

/* ══ REPAYMENT RECEIPT EDIT ══════════════════════════════════ */
function confirmDeleteReceipt(btn){
  const receiptNo=btn.dataset.rdel;
  const amount=Number(btn.dataset.ramt||0);
  const mode=btn.dataset.rmode||'';
  const date=btn.dataset.rdate||'';
  openModal('Delete Receipt — '+esc(receiptNo),
    '<div style="padding:4px 0">'+
    '<div style="text-align:center;font-size:40px;margin-bottom:10px">🗑️</div>'+
    '<p style="font-size:14px;color:#374151;text-align:center;margin-bottom:14px">Are you sure you want to delete this receipt?</p>'+
    '<div style="background:#fef2f2;border:1px solid #fecaca;border-radius:10px;padding:14px;margin-bottom:14px">'+
      '<table style="width:100%;border-collapse:collapse;font-size:12px">'+
        '<tr><td style="color:#6b7280;padding:4px 0;width:45%">Receipt No.</td><td style="font-weight:700">'+esc(receiptNo)+'</td></tr>'+
        '<tr><td style="color:#6b7280;padding:4px 0">Date</td><td>'+esc(date)+'</td></tr>'+
        '<tr><td style="color:#6b7280;padding:4px 0">Amount</td><td style="font-weight:700">'+rupee(amount)+'</td></tr>'+
        '<tr><td style="color:#6b7280;padding:4px 0">Mode</td><td>'+esc(mode)+'</td></tr>'+
      '</table>'+
    '</div>'+
    '<p style="font-size:11px;color:#dc2626;text-align:center;margin-bottom:16px"><b>Warning:</b> This will also remove the matching society transaction. If the loan was closed, it will be reopened. The next receipt sequence will automatically adjust.</p>'+
    '<div style="display:flex;gap:10px;justify-content:flex-end">'+
      '<button class="ghost" onclick="closeModal()">Cancel</button>'+
      '<button class="primary" style="background:#dc2626" data-rcno="'+esc(receiptNo)+'" onclick="doDeleteReceipt(this.dataset.rcno)">Yes, Delete Receipt</button>'+
    '</div></div>'
  );
}
async function doDeleteReceipt(receiptNo){
  closeModal();
  try{
    const res=await api('repayment_delete',{receiptNo});
    showToast('Receipt '+receiptNo+' deleted','ok');
    if(res.loanId) loadLedger(res.loanId);
    else loadLedger();
    loadRepaymentLoans(); // refresh loan list
  }catch(err){showToast('Error: '+err.message,'err');}
}
function openReceiptEdit(receiptNo,amount,date,mode,note,penalty,ref){
  editingReceipt=receiptNo;
  openModal('Edit Receipt '+receiptNo,
    `<div style="padding:4px 0"><div class="grid" style="gap:10px">`+
    `<label>EMI Amount (₹)<input id="re_amount" type="number" value="${esc(String(amount||''))}" /></label>`+
    `<label>Date<input id="re_date" type="date" value="${esc(String(date||''))}" /></label>`+
    `<label>Mode<select id="re_mode" onchange="toggleEditUTR(this.value)">`+
    ['Cash','UPI','NEFT','RTGS','Cheque','DD'].map(m=>`<option${m===mode?' selected':''}>${m}</option>`).join('')+
    `</select></label>`+
    `<label id="re_ref_wrap" style="${['UPI','NEFT','RTGS'].includes(mode)?'':'display:none'}">UTR / Ref No<input id="re_ref" value="${esc(String(ref||''))}" placeholder="Transaction reference" /></label>`+
    `<label>Penalty (₹)<input id="re_penalty" type="number" value="${esc(String(penalty||0))}" /></label>`+
    `<label style="grid-column:1/-1">Note<input id="re_note" value="${esc(String(note||''))}" /></label>`+
    `</div><div style="display:flex;gap:8px;justify-content:flex-end;margin-top:14px">`+
    `<button class="ghost" onclick="closeModal()">Cancel</button>`+
    `<button class="primary" onclick="saveReceiptEdit()">Save</button>`+
    `</div></div>`
  );
}
function toggleEditUTR(mode){const w=document.getElementById('re_ref_wrap');if(w)w.style.display=['UPI','NEFT','RTGS'].includes(mode)?'':'none';}
async function saveReceiptEdit(){
  if(!editingReceipt)return;
  // Read values BEFORE closing modal (closeModal removes the DOM elements)
  const _amount=Number($('re_amount')?.value||0);
  const _date=$('re_date')?.value||'';
  const _mode=$('re_mode')?.value||'Cash';
  const _note=$('re_note')?.value||'';
  const _penalty=Number($('re_penalty')?.value||0);
  closeModal();
  try{
    const _ref=document.getElementById('re_ref')?.value||'';
    const res=await api('repayment_edit',{
      receiptNo:editingReceipt,
      amount:_amount,date:_date,mode:_mode,note:_note,penalty:_penalty,ref:_ref
    });
    showToast('Receipt updated','ok');
    editingReceipt=null;
    if(lastLedgerLoanId) loadLedger(lastLedgerLoanId);
  }catch(err){showToast('Error: '+err.message,'err');}
}


/* ── LOAN STATUS CONTROL ────────────────────────────────────── */
async function closeLoanManual(loanId){
  if(!confirm('Mark loan '+loanId+' as Closed? Make sure all payments are recorded.')) return;
  try{
    await api('loan_set_status',{loanId,status:'Closed'});
    showToast('Loan '+loanId+' marked as Closed','ok');
    loadLoansList();
  }catch(err){showToast('Error: '+err.message,'err');}
}
/* ── LOAN RESTRUCTURE ───────────────────────────────────────── */




















/* ── LOAN RESTRUCTURE ─────────────────────────────────────────────────────────
   Opens a NEW loan for the outstanding amount and closes the old loan as "restructured".
   Flow: open card → Preview (full new schedule) → Confirm (only reachable from the preview). */
let _rsState=null,_rsFrozen=null;
const _rsEl=id=>document.getElementById(id);
const _rsM=n=>rupee(Math.round(Number(n||0)*100)/100);
function _rsD(s){
  const m=String(s||'').match(/^(\d{4})-(\d{2})-(\d{2})$/); if(!m)return esc(s||'');
  return m[3]+' '+['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][Number(m[2])-1]+' '+m[1];
}
function _rsCancel(){const c=_rsEl('r_restructCard');if(c)c.hidden=true;}
function _rsCloseOverlay(){const o=_rsEl('rs_overlay');if(o)o.style.display='none';}
function _rsOverlay(html){
  let o=_rsEl('rs_overlay');
  if(!o){
    o=document.createElement('div');o.id='rs_overlay';
    o.style.cssText='position:fixed;top:0;left:0;right:0;bottom:0;background:rgba(15,23,42,.6);z-index:10000;display:none;align-items:center;justify-content:center;padding:12px';
    document.body.appendChild(o);
  }
  o.innerHTML=html;o.style.display='flex';
}
function _rsCard(){
  let c=_rsEl('r_restructCard');
  if(!c){
    c=document.createElement('div');c.id='r_restructCard';c.className='card add-only';c.hidden=true;
    const anchor=_rsEl('r_prepCard')||_rsEl('r_addCard');
    if(anchor&&anchor.parentNode)anchor.parentNode.insertBefore(c,anchor);else document.body.appendChild(c);
  }
  return c;
}
function _rsCardHtml(st,today){
  const cur=st.current||{};
  const opt=f=>'<option value="'+f+'"'+(cur.frequency===f?' selected':'')+'>'+f+'</option>';
  return ''+
  '<h2>🔄 Restructure loan '+esc(st.loanId)+'</h2>'+
  '<div style="background:#eff6ff;border:1px solid #bfdbfe;border-radius:8px;padding:10px 14px;margin-bottom:10px;font-size:13px;line-height:1.7">'+
    '<b>Current terms:</b> '+esc(st.borrower||'')+' · '+esc(cur.method||'')+' rate '+cur.ratePct+'% · '+esc(cur.frequency)+' · '+cur.tenureMonths+' months · EMI '+_rsM(cur.emi)+'<br>'+
    '<b>Paid so far:</b> '+_rsM(cur.totalPaid)+' &nbsp;|&nbsp; <b>Principal still outstanding:</b> <span style="color:#1d4ed8;font-weight:700">'+_rsM(st.outstandingPrincipal)+'</span> &nbsp;|&nbsp; <b>Months left:</b> about '+st.suggestedTenure+
    '<div id="rs_arrear_line"></div>'+
  '</div>'+
  '<div class="grid">'+
    '<label>New tenure (months, counted from the restructure date)<input id="rs_tenure" type="number" min="1" max="360" value="'+st.suggestedTenure+'" /></label>'+
    '<label>New EMI frequency<select id="rs_freq">'+opt('Monthly')+opt('Daily')+'</select></label>'+
    '<label>Interest rate (% p.a.)<input id="rs_rate" type="number" step="0.01" min="0" max="100" value="'+cur.ratePct+'" /></label>'+
    '<label>Restructure date<input id="rs_date" type="date" value="'+today+'" onchange="_rsRefreshState()" /></label>'+
    '<label>First EMI date <small style="font-weight:400;color:#6b7280">(optional — leave blank to use restructure date + 1 month)</small>'
      +'<input id="rs_first_emi" type="date" /></label>'+
  '</div>'+
  '<div id="rs_arrear_box" style="display:none;margin:10px 0;padding:10px 14px;border:1px solid #fcd34d;background:#fffbeb;border-radius:8px;font-size:13px"></div>'+
  '<div class="actions">'+
    '<button class="primary" style="background:#1d4ed8" onclick="previewRestructure()">👁 Preview new schedule</button>'+
    '<button type="button" class="ghost" onclick="_rsCancel()">Cancel</button>'+
    '<span id="rs_msg" class="msg"></span>'+
  '</div>'+
  '<p style="font-size:11px;color:#6b7280;margin-top:8px">Nothing is saved until you have reviewed the preview and pressed Confirm there. '+
  'Restructuring opens a <b>new loan ID</b> for the outstanding amount and closes this loan as “restructured”; all existing receipts stay on this loan.</p>';
}
function _rsArrearUi(){
  const st=_rsState||{},box=_rsEl('rs_arrear_box'),line=_rsEl('rs_arrear_line');
  if(!box)return;
  const tot=Number(st.arrearsTotal||0);
  if(line)line.innerHTML=tot>0
    ?'<br><b style="color:#dc2626">Arrears on '+_rsD(st.asOf)+':</b> '+_rsM(tot)+' (principal '+_rsM(st.unpaidPrincipalDue)+' + interest '+_rsM(st.unpaidInterestDue)+')'
    :'<br><span style="color:#16a34a">No arrears on '+_rsD(st.asOf)+'.</span>';
  if(tot<=0){box.style.display='none';box.innerHTML='';return;}
  const chk=document.querySelector('input[name="rs_arrear"]:checked');
  const sel=chk?chk.value:'A';
  const keepMode=(_rsEl('rs_mode')||{}).value||'Cash',keepRef=(_rsEl('rs_ref')||{}).value||'';
  box.style.display='';
  box.innerHTML=
    '<div style="font-weight:700;margin-bottom:6px">This loan has arrears of '+_rsM(tot)+'. How should they be handled?</div>'+
    '<label style="display:flex;gap:8px;align-items:flex-start;margin-bottom:6px;font-weight:400"><input type="radio" name="rs_arrear" value="A"'+(sel==='A'?' checked':'')+' onchange="_rsArrearUi()">'+
      '<span><b>Option A — Carry forward.</b> Only the unpaid interest ('+_rsM(st.unpaidInterestDue)+') is added to the new principal (the unpaid principal is already part of the outstanding amount). The member clears it through the new EMIs.</span></label>'+
    '<label style="display:flex;gap:8px;align-items:flex-start;font-weight:400"><input type="radio" name="rs_arrear" value="B"'+(sel==='B'?' checked':'')+' onchange="_rsArrearUi()">'+
      '<span><b>Option B — Member pays now.</b> The member pays '+_rsM(tot)+' today (a receipt is recorded on the old loan) and the new principal is reduced by the unpaid principal ('+_rsM(st.unpaidPrincipalDue)+').</span></label>'+
    (sel==='B'
      ?'<div class="grid" style="margin-top:8px"><label>Payment mode<select id="rs_mode">'+['Cash','UPI','NEFT','RTGS','Cheque'].map(m=>'<option'+(m===keepMode?' selected':'')+'>'+m+'</option>').join('')+'</select></label>'+
       '<label>UTR / reference (UPI, NEFT, RTGS)<input id="rs_ref" value="'+esc(keepRef)+'" /></label></div>'
      :'');
}
async function _rsRefreshState(){
  const d=(_rsEl('rs_date')||{}).value;if(!d||!lastLedgerLoanId)return;
  try{_rsState=await api('loan_restructure_preview',{loanId:lastLedgerLoanId,asOf:d,noSchedule:true});_rsArrearUi();}
  catch(err){showToast(err.message,'err');}
}
async function openRestructure(){
  if(!lastLedgerLoanId){showToast('Open a loan ledger first — search the loan and click Open','err');return;}
  try{
    const today=new Date().toISOString().split('T')[0];
    const st=await api('loan_restructure_preview',{loanId:lastLedgerLoanId,asOf:today,noSchedule:true});
    _rsState=st;_rsFrozen=null;
    const c=_rsCard();c.innerHTML=_rsCardHtml(st,today);c.hidden=false;
    _rsArrearUi();
    if(c.scrollIntoView)c.scrollIntoView({behavior:'smooth',block:'start'});
  }catch(err){showToast(err.message,'err');}
}
function _rsInputs(){
  const g=id=>_rsEl(id),chk=document.querySelector('input[name="rs_arrear"]:checked');
  const rateRaw=(g('rs_rate')||{}).value;
  const o={loanId:lastLedgerLoanId,newTenureMonths:Number((g('rs_tenure')||{}).value||0),newFrequency:(g('rs_freq')||{}).value||'Monthly',
    newRatePct:(rateRaw===undefined||rateRaw==='')?null:Number(rateRaw),
    asOf:(g('rs_date')||{}).value||new Date().toISOString().split('T')[0],
    firstEMIDate:((g('rs_first_emi')||{}).value||'').trim()||null,
    arrearOption:chk?chk.value:'A'};
  if(o.arrearOption==='B'){o.arrearMode=(g('rs_mode')||{}).value||'Cash';o.arrearRef=((g('rs_ref')||{}).value||'').trim();}
  return o;
}
async function previewRestructure(){
  const o=_rsInputs();
  if(!(o.newTenureMonths>=1)){showToast('Enter the new tenure in months','err');return;}
  if(o.newRatePct!==null&&(isNaN(o.newRatePct)||o.newRatePct<0||o.newRatePct>100)){showToast('Interest rate must be between 0 and 100','err');return;}
  if(o.arrearOption==='B'&&['UPI','NEFT','RTGS'].indexOf(o.arrearMode)>-1&&!o.arrearRef){showToast('Enter the UTR / reference for the arrears payment','err');return;}
  setText('rs_msg','Calculating…');
  try{
    const p=await api('loan_restructure_preview',o);
    setText('rs_msg','');
    _rsFrozen={req:o,res:p};
    _rsShowPreview(p,o);
  }catch(err){setText('rs_msg','');showToast(err.message,'err');}
}
function _rsShowPreview(p,o){
  const cmpHL=(label,a,b,diff)=>{
    const col=diff>0?'#15803d':diff<0?'#dc2626':'#374151';
    const sign=diff>0?'+':'';
    return '<tr><td style="padding:6px 10px;color:#475569">'+label+'</td>'
      +'<td style="padding:6px 10px;text-align:right">'+a+'</td>'
      +'<td style="padding:6px 10px;text-align:right;font-weight:700">'
      +b+'&nbsp;<span style="font-size:11px;color:'+col+'">'+sign+_rsM(diff)+'</span></td></tr>';
  };
  const cur=p.current||{},nx=p.next||{},old=p.old||{};
  const per=f=>f==='Daily'?'day':'month';
  const cmp=(label,a,b)=>'<tr><td style="padding:6px 10px;color:#475569">'+label+'</td><td style="padding:6px 10px;text-align:right">'+a+'</td><td style="padding:6px 10px;text-align:right;font-weight:700;color:#1d4ed8">'+b+'</td></tr>';
  let arr='';
  if(p.arrearsTotal>0){
    arr='<div style="margin:10px 0;padding:10px 14px;border:1px solid #fcd34d;background:#fffbeb;border-radius:8px;font-size:12.5px;line-height:1.6">'+
      '<b>Arrears on '+_rsD(p.asOf)+': '+_rsM(p.arrearsTotal)+'</b> (principal '+_rsM(p.unpaidPrincipalDue)+' + interest '+_rsM(p.unpaidInterestDue)+')<br>'+
      (p.arrearOption==='B'
        ?'<b>Option B:</b> the member pays '+_rsM(p.arrearsPayNow)+' now by '+esc(o.arrearMode||'Cash')+(o.arrearRef?' ('+esc(o.arrearRef)+')':'')+'. A receipt is recorded on '+esc(p.loanId)+' and the new principal is reduced by the unpaid principal ('+_rsM(p.unpaidPrincipalDue)+').'
        :'<b>Option A:</b> the unpaid interest of '+_rsM(p.unpaidInterestDue)+' is added to the new principal. Nothing is collected today.')+
      '</div>';
  }
  const th='padding:7px 10px;background:#f1f5f9;position:sticky;top:0;font-size:11px;color:#475569;white-space:nowrap;';
  const rows=(p.schedule||[]).map(r=>'<tr><td style="padding:4px 10px">'+r.period+'</td><td style="padding:4px 10px;white-space:nowrap">'+esc(r.date)+'</td>'+
    '<td style="padding:4px 10px;text-align:right">'+_rsM(r.emi)+'</td><td style="padding:4px 10px;text-align:right">'+_rsM(r.principal)+'</td>'+
    '<td style="padding:4px 10px;text-align:right">'+_rsM(r.interest)+'</td><td style="padding:4px 10px;text-align:right">'+_rsM(r.closing)+'</td></tr>').join('');
  _rsOverlay(
    '<div style="background:#fff;border-radius:14px;width:100%;max-width:980px;max-height:94vh;display:flex;flex-direction:column;box-shadow:0 20px 60px rgba(0,0,0,.35)">'+
      '<div style="padding:14px 18px;border-bottom:1px solid #e5e7eb;display:flex;justify-content:space-between;align-items:center">'+
        '<div><div style="font-size:16px;font-weight:800">Preview — restructure '+esc(p.loanId)+' · '+esc(p.borrower||'')+'</div>'+
        '<div style="font-size:11px;color:#b45309;font-weight:700;letter-spacing:.03em">PREVIEW ONLY — NOTHING HAS BEEN SAVED YET</div></div>'+
        '<button class="ghost" onclick="_rsCloseOverlay()">✕</button></div>'+
      '<div style="padding:14px 18px;overflow:auto;flex:1">'+
        '<div style="font-size:12.5px;color:#334155;margin-bottom:10px">On <b>Confirm</b>, a <b>new loan ID</b> is created for '+_rsM(p.newPrincipal)+' starting '+_rsD(p.asOf)+
      (p.firstEMIDate?', first EMI on <b>'+_rsD(p.firstEMIDate)+'</b>':'')+
      ', and <b>'+esc(p.loanId)+'</b> is closed as restructured (its receipts stay on it).</div>'+
        '<table style="width:100%;border-collapse:collapse;font-size:13px;border:1px solid #e5e7eb"><thead><tr style="background:#f1f5f9"><th style="padding:7px 10px;text-align:left"></th><th style="padding:7px 10px;text-align:right">Current loan (what is left)</th><th style="padding:7px 10px;text-align:right">After restructure</th></tr></thead><tbody>'+
          cmp('Principal',_rsM(p.outstandingPrincipal),_rsM(p.newPrincipal))+
          cmp('Interest rate (p.a.)',cur.ratePct+'%',nx.ratePct+'%')+
          cmp('EMI frequency',esc(cur.frequency),esc(nx.frequency))+
          cmp('Instalments',cur.installmentsRemaining+' left',nx.installments+' ('+nx.tenureMonths+' months)')+
          cmp('EMI per '+per(nx.frequency),_rsM(old.emi)+' / '+per(cur.frequency),_rsM(nx.emi)+' / '+per(nx.frequency))+
          cmp('Interest still to pay',_rsM(old.remainingInterest),_rsM(nx.totalInterest))+
          cmp('Total still to pay (schedule)',_rsM(old.remainingPayable),_rsM(nx.totalRepayable))+
          cmp('First / last instalment','—',esc(nx.firstDue)+' → '+esc(nx.lastDue))+
          cmpHL('Bank interest: gain / (loss)',_rsM(old.remainingInterest),_rsM(nx.totalInterest),nx.bankInterestGain)+
        '</tbody></table>'+
        arr+
        '<div style="font-weight:700;margin:14px 0 6px">New repayment schedule</div>'+
        '<table style="width:100%;border-collapse:collapse;font-size:12px"><thead><tr><th style="'+th+'text-align:left">#</th><th style="'+th+'text-align:left">Due date</th><th style="'+th+'text-align:right">EMI</th><th style="'+th+'text-align:right">Principal</th><th style="'+th+'text-align:right">Interest</th><th style="'+th+'text-align:right">Balance</th></tr></thead><tbody>'+rows+'</tbody></table>'+
      '</div>'+
      '<div style="padding:12px 18px;border-top:1px solid #e5e7eb;display:flex;gap:10px;justify-content:flex-end;align-items:center">'+
        '<span id="rs_ov_msg" style="margin-right:auto;font-size:12px;color:#dc2626"></span>'+
        '<button class="ghost" onclick="_rsCloseOverlay()">← Back to edit</button>'+
        '<button class="primary" id="rs_confirm_btn" style="background:#16a34a" onclick="doRestructure()">✓ Confirm restructure</button>'+
      '</div>'+
    '</div>');
}
async function doRestructure(){
  if(!_rsFrozen){showToast('Preview the new schedule first','err');return;}
  const req=_rsFrozen.req,p=_rsFrozen.res;
  const btn=_rsEl('rs_confirm_btn'),msg=_rsEl('rs_ov_msg');
  if(msg)msg.textContent='';
  if(btn){btn.disabled=true;btn.textContent='Saving…';}
  try{
    const r=await api('loan_restructure',Object.assign({},req,{expectNewPrincipal:p.newPrincipal,expectEMI:p.next.emi}));
    _rsCloseOverlay();_rsFrozen=null;_rsCancel();
    allLoans=[];try{loadRepaymentLoans();}catch(e){}
    showToast('Restructured '+r.oldLoanId+' → new loan '+r.newLoanId,'ok');
    openLedger(r.newLoanId);
    setTimeout(()=>printRestructureLetter(r),600);
  }catch(err){
    if(btn){btn.disabled=false;btn.textContent='✓ Confirm restructure';}
    if(msg)msg.textContent=err.message;else showToast(err.message,'err');
  }
}
function printRestructureLetter(r){
  const cur=r.current||{},nx=r.next||{},old=r.old||{};
  const now=new Date().toLocaleDateString('en-IN',{timeZone:'Asia/Kolkata',day:'2-digit',month:'long',year:'numeric'});
  const per=f=>f==='Daily'?'day':'month';
  const row=(a,b,c,shade)=>'<tr'+(shade?' style="background:#f8fafc"':'')+'><td style="padding:6px 10px;color:#475569">'+a+'</td><td style="padding:6px 10px;text-align:right">'+b+'</td><td style="padding:6px 10px;text-align:right;font-weight:700">'+c+'</td></tr>';
  let arrears='';
  if(r.arrearsTotal>0){
    arrears='<p style="font-size:11px;line-height:1.7"><b>Arrears at restructure:</b> '+_rsM(r.arrearsTotal)+' (principal '+_rsM(r.unpaidPrincipalDue)+', interest '+_rsM(r.unpaidInterestDue)+'). '+
      (r.arrearOption==='B'
        ?'Paid by the member on '+_rsD(r.asOf)+' by '+esc(r.payMode||'Cash')+(r.payRef?' (ref '+esc(r.payRef)+')':'')+(r.arrearReceiptNo?', receipt '+esc(r.arrearReceiptNo):'')+'; the new principal is reduced accordingly.'
        :'The unpaid interest of '+_rsM(r.unpaidInterestDue)+' has been added to the new principal.')+'</p>';
  }
  const body=
    '<div style="text-align:center;border-bottom:3px double #1a3a8f;padding-bottom:14px;margin-bottom:18px">'+
    '<img src="'+esc(LOGO_URL)+'" style="width:60px;height:60px;object-fit:contain" onerror="this.remove()"/>'+
    '<div style="font-size:22px;font-weight:800;color:#1a3a8f;margin-top:6px">'+esc(BANK)+'</div>'+
    '<div style="font-size:11px;color:#555;text-transform:uppercase;letter-spacing:.06em">Loan Restructuring Letter</div></div>'+
    '<div style="display:flex;justify-content:space-between;font-size:10px;margin-bottom:14px"><span>Old loan: <b>'+esc(r.oldLoanId)+'</b> &nbsp;→&nbsp; New loan: <b>'+esc(r.newLoanId)+'</b></span><span>Date: <b>'+now+'</b></span></div>'+
    '<p style="font-size:11px;line-height:1.8">This is to confirm that the loan of <b>'+esc(r.borrower||'')+'</b>'+(r.memberId?' (Member ID '+esc(r.memberId)+')':'')+
    ' has been restructured with effect from <b>'+_rsD(r.asOf)+'</b>. The outstanding principal of <b>'+_rsM(r.outstandingPrincipal)+'</b> on loan '+esc(r.oldLoanId)+
    ' has been carried to the new loan <b>'+esc(r.newLoanId)+'</b>, and '+esc(r.oldLoanId)+' is closed as restructured.</p>'+
    '<table style="width:100%;border-collapse:collapse;font-size:11px;margin:14px 0;border:1px solid #e5e7eb"><thead><tr style="background:#eff6ff"><th style="padding:7px 10px;text-align:left">Term</th><th style="padding:7px 10px;text-align:right">Before</th><th style="padding:7px 10px;text-align:right">After</th></tr></thead><tbody>'+
      row('Principal',_rsM(r.outstandingPrincipal),_rsM(r.newPrincipal),false)+
      row('Interest rate (p.a.)',cur.ratePct+'%',nx.ratePct+'%',true)+
      row('Method',esc(cur.method||''),esc(nx.method||''),false)+
      row('EMI frequency',esc(cur.frequency||''),esc(nx.frequency||''),true)+
      row('Tenure','about '+(r.suggestedTenure||'—')+' months left',nx.tenureMonths+' months',false)+
      row('EMI',_rsM(old.emi)+' / '+per(cur.frequency),_rsM(nx.emi)+' / '+per(nx.frequency),true)+
      row('Total repayable (remaining)',_rsM(old.remainingPayable),_rsM(nx.totalRepayable),false)+
      row('First / last instalment','—',esc(nx.firstDue)+' → '+esc(nx.lastDue),true)+
    '</tbody></table>'+arrears+
    '<div style="display:flex;justify-content:space-between;margin-top:46px;font-size:10px">'+
      '<div style="text-align:center"><div style="border-top:1px solid #333;width:160px;margin-bottom:4px"></div>Member Signature</div>'+
      '<div style="text-align:center"><div style="border-top:1px solid #333;width:160px;margin-bottom:4px"></div>Authorised Signatory<br><b>'+esc(BANK)+'</b></div></div>'+
    '<div style="margin-top:16px;border-top:1px solid #e5e7eb;padding-top:6px;font-size:8px;color:#9ca3af;text-align:center">'+esc(BANK)+' · Loan Restructuring Letter · '+now+'</div>';
  printDoc(body,'@page{size:A4;margin:1.5cm}*{box-sizing:border-box}body{font-family:Arial,sans-serif;font-size:11px;margin:0}','');
}
/* Kept so older markup that still calls these names keeps working. */
function calcRestructure(){}
function confirmRestructure(){previewRestructure();}

/* ── ONE "Loan actions" BUTTON in the ledger header (replaces the separate Prepayment / Restructure buttons) ── */
function _rsMountLoanActions(){
  const head=document.getElementById('r_ledgerHead');if(!head)return;
  // remove every stand-alone Prepayment / Restructure button, whatever the page markup contains
  head.querySelectorAll('button').forEach(b=>{
    const oc=b.getAttribute('onclick')||'';
    if(oc.indexOf('openRestructure(')>-1||oc.indexOf('openPrepayment(')>-1)b.remove();
  });
  setTimeout(_rcMountMenu,0);
  if(document.getElementById('r_actions_wrap'))return;
  const anchor=document.getElementById('r_min');
  const parent=anchor?anchor.parentNode:head.querySelector('span');
  if(!parent)return;
  const wrap=document.createElement('span');
  wrap.id='r_actions_wrap';wrap.style.cssText='position:relative;display:inline-block';
  wrap.innerHTML=
    '<button type="button" class="ghost" id="r_actions_btn" style="font-weight:600;color:#1d4ed8" onclick="_rsToggleActions(event)">⚙ Loan actions ▾</button>'+
    '<div id="r_actions_menu" style="display:none;position:absolute;right:0;top:100%;margin-top:4px;min-width:210px;background:#fff;border:1px solid #e5e7eb;border-radius:10px;box-shadow:0 8px 24px rgba(0,0,0,.18);z-index:50;overflow:hidden">'+
      '<button type="button" class="ghost" style="display:block;width:100%;text-align:left;border:0;border-radius:0;padding:10px 14px;color:#d97706;font-weight:600" onclick="_rsPickAction(&quot;prepay&quot;)">💰 Prepayment / Preclosure</button>'+
      '<button type="button" class="ghost" style="display:block;width:100%;text-align:left;border:0;border-top:1px solid #f1f5f9;border-radius:0;padding:10px 14px;color:#1d4ed8;font-weight:600" onclick="_rsPickAction(&quot;restructure&quot;)">🔄 Restructure loan</button>'+
    '</div>';
  parent.insertBefore(wrap,anchor||null);
}
function _rcMountMenu(){
  const m=document.getElementById('r_actions_menu');if(!m)return;
  const css='width:100%;text-align:left;border:0;border-top:1px solid #f1f5f9;border-radius:0;padding:10px 14px;color:#7c3aed;font-weight:600';
  if(!$('r_rate_change'))m.insertAdjacentHTML('beforeend',`<button type="button" id="r_rate_change" class="ghost" hidden style="${css}" onclick="_rsPickAction('rate')">📈 Change interest rate</button><button type="button" id="r_rate_letter" class="ghost" hidden style="${css}" onclick="_rsPickAction('rateletter')">🖨 Print rate change letter</button>`);
  const l=window._lastLedger||{};
  $('r_rate_change').hidden=!RATE_ROLES.includes(session?.role)||l.loanStatus==='Closed';
  $('r_rate_letter').hidden=!(l.rateChanges||[]).length;
}
function _rsToggleActions(ev){
  if(ev)ev.stopPropagation();
  const m=document.getElementById('r_actions_menu');if(!m)return;
  m.style.display=m.style.display==='none'?'block':'none';
}
function _rsPickAction(which){
  const m=document.getElementById('r_actions_menu');if(m)m.style.display='none';
  const l=window._lastLedger||{};
  if(which==='prepay')openPrepayment();
  else if(which==='rate')openRateChange(curLoanId,l.borrower,l.ratePct,l.rateChanges);
  else if(which==='rateletter')_rateLetter(curLoanId,l.borrower,l.rateChanges);
  else openRestructure();
}
document.addEventListener('click',function(e){
  const m=document.getElementById('r_actions_menu');
  if(m&&m.style.display!=='none'&&!(e.target.closest&&e.target.closest('#r_actions_wrap')))m.style.display='none';
});

// ── FONT SIZE PREFERENCE ────────────────────────────────────────
const FS_KEY='coop_font_size';
function applyFontSize(px){
  const v=Math.min(20,Math.max(12,Number(px)||14));
  document.documentElement.style.setProperty('--fs',v+'px');
  const lbl=document.getElementById('fs_label');if(lbl)lbl.textContent=v+'px';
  const rng=document.getElementById('fs_range');if(rng)rng.value=v;
}
function previewFontSize(px){applyFontSize(px);}
function saveFontSize(){
  const v=document.getElementById('fs_range')?.value||'14';
  localStorage.setItem(FS_KEY,v);
  applyFontSize(v);
  showToast('Text size saved','ok');
}
function resetFontSize(){
  localStorage.removeItem(FS_KEY);
  applyFontSize(14);
  showToast('Text size reset to default','ok');
}
function loadFontSize(){
  const saved=localStorage.getItem(FS_KEY);
  if(saved) applyFontSize(saved);
}
function openPrepayment(){
  if(!lastLedgerLoanId){showToast('Open a loan ledger first — search a loan and click Open','err');return;}
  const today=new Date().toISOString().split('T')[0];
  // Try to read balance from ledger summary (it's stored in lastSchedule or we fetch it)
  let bal=0;
  if(lastSchedule&&lastSchedule.summary){
    const s=lastSchedule.summary;
    const paid=Number(s.totalPaid||0);
    const rep=Number(s.totalRepayable||0);
    bal=Math.max(0,rep-paid);
  }
  const pp=document.getElementById('pp_principal');if(pp){pp.value=bal>0?bal:'';}
  const pd=document.getElementById('pp_date');if(pd)pd.value=today;
  const pi=document.getElementById('pp_interest');if(pi)pi.value='0';
  const pc=document.getElementById('pp_charges');if(pc)pc.value='0';
  const pr=document.getElementById('pp_ref');if(pr)pr.value='';
  calcPrepayment();
  const card=document.getElementById('r_prepCard');
  if(card){card.hidden=false;card.scrollIntoView({behavior:'smooth'});}
}
function calcPrepayment(){
  const p=Number(document.getElementById('pp_principal')?.value||0);
  const rate=Number(document.getElementById('pp_interest_rate')?.value||0);
  const i=Math.round((p*rate/100)*100)/100; // interest = principal × rate%
  const c=Number(document.getElementById('pp_charges')?.value||0);
  const total=p+i+c;
  const elAmt=document.getElementById('pp_interest_amt');
  if(elAmt) elAmt.textContent=rupee(i);
  const elTot=document.getElementById('pp_total');
  if(elTot) elTot.textContent=rupee(total);
  return {p,i,c,total,rate};
}
async function confirmPrepayment(){
  const loanId=lastLedgerLoanId;
  if(!loanId){showToast('No loan loaded','err');return;}
  const principal=Number(document.getElementById('pp_principal')?.value||0);
  const _calc=calcPrepayment();const interest=_calc.i;const interestRate=_calc.rate;
  const charges=Number(document.getElementById('pp_charges')?.value||0);
  const date=document.getElementById('pp_date')?.value||'';
  const mode=document.getElementById('pp_mode')?.value||'Cash';
  const ref=document.getElementById('pp_ref')?.value||'';
  if(!principal){showToast('Enter outstanding principal amount','err');return;}
  if(!date){showToast('Enter payment date','err');return;}
  const total=principal+interest+charges;
  // Confirm with user
  _ppParams={loanId,principal,interest,charges,date,mode,ref};
  openModal('Confirm Prepayment / Preclosure',
    '<div style="padding:4px 0">'+
    '<div style="text-align:center;font-size:36px;margin-bottom:10px">💰</div>'+
    '<p style="font-size:13px;color:#374151;text-align:center;margin-bottom:14px">Confirm prepayment for <b>'+esc(loanId)+'</b></p>'+
    '<table style="width:100%;border-collapse:collapse;font-size:13px;margin-bottom:14px">'+
      '<tr style="background:#f3f4f6"><td style="padding:8px">Outstanding Principal</td><td style="padding:8px;font-weight:700;text-align:right">'+rupee(principal)+'</td></tr>'+
      '<tr><td style="padding:8px">Prepayment Interest ('+interestRate+'%)</td><td style="padding:8px;text-align:right">'+rupee(interest)+'</td></tr>'+
      '<tr><td style="padding:8px">Other Charges</td><td style="padding:8px;text-align:right">'+rupee(charges)+'</td></tr>'+
      '<tr style="background:#fef3c7"><td style="padding:8px;font-weight:700">Total Amount</td><td style="padding:8px;font-weight:800;text-align:right;font-size:16px">'+rupee(total)+'</td></tr>'+
    '</table>'+
    '<p style="font-size:11px;color:#6b7280;text-align:center;margin-bottom:16px">Mode: '+esc(mode)+(ref?' · Ref: '+esc(ref):'')+'<br>Date: '+esc(date)+'</p>'+
    '<p style="font-size:12px;color:#16a34a;font-weight:600;text-align:center;margin-bottom:14px">✓ Loan will be closed and moved to Loan History</p>'+
    '<div style="display:flex;gap:8px;justify-content:flex-end">'+
      '<button class="ghost" onclick="closeModal()">Cancel</button>'+
      '<button class="primary" style="background:#d97706" onclick="closeModal();doPrepayment(_ppParams.loanId,_ppParams.principal,_ppParams.interest,_ppParams.charges,_ppParams.date,_ppParams.mode,_ppParams.ref)">Confirm & Close Loan</button>'+
      '<!-- pp params stored below -->'+
    '</div></div>'
  );
}
let _ppParams={};
async function doPrepayment(loanId,principal,interest,charges,date,mode,ref){
  closeModal();
  document.getElementById('pp_msg').textContent='Processing…';
  try{
    const res=await api('loan_prepayment',{loanId,principal,interest,charges,date,mode,ref});
    document.getElementById('r_prepCard').hidden=true;
    showToast('Loan '+loanId+' prepaid and closed ✓','ok');
    document.getElementById('pp_msg').textContent='';
    // Generate closure letter
    if(res.receiptNo) showReceiptToast({receiptNo:res.receiptNo,amount:principal+interest+charges,mode:mode});
    loadLedger(loanId);
    setTimeout(()=>printPreclosureLetter(loanId,{principal,interest,charges,date,receiptNo:res.receiptNo||''}),500);
  }catch(err){document.getElementById('pp_msg').textContent='';showToast('Error: '+err.message,'err');}
}
function printPreclosureLetter(loanId,pp){
  const now=new Date().toLocaleDateString('en-IN',{timeZone:'Asia/Kolkata',day:'2-digit',month:'long',year:'numeric'});
  const payDate=pp.date?new Date(pp.date).toLocaleDateString('en-IN',{day:'2-digit',month:'long',year:'numeric'}):now;
  const body=
    '<div style="text-align:center;border-bottom:3px double #1a3a8f;padding-bottom:14px;margin-bottom:18px">'+
    '<img src="'+LOGO_URL+'" style="width:60px;height:60px;object-fit:contain" onerror=\"this.style.display=\'none\'\"/>'+
    '<div style="font-size:22px;font-weight:800;color:#1a3a8f;margin-top:6px">'+esc(BANK)+'</div>'+
    '<div style="font-size:11px;color:#555;text-transform:uppercase;letter-spacing:.06em">Loan Preclosure Letter</div>'+
    '</div>'+
    '<div style="display:flex;justify-content:space-between;font-size:10px;margin-bottom:14px">'+
      '<span>Loan ID: <b>'+esc(loanId)+'</b></span>'+
      '<span>Date: <b>'+now+'</b></span>'+
    '</div>'+
    '<div style="font-size:11px;line-height:1.8;margin-bottom:14px">'+
    'This is to certify that the above loan account has been fully settled by prepayment on <b>'+payDate+'</b>. '+
    'All outstanding dues including principal, interest, and applicable charges have been received in full. '+
    'The loan account is hereby <b>CLOSED</b> with effect from the above date.'+
    '</div>'+
    '<table style="width:100%;border-collapse:collapse;font-size:11px;margin-bottom:18px">'+
      '<tr style="background:#f3f4f6"><td style="padding:7px 12px;font-weight:600;width:50%">Outstanding Principal Paid</td><td style="padding:7px 12px;text-align:right;font-weight:700">'+rupee(pp.principal)+'</td></tr>'+
      '<tr><td style="padding:7px 12px;font-weight:600">Prepayment Interest</td><td style="padding:7px 12px;text-align:right">'+rupee(pp.interest||0)+'</td></tr>'+
      '<tr style="background:#f3f4f6"><td style="padding:7px 12px;font-weight:600">Other Charges</td><td style="padding:7px 12px;text-align:right">'+rupee(pp.charges||0)+'</td></tr>'+
      '<tr style="background:#16a34a;color:#fff"><td style="padding:8px 12px;font-weight:700;font-size:13px">Total Amount Received</td><td style="padding:8px 12px;font-weight:800;font-size:14px;text-align:right">'+rupee((pp.principal||0)+(pp.interest||0)+(pp.charges||0))+'</td></tr>'+
    '</table>'+
    (pp.receiptNo?'<div style="font-size:11px;margin-bottom:18px">Receipt No: <b>'+esc(pp.receiptNo)+'</b></div>':'')+
    '<div style="background:#f0fdf4;border:2px solid #16a34a;border-radius:8px;padding:12px;text-align:center;margin-bottom:20px;font-size:13px;font-weight:700;color:#15803d">LOAN ACCOUNT CLOSED</div>'+
    '<div style="display:flex;justify-content:space-between;margin-top:40px;font-size:10px">'+
      '<div style="text-align:center"><div style="border-top:1px solid #333;width:160px;margin-bottom:4px"></div>Member Signature</div>'+
      '<div style="text-align:center"><div style="border-top:1px solid #333;width:160px;margin-bottom:4px"></div>Authorised Signatory<br><b>'+esc(BANK)+'</b></div>'+
    '</div>'+
    '<div style="margin-top:16px;border-top:1px solid #e5e7eb;padding-top:6px;font-size:8px;color:#9ca3af;text-align:center">'+esc(BANK)+' · Loan Preclosure Certificate · '+now+'</div>';
  printDoc(body,'@page{size:A4;margin:1.5cm}*{box-sizing:border-box}body{font-family:Arial,sans-serif;font-size:11px;margin:0}','');
}

/* ── LOAN CLOSURE LETTER (from history) ───────────────────── */
function printClosureLetter(){
  if(!lhCurrentLoan){showToast('Open a closed loan first','err');return;}
  const item=lhCurrentLoan;const l=item.loan||{};
  if(String(l.remarks||'').indexOf('[RESTRUCTURED INTO')===0){showToast('This loan was restructured into a new loan, so a “fully repaid” closure letter does not apply. Use the restructuring letter instead.','err');return;}
  // Ask for closure date
  const today=new Date().toISOString().split('T')[0];
  openModal('Loan Closure Letter — '+esc(l.loan_id||''),
    '<div style="padding:6px 0">'+
    '<p style="font-size:13px;color:#374151;margin-bottom:12px">Select the closure date to appear on the letter:</p>'+
    '<input type="date" id="closure_date_inp" value="'+today+'" style="width:100%;padding:10px;border:1px solid #d1d5db;border-radius:8px;font-size:15px;display:block;margin-bottom:14px"/>'+
    '<div style="display:flex;gap:8px;justify-content:flex-end">'+
      '<button class="ghost" onclick="closeModal()">Cancel</button>'+
      '<button class="primary" onclick="doClosureLetter()">Generate Letter</button>'+
    '</div></div>'
  );
}
function doClosureLetter(){
  const d=document.getElementById('closure_date_inp')?.value||new Date().toISOString().split('T')[0];
  closeModal();
  const item=lhCurrentLoan;const l=item.loan||{};
  const closureDate=new Date(d).toLocaleDateString('en-IN',{day:'2-digit',month:'long',year:'numeric'});
  const now=new Date().toLocaleDateString('en-IN',{timeZone:'Asia/Kolkata',day:'2-digit',month:'long',year:'numeric'});
  const totalPaid=(item.totalPaid||0);
  const body=
    '<div style="text-align:center;border-bottom:3px double #1a3a8f;padding-bottom:14px;margin-bottom:18px">'+
    '<img src="'+LOGO_URL+'" style="width:60px;height:60px;object-fit:contain" onerror=\"this.style.display=\'none\'\"/>'+
    '<div style="font-size:22px;font-weight:800;color:#1a3a8f;margin-top:6px">'+esc(BANK)+'</div>'+
    '<div style="font-size:11px;color:#555;text-transform:uppercase;letter-spacing:.06em">Loan Closure Certificate</div>'+
    '</div>'+
    '<div style="display:flex;justify-content:space-between;font-size:10px;margin-bottom:14px">'+
      '<span>Loan ID: <b>'+esc(l.loan_id)+'</b></span><span>Letter Date: <b>'+now+'</b></span>'+
    '</div>'+
    '<div style="font-size:11px;line-height:1.8;margin-bottom:14px">'+
    'This is to certify that the loan account <b>'+esc(l.loan_id)+'</b> in the name of <b>'+esc(l.borrower||'')+'</b> '+
    'has been fully repaid and <b>CLOSED</b> with effect from <b>'+closureDate+'</b>.'+
    '</div>'+
    '<table style="width:100%;border-collapse:collapse;font-size:11px;margin-bottom:18px">'+
      '<tr style="background:#f3f4f6"><td style="padding:7px 12px;font-weight:600;width:50%">Loan ID</td><td style="padding:7px 12px">'+esc(l.loan_id)+'</td></tr>'+
      '<tr><td style="padding:7px 12px;font-weight:600">Borrower</td><td style="padding:7px 12px;font-weight:700">'+esc(l.borrower||'')+'</td></tr>'+
      '<tr style="background:#f3f4f6"><td style="padding:7px 12px;font-weight:600">Member ID</td><td style="padding:7px 12px">'+esc(l.member_id||'—')+'</td></tr>'+
      '<tr><td style="padding:7px 12px;font-weight:600">Principal Amount</td><td style="padding:7px 12px">'+rupee(l.amount||0)+'</td></tr>'+
      '<tr style="background:#f3f4f6"><td style="padding:7px 12px;font-weight:600">Total Repaid</td><td style="padding:7px 12px;font-weight:700">'+rupee(totalPaid)+'</td></tr>'+
      '<tr><td style="padding:7px 12px;font-weight:600">Receipts</td><td style="padding:7px 12px">'+(item.receipts||[]).length+' payment(s)</td></tr>'+
      '<tr style="background:#f3f4f6"><td style="padding:7px 12px;font-weight:600">Closure Date</td><td style="padding:7px 12px;font-weight:700;color:#16a34a">'+closureDate+'</td></tr>'+
    '</table>'+
    '<div style="background:#f0fdf4;border:2px solid #16a34a;border-radius:8px;padding:12px;text-align:center;margin-bottom:20px;font-size:13px;font-weight:700;color:#15803d">LOAN FULLY REPAID AND CLOSED</div>'+
    '<div style="display:flex;justify-content:space-between;margin-top:40px;font-size:10px">'+
      '<div style="text-align:center"><div style="border-top:1px solid #333;width:160px;margin-bottom:4px"></div>Member Signature</div>'+
      '<div style="text-align:center"><div style="border-top:1px solid #333;width:160px;margin-bottom:4px"></div>Authorised Signatory<br><b>'+esc(BANK)+'</b></div>'+
    '</div>'+
    '<div style="margin-top:16px;border-top:1px solid #e5e7eb;padding-top:6px;font-size:8px;color:#9ca3af;text-align:center">'+esc(BANK)+' · Loan Closure Certificate · '+now+'</div>';
  printDoc(body,'@page{size:A4;margin:1.5cm}*{box-sizing:border-box}body{font-family:Arial,sans-serif;font-size:11px;margin:0}','');
}

async function reactivateLoan(loanId){
  if(!confirm('Reactivate loan '+loanId+'? It will appear as Active again.')) return;
  try{
    await api('loan_set_status',{loanId,status:'Active'});
    showToast('Loan '+loanId+' reactivated','ok');
    loadLoanHistory();
    // Also refresh the detail card
    const card=$('lh_detail_card');if(card)card.hidden=true;
  }catch(err){showToast('Error: '+err.message,'err');}
}


/* ── SAVINGS CUSTOM TABLE ───────────────────────────────────── */
async function loadSavingsList(){
  const el=$('s_list');if(!el)return;
  el.innerHTML='<p class="msg">Loading…</p>';
  try{const{rows}=await api('savings_list');allSavings=rows||[];renderSavingsList(allSavings);}
  catch(err){el.innerHTML=`<p class="err">${err.message}</p>`;}
}
function renderSavingsList(rows){
  const el=$('s_list');if(!el)return;
  if(!rows||!rows.length){el.innerHTML='<p class="msg">No savings accounts.</p>';return;}
  const canAct=['Admin','CEO','BranchManager'].includes(session?.role||'');
  let h='<table style="table-layout:fixed;width:100%"><colgroup>'+
    '<col style="width:88px"><col style="width:78px"><col style="width:13%"><col style="width:10%">'+
    '<col style="width:50px"><col style="width:70px"><col style="width:78px"><col style="width:11%">'+
    (canAct?'<col style="width:90px">':'')+'</colgroup>'+
    '<thead><tr><th>Savings ID</th><th>Member ID</th><th>Member</th><th>Branch</th>'+
    '<th class="num" style="font-size:10px">Rate</th><th class="num" style="font-size:10px">Min Bal</th>'+
    '<th class="num" style="font-size:10px">Balance</th><th style="font-size:10px">Nominee</th>'+
    (canAct?'<th></th>':'')+'</tr></thead><tbody>';
  rows.forEach(r=>{
    const sid=esc(r.SavingsID||'');const bal=Number(r.Balance||0);
    h+=`<tr style="font-size:11px"><td style="white-space:nowrap;font-size:10px">${sid}</td>`+
      `<td style="font-size:10px">${esc(r.MemberID||'')}</td>`+
      `<td style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(r.Member||'')}</td>`+
      `<td style="font-size:10px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(r.Branch||'')}</td>`+
      `<td class="num">${((Number(r.Rate)||0)*100).toFixed(1)}%</td>`+
      `<td class="num">${rupee(r.MinBalance||0)}</td>`+
      `<td class="num"${bal<Number(r.MinBalance||0)?' style="color:#dc2626"':''}>${rupee(bal)}</td>`+
      `<td style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:10px">${esc(r.Nominee||'—')}</td>`+
      (canAct?`<td><div style="display:flex;flex-direction:column;gap:2px">`+
        `<button class="ghost" style="font-size:10px;padding:1px 5px" onclick="openSavingsPassbook('${sid}')">Passbook</button>`+
        `<button class="ghost" style="font-size:10px;padding:1px 5px" onclick="startSavingsEdit('${sid}')">Edit</button>`+
        `<button class="ghost" style="font-size:10px;padding:1px 5px;color:#dc2626" onclick="closeSavingsAccount('${sid}')">Close</button>`+
        `</div></td>`:'')+`</tr>`;
  });
  el.innerHTML=h+'</tbody></table>';
}
async function auditShareCapital(){
  showToast('Running audit…','ok');
  try{
    const r=await api('share_audit');
    const lines=[
      'SHARE CAPITAL AUDIT',
      '═══════════════════════',
      'Members Table:',
      '  Members with share capital: '+r.memberCount,
      '  Total from members table:   ₹'+r.memberTotal.toLocaleString('en-IN'),
      '',
      'Society Bank (share-related entries):',
      '  Total Received entries: '+r.socReceivedCount+' (₹'+r.socReceivedTotal.toLocaleString('en-IN')+')',
      '  Total Sent entries:     '+r.socSentCount+' (₹'+r.socSentTotal.toLocaleString('en-IN')+')',
      '  Net in Society Bank:    ₹'+r.socNet.toLocaleString('en-IN'),
      '',
      'Difference (Members − Society Net): ₹'+(r.memberTotal-r.socNet).toLocaleString('en-IN'),
    ];
    if(r.wrongDir&&r.wrongDir.length>0) lines.push('','WRONG DIRECTION (Sent instead of Received):',
      ...r.wrongDir.map((t)=>'  '+t.txn+': ₹'+t.amount+' — '+t.note));
    alert(lines.join(String.fromCharCode(10)));
  }catch(err){showToast('Error: '+err.message,'err');}
}
async function reconcileShareCapital(){
  if(!confirm('Recalculate share capital totals from transaction history? This updates members whose totals look wrong.')) return;
  try{
    const r=await api('share_reconcile');
    showToast('Reconciled — '+r.updated+' member(s) updated','ok');
    loadShareSummary();loadSharesList();
  }catch(err){showToast('Error: '+err.message,'err');}
}
async function fixShareDirection(){
  if(!confirm('Fix share capital entries marked as Sent → Received?')) return;
  try{const r=await api('fix_share_direction');showToast('Fixed '+r.fixed+' entries','ok');loadSociety();}
  catch(err){showToast('Error: '+err.message,'err');}
}

/* ── LOAN DETAIL MODAL ──────────────────────────────────────── */
async function showLoanDetail(loanId){
  try{
    const l = await api('loan_get_full', {loanId});
    const rate = (Number(l.rate_annual||0)*100).toFixed(2);
    lastLoanDetailId=l.loan_id;
    // Inline full-width detail card
    const detailId='loan_detail_card_inline';
    let detailCard=document.getElementById(detailId);
    if(!detailCard){
      detailCard=document.createElement('div');
      detailCard.id=detailId;
      detailCard.className='card';
      detailCard.style.cssText='margin-top:12px;grid-column:1/-1';
      // Append to the loans view
      const lv=document.getElementById('view-loans')||document.body;
      lv.appendChild(detailCard);
    }
    detailCard.innerHTML=
      '<div class="card-head"><h2 style="font-size:15px">Loan Details — '+esc(l.loan_id)+'</h2>'+
      '<span style="display:flex;gap:6px">'+
        '<button class="ghost" style="font-size:11px" data-loan="'+esc(l.loan_id)+'">Schedule</button>'+
        '<button class="ghost" style="font-size:11px" onclick="printLoanApproval(\'' +esc(l.loan_id)+ '\')">Sanction Letter</button>'+
        '<button class="ghost" style="font-size:11px" onclick="document.getElementById(\'' +detailId+ '\'). remove()">✕ Close</button>'+
      '</span></div>'+
      '<div style="display:grid;grid-template-columns:1fr 1fr;gap:0;border:1px solid #e5e7eb;border-radius:8px;overflow:hidden">'+
      [['Loan ID',l.loan_id],['Borrower',l.borrower||''],
       ['Member ID',l.member_id||'—'],['Loan Type',l.loan_type||''],
       ['Branch',l.branch||''],['Principal',rupee(l.amount)],
       ['Rate (Annual)',rate+'%'],['Tenure',l.tenure_months+' months'],
       ['Method',l.method||''],['Frequency',l.frequency||''],
       ['Sanction Date',l.sanction_date||'—'],['Disbursement',l.disbursement_date||'—'],
       ['First EMI Date',l.first_emi_date||'—'],['Custom EMI',l.custom_emi?rupee(l.custom_emi):'—'],
       ['Guarantor 1', l.g1_name||'—'],
       ['Guarantor 2', l.g2_name||'—'],
       ['Enquiry Code',l.enquiry_code||'—'],['Status',l.status||'Active'],
       ['Remarks',l.remarks||'—'],['Recommendation',l.recommendation||'—']
      ].map(([k,v])=>
        '<div style="padding:8px 12px;border-bottom:1px solid #f3f4f6;border-right:1px solid #f3f4f6">'+
        '<div style="font-size:10px;color:#6b7280;font-weight:600">'+esc(k)+'</div>'+
        '<div style="font-size:13px;font-weight:600;margin-top:2px">'+esc(String(v))+'</div></div>'
      ).join('')+
      '</div>';
    detailCard.scrollIntoView({behavior:'smooth',block:'nearest'});
  }catch(err){showToast('Error: '+err.message,'err');}
}

function viewMember(id){document.body.click();// trigger any open dropdowns
const btn=document.createElement('button');btn.dataset.member=id;btn.style.display='none';document.body.appendChild(btn);btn.click();btn.remove();}


/* ══ LOAN NOTICES ═══════════════════════════════════════════ */
async function loadOverdueLoans(minDays){
  const el=$('r_notices_list');if(!el)return;
  el.innerHTML='<p class="msg">Loading…</p>';
  try{
    const{loans}=await api('loans_overdue',{minDays:minDays||7});
    if(!loans||!loans.length){el.innerHTML='<p class="msg" style="color:#16a34a">No loans with arrears older than '+minDays+' days.</p>';return;}
    window._overdueLoans=loans;
    let h='<table><thead><tr>'
      +'<th>Loan ID</th><th>Borrower</th><th>Consecutive Missed</th><th>Days</th><th class="num">Arrears</th><th>Rate %</th><th>Actions</th>'
      +'</tr></thead><tbody>';
    loans.forEach((l,i)=>{
      const missedCol=l.consecutiveMissed>=2?'color:#7c3aed;font-weight:700':'color:#dc2626;font-weight:600';
      h+=`<tr>`
        +`<td style="font-weight:600">${esc(l.loanId)}</td>`
        +`<td>${esc(l.borrower)}</td>`
        +`<td style="${missedCol}">${l.consecutiveMissed||0} EMI${(l.consecutiveMissed||0)===1?'':'s'}</td>`
        +`<td style="color:#dc2626">${l.daysMissed}d</td>`
        +`<td class="num" style="color:#dc2626">${rupee(l.arrears)}</td>`
        +`<td style="${l.rateIncreased?'color:#7c3aed;font-weight:700':''}">${(Number(l.rateAnnual||0)*100).toFixed(1)}%${l.rateIncreased?' ↑':''}</td>`
        +`<td style="white-space:nowrap"><div style="display:flex;flex-direction:column;gap:3px">`
          +(l.daysMissed>=7 ?`<button class="ghost" style="font-size:10px;padding:2px 7px;color:#dc2626" onclick="promptAndPrintNotice('${esc(l.loanId)}',1,${l.penaltyRate||3})">1st Notice</button>`:'')+
          (l.daysMissed>=14?`<button class="ghost" style="font-size:10px;padding:2px 7px;color:#b45309" onclick="promptAndPrintNotice('${esc(l.loanId)}',2,${l.penaltyRate||3})">2nd Notice</button>`:'')+
          (l.daysMissed>=21?`<button class="ghost" style="font-size:10px;padding:2px 7px;color:#7f1d1d" onclick="promptAndPrintNotice('${esc(l.loanId)}',3,${l.penaltyRate||3})">Final Notice</button>`:'')+
          (RATE_ROLES.includes(session?.role)&&((l.consecutiveMissed||0)>=2||(l.rateChanges||[]).length)?`<button class="ghost" style="font-size:10px;padding:2px 7px;color:#7c3aed;border-color:#ddd6fe" onclick="openRateIncreaseModal(${i})">${(l.rateChanges||[]).length?"Change rate":"📈 Increase Rate"}</button>`:'')+
          ((l.rateChanges||[]).length?`<button class="ghost" style="font-size:10px;padding:2px 7px;color:#7c3aed;border-color:#ddd6fe" onclick="printRateIncreaseLetterFromOverdue(${i})">🖨 Rate letter</button>`:'')+
        `</div></td></tr>`;
    });
    el.innerHTML=h+'</tbody></table>';
  }catch(err){el.innerHTML=`<p class="err">${err.message}</p>`;}
}

// ── CHANGE INTEREST RATE (coming EMIs only) ───────────────────────────
let _rc={};
const RATE_ROLES=['Admin','CEO','BranchManager'];
const _todayLocal=()=>{const n=new Date();return new Date(n.getTime()-n.getTimezoneOffset()*60000).toISOString().slice(0,10);};
function openRateIncreaseModal(idx){const l=(window._overdueLoans||[])[idx];if(l)openRateChange(l.loanId,l.borrower,Number(l.rateAnnual||0)*100,l.rateChanges);}
function openRateChange(loanId,borrower,ratePct,changes){
  const cur=Math.round(ratePct*100)/100, orig=changes&&changes.length?Math.round(changes[0].from*10000)/100:null;
  _rc={loanId,cur,preview:null};
  openModal('Change interest rate — '+loanId,`<div style="font-size:13px;color:#374151">
    <p style="margin:4px 0">${esc(borrower||'')}<br>Current rate: <b>${cur}% a year</b>${orig!==null&&orig!==cur?` (originally ${orig}%)`:''}</p>
    <p style="margin:8px 0;color:#6b7280">Only EMIs due on or after the effective date change. EMIs before it, and what was paid for them, stay at the old rate.</p>
    <div style="display:flex;gap:14px;flex-wrap:wrap;margin:10px 0">
      <label>New rate (% a year)<input id="ri_newRate" type="number" step="0.01" min="0.01" max="100" value="${orig!==null&&orig!==cur?orig:''}" oninput="_rcReset()"></label>
      <label>Effective date<input id="ri_effDate" type="date" value="${_todayLocal()}" min="${_todayLocal()}" onchange="_rcReset()"></label></div>
    <div style="display:flex;gap:8px"><button class="ghost" onclick="_previewRateIncrease()">Preview new EMIs</button>
      <button class="primary" id="ri_confirm" disabled onclick="_confirmRateIncrease()">Confirm change</button></div>
    <div id="ri_preview" style="margin-top:12px"></div></div>`);
}
function _rcReset(){_rc.preview=null;if($('ri_confirm'))$('ri_confirm').disabled=true;if($('ri_preview'))$('ri_preview').innerHTML='';}
async function _previewRateIncrease(){
  const el=$('ri_preview'),id=_rc.loanId;_rcReset();el.innerHTML='<p class="msg">Calculating…</p>';
  const ask={loanId:id,newRatePct:Number(val('ri_newRate')),effectiveDate:val('ri_effDate')};
  try{const r=await api('loan_rate_preview',ask);if(_rc.loanId!==id||!$('ri_preview'))return;
    _rc.preview={...ask,expectEMI:r.newEMI};
    el.innerHTML=`<div class="summary">${summaryHtml([['Rate',r.oldRatePct+'% → '+r.newRatePct+'%'],['First EMI at new rate',esc(r.firstEmiDate)],['EMI',rupee(r.oldEMI)+' → '+rupee(r.newEMI)],['EMIs left',r.emisLeft],['Balance to be paid',rupee(r.oldBalance)+' → '+rupee(r.newBalance)]])}</div>
      <div style="max-height:260px;overflow:auto;margin-top:8px"><table class="au" style="font-size:12px"><thead><tr><th>Due date</th><th class="n">Principal</th><th class="n">Interest</th><th class="n">EMI</th></tr></thead><tbody>${r.schedule.map(x=>`<tr><td>${x.date}</td><td class="n">${rupee(x.principal)}</td><td class="n">${rupee(x.interest)}</td><td class="n"><b>${rupee(x.emi)}</b></td></tr>`).join('')}</tbody></table></div>`;
    $('ri_confirm').disabled=false;
  }catch(err){if($('ri_preview'))$('ri_preview').innerHTML=`<p class="err">${esc(err.message)}</p>`;}
}
async function _confirmRateIncrease(){
  if(!_rc.preview)return;const b=$('ri_confirm');b.disabled=true;b.textContent='Saving…';
  try{const r=await api('loan_rate_increase',_rc.preview);closeModal();showToast(`${r.loanId}: rate is ${r.newRatePct}% from the EMI of ${r.firstEmiDate}`,'ok');
    if(curLoanId===r.loanId&&!$('view-repayments').hidden)loadLedger();
    if($('r_notices_list')&&!$('view-notices').hidden)loadOverdueLoans(Number(val('notice_days')||7));
  }catch(err){b.textContent='Confirm change';if($('ri_preview'))$('ri_preview').innerHTML=`<p class="err">${esc(err.message)}</p>`;}
}
function _rateLetter(loanId,borrower,changes){
  if(!changes||!changes.length){alert('The rate of this loan has not been changed.');return;}
  const c=changes[changes.length-1],pc=x=>Math.round(x*10000)/100,up=c.to>c.from;
  const clause=prompt('Clause number in the loan agreement that allows a rate change (leave blank to print a blank line):','');
  if(clause===null)return;
  const d=s=>{const [y,m,dd]=s.split('-');return dd+'-'+['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][m-1]+'-'+y;};
  const cell='border:1px solid #999;padding:7px 12px;text-align:left';
  printDoc(`<div style="text-align:center;border-bottom:2px solid #333;padding-bottom:8px"><img src="${LOGO_URL}" style="width:54px;height:54px;object-fit:contain" onerror="this.style.display='none'"><div style="font-size:18px;font-weight:700">${esc(BANK)}</div>${HQ_ADDRESS?`<div style="font-size:10px">${esc(HQ_ADDRESS)}</div>`:''}</div>
    <h3 style="text-align:center;margin:18px 0">Notice of Change in Interest Rate</h3>
    <p>Date: ${d(_todayLocal())}<br>Loan No.: <b>${esc(loanId)}</b><br>Member: <b>${esc(borrower)}</b></p><p>Dear ${esc(borrower)},</p>
    <p>Under clause <b>${esc(clause.trim())||'__________'}</b> of your loan agreement, the interest rate on this loan has been changed as follows:</p>
    <table style="margin:14px 0"><tr><td style="${cell}">Previous rate</td><td style="${cell}"><b>${pc(c.from)}% a year</b></td></tr><tr><td style="${cell}">New rate</td><td style="${cell}"><b>${pc(c.to)}% a year</b></td></tr><tr><td style="${cell}">Applies to EMIs due from</td><td style="${cell}"><b>${d(c.date)}</b></td></tr></table>
    ${up?'<p>The rate has been increased because EMIs on this loan were not paid on time.</p>':''}
    <p>EMIs due before this date are not affected. Please collect the revised repayment schedule from our office, and contact us if you have any questions.</p>
    <p style="margin-top:56px">Yours faithfully,</p><p style="margin-top:48px">Authorised Signatory<br>${esc(BANK)}</p>
    <p style="margin-top:40px;border-top:1px dashed #999;padding-top:10px">Received by member (signature and date): ______________________________</p>`,'@page{size:A4;margin:2cm}','body{font-size:12.5px;line-height:1.6}');
}
function printRateIncreaseLetterFromOverdue(idx){const l=(window._overdueLoans||[])[idx];if(l)_rateLetter(l.loanId,l.borrower,l.rateChanges);}

function promptAndPrintNotice(loanId, noticeType, overridePenaltyPct){
  const _today=new Date().toISOString().split('T')[0];
  const _nName=noticeType===1?'First Notice':noticeType===2?'Second Notice':'Final Notice';
  const _pct=overridePenaltyPct||3;
  openModal('Set Notice Date — '+_nName,
    '<div style="padding:8px 0">'+
    '<p style="font-size:13px;color:#374151;margin-bottom:12px">Select the date to appear on the <b>'+esc(_nName)+'</b> for Loan <b>'+esc(loanId)+'</b>:</p>'+
    '<input type="date" id="notice_date_input" value="'+_today+'" style="width:100%;padding:10px;border:1px solid #d1d5db;border-radius:8px;font-size:15px;display:block;margin-bottom:14px" />'+
    '<div style="display:flex;gap:8px;justify-content:flex-end">'+
    '<button class="ghost" onclick="closeModal()">Cancel</button>'+
    '<button class="primary" onclick="var _d=document.getElementById(\'notice_date_input\').value;closeModal();setTimeout(function(){printNotice(\''+loanId+'\','+noticeType+','+_pct+',_d||\'' +_today+ '\');},150);">Generate Notice</button>'+
    '</div></div>'
  );
}

async function printNotice(loanId, noticeType, overridePenaltyPct, noticeDate){
  try{
    const{notice:n}=await api('loan_notice',{loanId,noticeType,overridePenaltyPct:overridePenaltyPct||null});
    const noticeName=noticeType===1?'FIRST NOTICE':noticeType===2?'SECOND NOTICE':'FINAL NOTICE';
    const urgencyColor=noticeType===1?'#dc2626':noticeType===2?'#b45309':'#7f1d1d';
    const now=noticeDate?new Date(noticeDate).toLocaleDateString('en-IN',{day:'2-digit',month:'long',year:'numeric',timeZone:'Asia/Kolkata'}):new Date().toLocaleDateString('en-IN',{day:'2-digit',month:'long',year:'numeric',timeZone:'Asia/Kolkata'});
    // Receipt rows
    let receiptRows='';
    (n.receipts||[]).forEach((r,i)=>{receiptRows+=`<tr><td>${i+1}</td><td>${esc(r.date)}</td><td style="text-align:right">${rupee(r.amount)}</td><td>${esc(r.mode||'')}</td></tr>`;});
    const body=
      // Header
      `<div style="text-align:center;border-bottom:3px double #111;padding-bottom:12px;margin-bottom:16px">`+
        `<img src="${LOGO_URL}" style="width:60px;height:60px;object-fit:contain" onerror=\"this.style.display=\'none\'\"/>`+
        `<div style="font-size:20px;font-weight:800;margin-top:6px">${esc(BANK)}</div>`+
        `<div style="font-size:11px;color:#555;margin-top:2px">Cooperative Credit Society</div>`+
        `<div style="font-size:15px;font-weight:700;color:${urgencyColor};margin-top:8px;letter-spacing:.04em;border:2px solid ${urgencyColor};display:inline-block;padding:3px 18px;border-radius:4px">${noticeName}</div>`+
      `</div>`+
      // Date + Ref
      `<div style="display:flex;justify-content:space-between;font-size:11px;margin-bottom:14px">`+
        `<span>Date: <b>${esc(now)}</b></span>`+
        `<span>Ref: <b>${esc(n.loanId)}</b></span>`+
      `</div>`+
      // To
      `<div style="background:#fef9f0;border-left:3px solid ${urgencyColor};padding:10px 14px;margin-bottom:14px;font-size:11px">`+
        `<b>To,</b><br/>`+
        `Member ID: <b>${esc(n.memberId)}</b><br/>`+
        `<b>${esc(n.memberName)}</b><br/>`+
        (n.memberAddress?`${esc(n.memberAddress)}<br/>`:'')+ 
        (n.memberPhone?`Phone: ${esc(n.memberPhone)}`:'') +
      `</div>`+
      // Subject
      `<div style="font-size:12px;margin-bottom:14px">`+
        `<b>Subject: ${noticeName} — Recovery of Overdue Loan Amount</b><br/><br/>`+
        `Dear <b>${esc(n.memberName)}</b>,<br/><br/>`+
        `This is to inform you that your loan account <b>${esc(n.loanId)}</b> has overdue instalments. `+
        `Despite our records showing that payments are due, the following amounts remain unpaid. `+
        `You are hereby requested to clear the outstanding immediately to avoid further action.`+
      `</div>`+
      // Loan Details
      `<table style="width:100%;border-collapse:collapse;font-size:10px;margin-bottom:12px">`+
        `<tr style="background:#f3f4f6"><td style="padding:5px 8px;font-weight:700;width:50%">Loan Details</td><td style="padding:5px 8px;font-weight:700">Amount</td></tr>`+
        `<tr><td style="padding:4px 8px;border-bottom:1px solid #e5e7eb">Loan ID</td><td style="padding:4px 8px;border-bottom:1px solid #e5e7eb">${esc(n.loanId)}</td></tr>`+
        `<tr><td style="padding:4px 8px;border-bottom:1px solid #e5e7eb">Repayment Method</td><td style="padding:4px 8px;border-bottom:1px solid #e5e7eb">${esc(n.method)} — ${esc(n.frequency)}</td></tr>`+
        `<tr><td style="padding:4px 8px;border-bottom:1px solid #e5e7eb">Principal Amount</td><td style="padding:4px 8px;border-bottom:1px solid #e5e7eb">${rupee(n.principal)}</td></tr>`+
        `<tr><td style="padding:4px 8px;border-bottom:1px solid #e5e7eb">Total Repayable</td><td style="padding:4px 8px;border-bottom:1px solid #e5e7eb">${rupee(n.totalRepayable)}</td></tr>`+
        `<tr><td style="padding:4px 8px;border-bottom:1px solid #e5e7eb">Total Paid (${n.receiptsCount} receipt${n.receiptsCount===1?'':'s'})</td><td style="padding:4px 8px;border-bottom:1px solid #e5e7eb">${rupee(n.totalPaid)}</td></tr>`+
        `<tr style="background:#fff7ed"><td style="padding:5px 8px;font-weight:700;color:#dc2626">Arrears (Overdue)</td><td style="padding:5px 8px;font-weight:700;color:#dc2626">${rupee(n.arrears)}</td></tr>`+
        `<tr style="background:#fff7ed"><td style="padding:5px 8px;color:#b45309">Penalty (3% × ${n.missedEMIsCount} missed ${n.frequency==='Daily'?'day':'month'}${n.missedEMIsCount===1?'':'s'})</td><td style="padding:5px 8px;color:#b45309">${rupee(n.penalty)}</td></tr>`+
        `<tr style="background:#fee2e2"><td style="padding:6px 8px;font-weight:800;font-size:11px">Total Amount Due</td><td style="padding:6px 8px;font-weight:800;font-size:12px;color:#991b1b">${rupee(n.totalDue)}</td></tr>`+
      `</table>`+
      // Repayment history
      (n.receipts&&n.receipts.length?
        `<div style="font-size:10px;font-weight:700;margin-bottom:4px">Payment History</div>`+
        `<table style="width:100%;border-collapse:collapse;font-size:9px;margin-bottom:14px">`+
          `<thead><tr style="background:#f3f4f6"><th style="padding:3px 6px;text-align:left">#</th><th style="padding:3px 6px;text-align:left">Date</th><th style="padding:3px 6px;text-align:right">Amount</th><th style="padding:3px 6px;text-align:left">Mode</th></tr></thead>`+
          `<tbody>${receiptRows}</tbody>`+
        `</table>`
      :'')+
      // Action required
      `<div style="background:#fff1f2;border:1px solid #fecaca;border-radius:4px;padding:10px 14px;font-size:10px;margin-bottom:16px">`+
        (noticeType===3?
          `<b style="color:#991b1b">FINAL NOTICE:</b> Failure to pay the outstanding amount of <b>${rupee(n.totalDue)}</b> within <b>7 days</b> of this notice will result in legal proceedings being initiated against you under applicable laws.`
        :noticeType===2?
          `<b style="color:#b45309">SECOND NOTICE:</b> You are once again requested to clear the outstanding amount of <b>${rupee(n.totalDue)}</b> immediately. Non-payment may lead to a Final Notice and legal action.`
        :
          `<b style="color:#dc2626">NOTICE:</b> Please clear the outstanding amount of <b>${rupee(n.totalDue)}</b> at the earliest. Continued default will attract further penalties and notices.`
        )+
      `</div>`+
      // Signatory
      `<div style="display:flex;justify-content:space-between;margin-top:32px;font-size:10px">`+
        `<div><div style="border-top:1px solid #333;width:160px;margin-bottom:4px"></div>Member's Signature</div>`+
        `<div style="text-align:right">`+
          `<div style="border-top:1px solid #333;width:160px;margin-left:auto;margin-bottom:4px"></div>`+
          `Authorised Signatory<br/><b>${esc(BANK)}</b>`+
        `</div>`+
      `</div>`+
      // Footer
      `<div style="margin-top:14px;border-top:1px solid #e5e7eb;padding-top:6px;font-size:8px;color:#9ca3af;text-align:center">`+
        `Generated on ${now} · ${esc(BANK)} · Branch: ${esc(n.branch)}`+
      `</div>`;
    printDoc(body,'@page{size:A4;margin:1.5cm}*{box-sizing:border-box;font-family:Arial,sans-serif}body{margin:0;font-size:10px}td,th{font-size:10px}','');
  }catch(err){showToast('Error: '+err.message,'err');}
}


/* ══ FOIR CALCULATOR ════════════════════════════════════════ */
function initFOIR(){ calcFOIR(); }
function clampCibil(){
  const el=$('foir_cibil');if(!el||!el.value)return;
  const v=Number(el.value);
  if(v>900){el.value='900';}
  else if(v<300&&v>0){el.value='300';}
  calcFOIR();
}
function fmtCurrencyInput(el){
  const raw=String(el.value).replace(/[^0-9]/g,'');
  if(!raw){el.value='';el.dataset.raw='';return;}
  el.dataset.raw=raw;
  el.value=Number(raw).toLocaleString('en-IN');
}
function getCurrencyVal(id){
  const el=$(id);if(!el)return 0;
  return Number((el.dataset&&el.dataset.raw?el.dataset.raw:el.value||'0').replace(/[^0-9.]/g,''))||0;
}
function statBox(label,val,color){
  return '<div style="background:white;border:1px solid #e5e7eb;border-top:3px solid '+color+';border-radius:8px;padding:12px;text-align:center">'+
    '<div style="font-size:10px;color:#6b7280;font-weight:600;text-transform:uppercase;margin-bottom:4px">'+label+'</div>'+
    '<div style="font-size:20px;font-weight:700;color:'+color+'">'+val+'</div></div>';
}
function detailRow(label,val,style){
  return '<div style="display:flex;justify-content:space-between;padding:3px 0;font-size:11px">'+
    '<span style="color:#6b7280">'+label+'</span>'+
    '<span style="'+(style||'')+'">'+val+'</span></div>';
}
function calcFOIR(){
  const cibil  =Number($('foir_cibil')?.value||0);
  const income =getCurrencyVal('foir_income');
  const existing=getCurrencyVal('foir_existing');
  const loanAmt=getCurrencyVal('foir_loan');
  const rate   =Number($('foir_rate')?.value||0);
  const tenureYr=Number($('foir_tenure')?.value||0);
  const method =$('foir_method')?.value||'flat';
  const resEl  =$('foir_result');
  if(!income||!loanAmt||!rate||!tenureYr){
    if(resEl)resEl.innerHTML='<p style="color:#6b7280;font-size:13px;text-align:center;padding:20px">Fill in all fields to see results.</p>';
    return;
  }
  let newEMI,totalInterest,totalPayable;
  if(method==='reducing'){
    const mrate=rate/100/12;const N=Math.round(tenureYr*12);
    newEMI=mrate===0?loanAmt/N:loanAmt*mrate*Math.pow(1+mrate,N)/(Math.pow(1+mrate,N)-1);
    newEMI=Math.round(newEMI);totalPayable=newEMI*N;totalInterest=totalPayable-loanAmt;
  } else {
    totalInterest=loanAmt*(rate/100)*tenureYr;totalPayable=loanAmt+totalInterest;
    newEMI=Math.round(totalPayable/(tenureYr*12));
  }
  const totalObligation=existing+newEMI;
  const foir=(totalObligation/income)*100;
  let verdict,color,bg,icon;
  if(cibil>=700&&foir<=50){verdict='APPROVED';color='#16a34a';bg='#f0fdf4';icon='✓';}
  else if(cibil>=650&&cibil<=699&&foir<=50){verdict='REVIEW REQUIRED';color='#d97706';bg='#fffbeb';icon='⚠';}
  else{verdict='REJECTED';color='#dc2626';bg='#fef2f2';icon='✕';}
  const reasons=[];
  if(cibil>0&&cibil<650)reasons.push('CIBIL below 650');
  if(foir>50)reasons.push('FOIR '+foir.toFixed(1)+'% > 50%');
  if(resEl)resEl.innerHTML=
    `<div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:12px;margin-bottom:16px">`+
      statBox('New Monthly EMI',rupee(newEMI),'#1d4ed8')+
      statBox('FOIR',foir.toFixed(1)+'%',foir>50?'#dc2626':foir>40?'#d97706':'#16a34a')+
      statBox('Total Payable',rupee(Math.round(totalPayable)),'#374151')+
    `</div>`+
    `<div style="background:${bg};border:2px solid ${color};border-radius:10px;padding:16px;text-align:center;margin-bottom:14px">`+
      `<div style="font-size:28px;font-weight:900;color:${color}">${icon} ${verdict}</div>`+
      (reasons.length?`<div style="font-size:12px;color:${color};margin-top:6px">${reasons.join(' · ')}</div>`:'')+
    `</div>`+
    `<div style="font-size:11px;background:#f9fafb;border-radius:8px;padding:12px">`+
      `<div style="font-weight:700;margin-bottom:6px;font-size:12px">Breakdown</div>`+
      detailRow('Loan Amount',rupee(loanAmt))+
      detailRow('Method',method==='reducing'?'Reducing (Cut)':'Flat Rate')+
      detailRow('Rate',rate+'% p.a.')+
      detailRow('Tenure',tenureYr+' yr ('+Math.round(tenureYr*12)+' mo)')+
      detailRow('Total Interest',rupee(Math.round(totalInterest)))+
      detailRow('Total Payable',rupee(Math.round(totalPayable)))+
      `<div style="border-top:1px solid #e5e7eb;margin:6px 0"></div>`+
      detailRow('Net Monthly Income',rupee(income))+
      detailRow('Existing EMIs',rupee(existing))+
      detailRow('New EMI',rupee(newEMI))+
      detailRow('Total Obligations',rupee(Math.round(totalObligation)))+
      detailRow('FOIR',foir.toFixed(2)+'%','font-weight:700;color:'+(foir>50?'#dc2626':'#16a34a'))+
      `<div style="border-top:1px solid #e5e7eb;margin:6px 0"></div>`+
      detailRow('CIBIL',String(cibil),'color:'+(cibil>=700?'#16a34a':cibil>=650?'#d97706':'#dc2626')+';font-weight:700')+
    `</div>`;
}
let foirEnquiries=[];
function loadFoirEnquiries(){try{foirEnquiries=JSON.parse(localStorage.getItem('foirEnquiries')||'[]');}catch(e){foirEnquiries=[];}}
function saveFoirEnquiries(){localStorage.setItem('foirEnquiries',JSON.stringify(foirEnquiries));}
function submitFOIR(){
  const name=($('foir_name')?.value||'').trim();
  const cibil=Number($('foir_cibil')?.value||0);
  const income=getCurrencyVal('foir_income');
  const existing=getCurrencyVal('foir_existing');
  const loanAmt=getCurrencyVal('foir_loan');
  const rate=Number($('foir_rate')?.value||0);
  const tenureYr=Number($('foir_tenure')?.value||0);
  const method=$('foir_method')?.value||'flat';
  if(!name){showToast('Enter applicant name','err');$('foir_name')?.focus();return;}
  if(!cibil){showToast('Enter CIBIL Score','err');$('foir_cibil')?.focus();return;}
  if(!income||!loanAmt||!rate||!tenureYr){showToast('Fill all fields','err');return;}
  let newEMI,totalInterest,totalPayable;
  if(method==='reducing'){
    const mrate=rate/100/12;const N=Math.round(tenureYr*12);
    newEMI=mrate===0?loanAmt/N:Math.round(loanAmt*mrate*Math.pow(1+mrate,N)/(Math.pow(1+mrate,N)-1));
    totalPayable=newEMI*N;totalInterest=totalPayable-loanAmt;
  } else {
    totalInterest=loanAmt*(rate/100)*tenureYr;
    totalPayable=loanAmt+totalInterest;
    newEMI=Math.round(totalPayable/(tenureYr*12));
  }
  const foir=Math.round((existing+newEMI)/income*10000)/100;
  const verdict=cibil>=700&&foir<=50?'APPROVED':cibil>=650&&cibil<=699&&foir<=50?'REVIEW REQUIRED':'REJECTED';
  loadFoirEnquiries();
  const seq=String(foirEnquiries.length+1).padStart(3,'0');
  const yr=new Date().getFullYear().toString().slice(-2);
  const code='ENQ-'+yr+'-'+seq;
  foirEnquiries.unshift({code,name,cibil,income,existing,loanAmt,rate,tenureYr,method,
    newEMI:Math.round(newEMI),totalInterest:Math.round(totalInterest),
    totalPayable:Math.round(totalPayable),foir,verdict,
    date:new Date().toLocaleDateString('en-IN',{day:'2-digit',month:'short',year:'numeric',timeZone:'Asia/Kolkata'})});
  saveFoirEnquiries();
  showToast('Saved — Code: '+code,'ok');
  foirClear();
  renderFoirList();
}
function renderFoirList(){
  loadFoirEnquiries();
  const el=$('foir_list');if(!el)return;
  if(!foirEnquiries.length){el.innerHTML='<p style="color:#6b7280;font-size:13px;text-align:center;padding:20px">No enquiries yet.</p>';return;}
  let h='<table style="table-layout:fixed;width:100%"><colgroup>'
    +'<col style="width:100px"><col style="min-width:100px"><col style="width:60px">'
    +'<col style="width:80px"><col style="width:80px"><col style="width:70px"><col style="width:75px"><col style="width:80px"></colgroup>'
    +'<thead><tr><th>Code</th><th>Name</th><th>CIBIL</th><th class="num">Loan</th><th class="num">EMI</th><th class="num">FOIR</th><th>Verdict</th><th></th></tr></thead><tbody>';
  foirEnquiries.forEach((e,i)=>{
    const vc=e.verdict==='APPROVED'?'#16a34a':e.verdict==='REVIEW REQUIRED'?'#d97706':'#dc2626';
    h+=`<tr><td style="font-weight:700;font-size:11px;white-space:nowrap">${esc(e.code)}</td>`+
      `<td style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px">${esc(e.name)}</td>`+
      `<td style="font-size:11px;color:${e.cibil>=700?'#16a34a':e.cibil>=650?'#d97706':'#dc2626'};font-weight:600">${e.cibil}</td>`+
      `<td class="num" style="font-size:11px">${rupee(e.loanAmt)}</td>`+
      `<td class="num" style="font-size:11px">${rupee(e.newEMI)}</td>`+
      `<td class="num" style="font-size:11px;color:${vc};font-weight:700">${e.foir}%</td>`+
      `<td style="color:${vc};font-size:10px;font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(e.verdict)}</td>`+
      `<td><div style="display:flex;flex-direction:column;gap:2px">`+
        `<button class="ghost" style="font-size:10px;padding:1px 5px" onclick="editFoirEnquiry(${i})">Edit</button>`+
        `<button class="ghost" style="font-size:10px;padding:1px 5px" onclick="printFoirEnquiry(${i})">Print</button>`+
        `<button class="ghost" style="font-size:10px;padding:1px 5px;color:#dc2626" onclick="deleteFoirEnquiry(${i})">Delete</button>`+
        `<button class="ghost" style="font-size:10px;padding:1px 5px;color:#1d4ed8;font-weight:600" onclick="useFOIRForLoan('${esc(e.code||'')}')" title="Use this code in the Loan form">→ Loan</button>`+
      `</div></td></tr>`;
  });
  el.innerHTML=h+'</tbody></table>';
}
function editFoirEnquiry(i){
  loadFoirEnquiries();const e=foirEnquiries[i];if(!e)return;
  if($('foir_name'))$('foir_name').value=e.name||'';
  if($('foir_cibil'))$('foir_cibil').value=e.cibil||'';
  if($('foir_income')){$('foir_income').value=(e.income||0).toLocaleString('en-IN');$('foir_income').dataset.raw=String(e.income||0);}
  if($('foir_existing')){$('foir_existing').value=(e.existing||0).toLocaleString('en-IN');$('foir_existing').dataset.raw=String(e.existing||0);}
  if($('foir_loan')){$('foir_loan').value=(e.loanAmt||0).toLocaleString('en-IN');$('foir_loan').dataset.raw=String(e.loanAmt||0);}
  if($('foir_method'))$('foir_method').value=e.method||'flat';
  if($('foir_rate'))$('foir_rate').value=e.rate||'';
  if($('foir_tenure'))$('foir_tenure').value=e.tenureYr||'';
  foirEnquiries.splice(i,1);saveFoirEnquiries();
  calcFOIR();showToast('Editing '+e.code+' — modify and Submit','ok');
}
function deleteFoirEnquiry(i){
  loadFoirEnquiries();if(!confirm('Delete '+foirEnquiries[i]?.code+'?'))return;
  foirEnquiries.splice(i,1);saveFoirEnquiries();renderFoirList();
}
function printFoirEnquiry(i){
  loadFoirEnquiries();const e=foirEnquiries[i];if(!e)return;
  const vc=e.verdict==='APPROVED'?'#16a34a':e.verdict==='REVIEW REQUIRED'?'#d97706':'#dc2626';
  const body=
    `<div style="text-align:center;border-bottom:2px solid #1a3a8f;padding-bottom:12px;margin-bottom:16px">`+
      `<img src="${LOGO_URL}" style="width:56px;height:56px;object-fit:contain" onerror=\"this.style.display=\'none\'\"/>`+
      `<div style="font-size:20px;font-weight:800;color:#1a3a8f;margin-top:6px">${esc(BANK)}</div>`+
      `<div style="font-size:11px;color:#555;letter-spacing:.04em">LOAN ELIGIBILITY — FOIR REPORT</div>`+
    `</div>`+
    `<div style="display:flex;justify-content:space-between;font-size:10px;margin-bottom:14px">`+
      `<span>Enquiry Code: <b>${esc(e.code)}</b></span><span>Date: <b>${esc(e.date)}</b></span>`+
    `</div>`+
    `<table style="width:100%;border-collapse:collapse;font-size:10px;margin-bottom:16px"><tbody>`+
      r10f('Applicant Name',esc(e.name))+r10f('CIBIL Score','<span style="color:'+vc+';font-weight:700">'+e.cibil+'</span>')+
      r10f('Net Monthly Income',rupee(e.income))+r10f('Existing Monthly EMIs',rupee(e.existing))+
      r10f('Loan Amount',rupee(e.loanAmt))+r10f('Method',e.method==='reducing'?'Reducing (Cut)':'Flat Rate')+
      r10f('Rate',e.rate+'% p.a.')+r10f('Tenure',e.tenureYr+' yr ('+Math.round(e.tenureYr*12)+' mo)')+
      r10f('Monthly EMI',rupee(e.newEMI))+r10f('Total Interest',rupee(e.totalInterest))+
      r10f('Total Payable',rupee(e.totalPayable))+r10f('FOIR','<span style="color:'+vc+';font-weight:700">'+e.foir+'%</span>')+
    `</tbody></table>`+
    `<div style="background:${e.verdict==='APPROVED'?'#f0fdf4':e.verdict==='REVIEW REQUIRED'?'#fffbeb':'#fef2f2'};border:2px solid ${vc};border-radius:8px;padding:14px;text-align:center;margin-bottom:20px">`+
      `<div style="font-size:22px;font-weight:900;color:${vc}">${e.verdict==='APPROVED'?'✓':e.verdict==='REVIEW REQUIRED'?'⚠':'✕'} ${esc(e.verdict)}</div>`+
    `</div>`+
    `<div style="display:flex;justify-content:flex-end;margin-top:20px">`+
      `<div style="text-align:center"><div style="border-top:1px solid #333;width:170px;margin-bottom:4px"></div>`+
      `<div style="font-size:10px">Authorised Signatory<br/><b>${esc(BANK)}</b></div></div>`+
    `</div>`;
  printDoc(body,'@page{size:A4;margin:1.5cm}*{box-sizing:border-box}body{font-family:Arial,sans-serif;font-size:10px;margin:0}','');
}
function r10f(label,val){return `<tr><td style="padding:5px 10px;border:1px solid #e5e7eb;font-weight:600;width:45%;background:#f9fafb">${label}</td><td style="padding:5px 10px;border:1px solid #e5e7eb">${val}</td></tr>`;}
function useFOIRForLoan(code){
  if(!code){showToast('No code','err');return;}
  // Navigate to loans and fill EnquiryCode
  showView('loans');
  setTimeout(()=>{
    const el=$('l_EnquiryCode');
    if(el){el.value=code;showToast('Enquiry code '+code+' set for new loan','ok');}
    else showToast('Open Add Loan form first','err');
  },200);
}
function foirClear(){
  ['foir_cibil','foir_income','foir_existing','foir_loan','foir_rate','foir_tenure'].forEach(id=>{const el=$(id);if(el)el.value='';});
  const r=$('foir_result');if(r)r.innerHTML='<p style="color:#6b7280;font-size:13px;text-align:center;padding:20px">Fill in all fields to see results.</p>';
}


/* ── LOAN APPROVAL LETTER ──────────────────────────────────── */
let lastLoanDetailId=null; // track which loan detail is open

async function printLoanApproval(loanId){
  if(!loanId){showToast('Open a loan detail first','err');return;}
  try{
    // Get full loan details
    const l=await api('loan_get_full',{loanId});
    // Get schedule summary
    const schRes=await api('loan_schedule',{loanId}).catch(()=>null);
    const s=(schRes&&schRes.result&&schRes.result.summary)?schRes.result.summary:{};
    const now=new Date().toLocaleDateString('en-IN',{day:'2-digit',month:'long',year:'numeric',timeZone:'Asia/Kolkata'});
    // Compute end date from first EMI + (tenure-1) periods
    let endDate='—';
    try{
      const firstEmiRaw=l.first_emi_date||l.FirstEMIDate||l.disbursement_date;
      if(firstEmiRaw){
        const firstEmi=new Date(firstEmiRaw);
        const freq=(l.frequency||l.Frequency||'Monthly').toLowerCase();
        const tenure=Number(s.effTenure||s.nominalTenure||l.tenure_months||l.TenureMonths||12);
        if(freq==='daily') firstEmi.setDate(firstEmi.getDate()+tenure-1);
        else firstEmi.setMonth(firstEmi.getMonth()+tenure-1);
        endDate=firstEmi.toLocaleDateString('en-IN',{day:'2-digit',month:'short',year:'numeric'});
      }
    }catch(e){}
    const lId=l.loan_id||l.LoanID||loanId;
    const borrower=l.borrower||l.Borrower||'';
    const memberId=l.member_id||l.MemberID||'—';
    const loanType=l.loan_type||l.LoanType||'—';
    const method=l.method||l.Method||'Flat';
    const freq=l.frequency||l.Frequency||'Monthly';
    const rateAnnual=((l.rate_annual||l.RateAnnual||0)*100).toFixed(2);
    const tenure=l.tenure_months||l.TenureMonths||'—';
    const sanctionDate=fmtIN(l.sanction_date||l.SanctionDate);
    const disbDate=fmtIN(l.disbursement_date||l.DisbursementDate);
    const firstEmiDate=fmtIN(l.first_emi_date||l.FirstEMIDate);
    const principal=l.amount||l.Amount||0;
    const effEMI=s.effEMI||s.baseEMI||0;
    const totalRep=s.totalRepayable||0;
    const g1=l.g1_name||l.G1Name;
    const g2=l.g2_name||l.G2Name;
    const body=
      // Header
      `<div style="text-align:center;border-bottom:3px double #1a3a8f;padding-bottom:14px;margin-bottom:18px">`+
        `<img src="${LOGO_URL}" style="width:64px;height:64px;object-fit:contain" onerror=\"this.style.display=\'none\'\"/>`+
        `<div style="font-size:22px;font-weight:800;color:#1a3a8f;margin-top:6px">${esc(BANK)}</div>`+
        `<div style="font-size:11px;color:#555;margin-top:2px;letter-spacing:.06em;text-transform:uppercase">Loan Sanction Letter</div>`+
      `</div>`+
      // Ref + Date
      `<div style="display:flex;justify-content:space-between;font-size:10px;margin-bottom:14px">`+
        `<span>Loan A/c: <b>${esc(lId)}</b></span>`+
        `<span>Date: <b>${esc(sanctionDate)}</b></span>`+
      `</div>`+
      // Salutation
      `<div style="font-size:11px;margin-bottom:14px;line-height:1.7">`+
        `Dear <b>${esc(borrower)}</b>,<br/><br/>`+
        `We are pleased to inform you that your loan application has been sanctioned by <b>${esc(BANK)}</b>. `+
        `The details of the sanctioned loan are as follows:`+
      `</div>`+
      // Details table
      `<table style="width:100%;border-collapse:collapse;font-size:10px;margin-bottom:16px"><tbody>`+
        rw('Member ID',          memberId)+
        rw('Member Name',        borrower)+
        rw('Loan Account No.',   lId)+
        rw('Loan Type',          loanType)+
        rw('Sanction Date',      sanctionDate)+
        rw('Disbursement Date',  disbDate)+
        rw('Principal Amount',   rupee(principal))+
        rw('Interest Rate',      rateAnnual+'% per annum ('+method+' Rate)')+
        rw('Tenure',             tenure+' months')+
        rw('Repayment Frequency',freq)+
        rw('Period EMI',         rupee(effEMI))+
        rw('First EMI Date',     firstEmiDate)+
        rw('Last EMI Date',      endDate)+
        rw('Total Repayable',    rupee(totalRep))+
        (g1?rw('Guarantor 1', esc(g1)+(l.g1_member_id||l.G1MemberID?' — '+(l.g1_member_id||l.G1MemberID):'')):'')+
        (g2?rw('Guarantor 2', esc(g2)+(l.g2_member_id||l.G2MemberID?' — '+(l.g2_member_id||l.G2MemberID):'')):'')+
      `</tbody></table>`+
      // Terms
      `<div style="font-size:10px;line-height:1.7;margin-bottom:22px">`+
        `Please note that this loan is subject to the rules and bye-laws of <b>${esc(BANK)}</b>. `+
        `Kindly ensure timely repayment as per the above schedule to avoid penalty interest. `+
        `This is a computer-generated document and serves as official confirmation of loan sanction.`+
      `</div>`+
      // Signatory (right-aligned, no member signature)
      `<div style="display:flex;justify-content:flex-end">`+
        `<div style="text-align:center">`+
          `<div style="border-top:1px solid #111;width:190px;margin-bottom:5px"></div>`+
          `<div style="font-size:10px;font-weight:600">Authorised Signatory</div>`+
          `<div style="font-size:10px;color:#555">${esc(BANK)}</div>`+
        `</div>`+
      `</div>`+
      // Footer
      `<div style="margin-top:18px;border-top:1px solid #e5e7eb;padding-top:6px;font-size:8px;color:#9ca3af;text-align:center">`+
        `${esc(BANK)} · ${now}`+
      `</div>`;
    printDoc(body,'@page{size:A4;margin:1.5cm}*{box-sizing:border-box}body{font-family:Arial,sans-serif;font-size:10px;margin:0}','');
  }catch(err){showToast('Error generating letter: '+err.message,'err');}
}
function rw(label,val){
  return `<tr><td style="padding:6px 10px;border:1px solid #e5e7eb;font-weight:600;width:44%;background:#f9fafb;font-size:10px">${esc(String(label))}</td><td style="padding:6px 10px;border:1px solid #e5e7eb;font-size:10px">${val}</td></tr>`;
}
function fmtIN(d){
  if(!d)return '—';
  try{return new Date(d).toLocaleDateString('en-IN',{day:'2-digit',month:'short',year:'numeric'});}
  catch(e){return String(d);}
}


/* ══ MEMBERS PORTAL ADMIN ═══════════════════════════════════ */
async function viewMemberActivity(memberId, name){
  openModal('Activity Log — '+name+' ('+memberId+')',
    '<div id="mpa_activity_content"><p class="msg">Loading…</p></div>');
  try{
    const res=await api('member_activity_log',{memberId});
    const logs=res.logs||[];
    if(!logs.length){
      $('mpa_activity_content').innerHTML='<div style="padding:16px;text-align:center"><p style="color:#9ca3af">No activity recorded yet.</p></div>';
      return;
    }
    let h='<div style="overflow-x:auto"><table style="width:100%;border-collapse:collapse;font-size:12px"><thead><tr style="background:#f3f4f6"><th style="padding:6px 8px;white-space:nowrap">Date/Time (IST)</th><th style="padding:6px 8px">Activity</th><th style="padding:6px 8px">Detail</th><th style="padding:6px 8px">By</th></tr></thead><tbody>';
    logs.forEach(function(l){
      const dt=fmtActivityTime(l.performed_at);
      h+='<tr style="border-bottom:1px solid #f3f4f6"><td style="padding:6px 8px;white-space:nowrap;font-size:11px">'+esc(dt)+'</td><td style="padding:6px 8px;font-weight:500">'+esc(l.action||'')+'</td><td style="padding:6px 8px;color:#6b7280;font-size:11px">'+esc(l.detail||'')+'</td><td style="padding:6px 8px;font-size:11px;color:#6b7280">'+esc(l.user_name||'')+'</td></tr>';
    });
    $('mpa_activity_content').innerHTML=h+'</tbody></table></div>';
  }catch(err){$('mpa_activity_content').innerHTML='<p class="err">'+esc(err.message)+'</p>';}
}
function mpaDisableBtn(r){
  const mid=esc(r['Member ID']),nm=esc(r['Name']),st=r['Portal Access'];
  if(st==='Active') return '<button class="ghost" style="font-size:10px;padding:2px 8px;color:#dc2626" data-mpd="'+mid+'" data-mpn="'+nm+'" data-mpdis="true" onclick="toggleMemberDisable(this.dataset.mpd,this.dataset.mpn,true)">Disable</button>';
  if(st==='Disabled') return '<button class="ghost" style="font-size:10px;padding:2px 8px;color:#16a34a;font-weight:700" data-mpd="'+mid+'" data-mpn="'+nm+'" onclick="toggleMemberDisable(this.dataset.mpd,this.dataset.mpn,false)">Enable</button>';
  return '';
}
async function loadMemberPortalAdmin(){
  const el=$('mpa_list');if(!el)return;
  el.innerHTML='<p class="msg">Loading…</p>';
  try{
    const{rows}=await api('member_portal_list');
    if(!rows||!rows.length){el.innerHTML='<p class="msg">No members found.</p>';return;}
    let h='<table><thead><tr><th>Member ID</th><th>Name</th><th>Branch</th><th>Status</th><th>Last Login</th><th>Activity</th><th></th></tr></thead><tbody>';
    rows.forEach(r=>{
      const statusColor=r['Portal Access']==='Active'?'#16a34a':r['Portal Access']==='Disabled'?'#dc2626':'#9ca3af';
      h+=`<tr>`+
        `<td style="font-weight:600">${esc(r['Member ID'])}</td>`+
        `<td>${esc(r['Name'])}</td>`+
        `<td style="font-size:11px">${esc(r['Branch'])}</td>`+
        `<td><span style="color:${statusColor};font-weight:600;font-size:12px">${esc(r['Portal Access'])}</span>${r['Status Detail']?'<br><span style="font-size:10px;color:#d97706">'+esc(r['Status Detail'])+'</span>':''}</td>`+
        `<td style="font-size:11px;color:#374151">${esc(r['Last Login']||'—')}</td>`+
        `<td style="font-size:11px"><button class="ghost" style="font-size:10px;padding:1px 6px" onclick="viewMemberActivity('${esc(r['Member ID'])}','${esc(r['Name'])}')">View Log</button></td>`+
        `<td><div style="display:flex;flex-direction:column;gap:2px">`+
          `<button class="ghost" style="font-size:10px;padding:2px 8px" onclick="viewMemberPortal('${esc(r['Member ID'])}')">View</button>`+
          `<button class="ghost" style="font-size:10px;padding:2px 8px;color:#1d4ed8" onclick="setMemberPassword('${esc(r['Member ID'])}','${esc(r['Name'])}')">Set PW</button>`+
          `${mpaDisableBtn(r)}`+
        `</div></td></tr>`;
    });
    el.innerHTML=h+'</tbody></table>';
  }catch(err){el.innerHTML=`<p class="err">${err.message}</p>`;}
}

function copyBatchId(btn){var b=btn.dataset.bid;if(b&&navigator.clipboard)navigator.clipboard.writeText(b).then(()=>showToast("Batch ID copied",true));}
function copyMpwResult(){var p=document.getElementById("mpw_result");if(p&&navigator.clipboard)navigator.clipboard.writeText(p.textContent).then(()=>showToast("Copied!",true));}

function cTD(btn){confirmToggleDisable(btn.dataset.mid,btn.dataset.nm,btn.dataset.dis==='true');}
function toggleMemberDisable(memberId, name, disable){
  const title=disable?'Disable Portal Access':'Re-enable Portal Access';
  const color=disable?'#dc2626':'#16a34a';
  const icon=disable?'🔒':'🔓';
  const msg=disable
    ?'Member <b>'+esc(name)+'</b> ('+esc(memberId)+') will no longer be able to log in to the member portal.'
    :'Member <b>'+esc(name)+'</b> ('+esc(memberId)+') will be re-enabled. Admin must set a new password before they can log in.';
  openModal(title,
    '<div style="padding:8px 0">'+
    '<div style="text-align:center;font-size:36px;margin-bottom:12px">'+icon+'</div>'+
    '<p style="font-size:14px;color:#374151;margin-bottom:20px;text-align:center">'+msg+'</p>'+
    '<div style="display:flex;gap:10px;justify-content:flex-end">'+
      '<button class="ghost" onclick="closeModal()">Cancel</button>'+
      '<button class="primary" id="confirm_dis_btn" style="background:'+color+'" '+
        'data-mid="'+esc(memberId)+'" data-nm="'+esc(name)+'" data-dis="'+disable+'" '+
        'onclick="cTD(this)">'+
        (disable?'Yes, Disable':'Yes, Enable')+
      '</button>'+
    '</div></div>'
  );
}
async function confirmToggleDisable(memberId, name, disable){
  try{
    await api('member_disable',{memberId, disable});
    showToast('Portal '+(disable?'disabled':'re-enabled')+' for '+name,'ok');
    closeModal();
    loadMemberPortalAdmin();
  }catch(err){showToast('Error: '+err.message,'err');}
}
function mpwToggle(){var e=document.getElementById("mpw_input");if(e)e.type=e.type==="password"?"text":"password";}
function setMemberPassword(memberId, name){
  openModal('Set Portal Password — '+name,
    '<div style="padding:6px 0">'+
    '<p style="font-size:13px;color:#374151;margin-bottom:12px">Set a login password for <b>'+esc(name)+'</b> (<b>'+esc(memberId)+'</b>).</p>'+
    '<label style="font-size:12px;font-weight:600;display:block;margin-bottom:4px">New Password</label>'+
    '<div style="position:relative;margin-bottom:8px">'+
      '<input type="password" id="mpw_input" class="form-control" placeholder="Min 6 characters" style="padding-right:44px" />'+
      '<button type="button" onclick="mpwToggle()" style="position:absolute;right:10px;top:50%;transform:translateY(-50%);background:none;border:none;cursor:pointer;color:#94a3b8;font-size:16px">👁</button>'+

    '</div>'+
    '<p style="font-size:11px;color:#9ca3af;margin-bottom:16px">Leave blank to auto-generate a secure password.</p>'+
    '<div id="mpw_err" style="background:#fee2e2;color:#dc2626;border-radius:8px;padding:8px 12px;font-size:12px;margin-bottom:12px;display:none"></div>'+
    '<div style="display:flex;gap:8px;justify-content:flex-end">'+
      '<button class="ghost" onclick="closeModal()">Cancel</button>'+
      '<button class="primary" id="mpw_confirm_btn" data-mid="'+esc(memberId)+'" data-nm="'+esc(name)+'" onclick="confirmSetPassword(this.dataset.mid,this.dataset.nm)">Set Password</button>'+
    '</div></div>'
  );
  setTimeout(()=>{const el=document.getElementById('mpw_input');if(el)el.focus();},100);
}
async function confirmSetPassword(memberId, name){
  const inp=document.getElementById('mpw_input');
  const errEl=document.getElementById('mpw_err');
  const pw=inp?inp.value.trim():'';
  if(pw&&pw.length<6){if(errEl){errEl.textContent='Password must be at least 6 characters.';errEl.style.display='block';}return;}
  if(errEl) errEl.style.display='none';
  try{
    const res=await api('member_admin_reset',{memberId,newPassword:pw||null});
    closeModal();
    const generatedPw=res.newPassword;
    openModal('Password Set',
      '<div style="text-align:center;padding:8px 0">'+
      '<div style="font-size:40px;margin-bottom:10px">✅</div>'+
      '<p style="font-size:13px;color:#374151;margin-bottom:12px">Password for <b>'+esc(name)+'</b> has been set.</p>'+
      '<div style="background:#f0fdf4;border:2px solid #16a34a;border-radius:10px;padding:14px;margin-bottom:12px">'+
        '<div style="font-size:11px;color:#6b7280;margin-bottom:4px">Share with member:</div>'+
        '<div style="font-size:24px;font-weight:800;color:#0f172a;letter-spacing:.08em" id="mpw_result">'+esc(generatedPw)+'</div>'+
      '</div>'+
      '<button class="ghost" style="font-size:11px;padding:6px 16px;margin-bottom:8px" onclick="copyMpwResult()">📋 Copy Password</button>'+
      '<p style="font-size:11px;color:#9ca3af;margin-bottom:14px">Member can change it after logging in.</p>'+
      '<button class="primary" onclick="closeModal()">Done</button>'+
      '</div>'
    );
    loadMemberPortalAdmin();
  }catch(err){
    if(errEl){errEl.textContent=err.message;errEl.style.display='block';}
    else showToast('Error: '+err.message,'err');
  }
}

async function resetMemberPassword(memberId, name){
  const newPw=prompt(`Reset password for ${name} (${memberId}).

Enter new password (leave blank to auto-generate):`);
  if(newPw===null) return;
  try{
    const res=await api('member_admin_reset',{memberId,newPassword:newPw||null});
    showToast(`Password reset. New password: ${res.newPassword}`,'ok');
    navigator.clipboard&&navigator.clipboard.writeText(res.newPassword);
    loadMemberPortalAdmin();
  }catch(err){showToast('Error: '+err.message,'err');}
}

async function viewMemberPortal(memberId){
  openModal('Member Portal — '+memberId,
    '<div id="mpa_view_content"><p class="msg">Loading…</p></div>');
  try{
    const res=await api('member_portal_data',{memberId,adminOverride:true,password:''});
    const pd=res;
    pd.loans=pd.loans||[];pd.savings=pd.savings||[];pd.deposits=pd.deposits||[];
    const m=pd.member||{};
    const loanBal=(pd.loans).reduce((a,l)=>a+Number(l.balance||0),0);
    const arrears=(pd.loans).reduce((a,l)=>a+Number(l.arrears||0),0);
    let h=`<div style="font-size:13px;line-height:1.8">
      <b>${esc(m.full_name||'')} (${esc(m.member_id||'')})</b> · ${esc(m.branch||'')} · ${esc(m.phone||'')}<br>
      Loans: ${pd.loans.length} · Balance: ${rupee(loanBal)} · Arrears: <span style="color:${arrears>0?'#dc2626':'#16a34a'}">${rupee(arrears)}</span><br>
      Savings: ${pd.savings.length} acct(s) · FDs: ${pd.deposits.length}<br>
      Portal password: <b>${res.hasPassword?'Set (since '+( res.passwordSetAt?new Date(res.passwordSetAt).toLocaleDateString('en-IN'):'')+')':'Not set yet'}</b>
    </div>
    <div style="margin-top:14px"><b style="font-size:12px">Active Loans:</b></div>`;
    (pd.loans).filter(l=>l.status!=='Closed').forEach(l=>{
      h+=`<div style="background:#f9fafb;border:1px solid #e5e7eb;border-radius:8px;padding:10px;margin-top:8px;font-size:12px">
        <b>${esc(l.loanId)}</b> · ${rupee(l.amount)} · Balance: ${rupee(l.balance)} · Arrears: <span style="color:#dc2626">${rupee(l.arrears)}</span><br>
        EMI: ${rupee(l.effEMI)} · Next due: ${esc(l.nextDue||'—')} · Receipts: ${(l.receipts||[]).length}
      </div>`;
    });
    if(!pd.loans.filter(l=>l.status!=='Closed').length) h+='<p style="color:#9ca3af;font-size:12px;margin-top:8px">No active loans.</p>';
    $('mpa_view_content').innerHTML=h;
  }catch(err){$('mpa_view_content').innerHTML=`<p class="err">${err.message}</p>`;}
}


/* ── FD CERTIFICATE ─────────────────────────────────────────── */
async function printFDCertificate(depositId){
  try{
    // Find deposit in allDeposits cache
    const dep=(allDeposits||[]).find(d=>(d['Deposit ID']||d.DepositID||d.deposit_id||'').toString()===depositId.toString());
    if(!dep){showToast('Deposit not found — refresh the list first','err');return;}
    // Get member details
    const mid=dep['Member ID']||dep.MemberID||dep.member_id||'';
    let memName=dep.Depositor||dep.depositor||'';
    let memBranch=dep.Branch||dep.branch||'';
    if(mid){
      try{
        const mr=await api('reg_get',{key:'deposits',id:depositId});
        if(mr&&mr.fields){
          memName=mr.fields.Depositor||memName;
          memBranch=mr.fields.Branch||memBranch;
        }
      }catch(e){}
    }
    // Read fields — display fields + _ prefixed hidden fields
    const amount    = Number(dep.Amount||0);
    const ratePct   = Number(dep['Rate (%)']||0);
    const tenure    = Number(dep['Tenure (mo)']||12);
    const startDate = dep['_Start Date']||dep['Start Date']||'';
    const memberId2 = dep['Member ID']||'';
    const matValue  = Number(dep['Maturity Value']||0);
    const matDateStr= dep['Maturity Date']||'';
    const startFmt  = startDate ? new Date(startDate).toLocaleDateString('en-IN',{day:'2-digit',month:'long',year:'numeric'}) : '—';
    // Issue date = date of deposit (not today)
    const issueDate = startFmt;
    const certNo    = 'FDC-'+depositId;
    const body=
      // Header
      `<div style="text-align:center;border-bottom:3px double #0f2057;padding-bottom:16px;margin-bottom:18px">`+
        `<img src="${LOGO_URL}" style="height:60px;object-fit:contain" onerror=\"this.style.display=\'none\'\"/>`+
        `<div style="font-size:22px;font-weight:800;color:#0f2057;margin-top:8px">${esc(BANK)}</div>`+
        `<div style="font-size:11px;color:#555;margin-top:3px;letter-spacing:.06em;text-transform:uppercase">Fixed Deposit Certificate</div>`+
      `</div>`+
      // Cert no + date
      `<div style="display:flex;justify-content:space-between;font-size:10px;margin-bottom:16px">`+
        `<span>Certificate No: <b>${esc(certNo)}</b></span>`+
        `<span>Issue Date: <b>${issueDate}</b></span>`+
      `</div>`+
      // This certifies
      `<div style="font-size:11px;line-height:1.8;margin-bottom:16px;background:#f0f4ff;border-left:4px solid #0f2057;padding:12px 16px;border-radius:4px">`+
        `This is to certify that the following Fixed Deposit has been accepted by <b>${esc(BANK)}</b>:`+
      `</div>`+
      // Details table
      `<table style="width:100%;border-collapse:collapse;font-size:11px;margin-bottom:20px">`+
        fdRow('Deposit ID',        depositId)+
        fdRow('Member ID',         memberId2||mid||'—')+
        fdRow('Depositor Name',    memName)+
        fdRow('Branch',            memBranch)+
        fdRow('Deposit Amount',    rupee(amount))+
        fdRow('Rate of Interest',  ratePct.toFixed(2)+'% per annum (Simple Interest)')+
        fdRow('Tenure',            tenure+' month'+(tenure===1?'':'s'))+
        fdRow('Date of Deposit',   startFmt)+
        fdRow('Date of Maturity',  matDateStr||'—')+
        `<tr style="background:#0f2057;color:#fff">`+
          `<td style="padding:8px 12px;font-weight:700;font-size:12px">Maturity Amount</td>`+
          `<td style="padding:8px 12px;font-weight:700;font-size:13px">${rupee(matValue)}</td>`+
        `</tr>`+
      `</table>`+
      // Note
      `<div style="font-size:10px;color:#555;line-height:1.7;margin-bottom:24px;padding:10px 14px;border:1px solid #e5e7eb;border-radius:6px">`+
        `<b>Note:</b> This certificate is subject to the rules and bye-laws of ${esc(BANK)}. `+
        `The deposit will be renewed/paid as per the option selected at the time of opening. `+
        `This is a computer-generated certificate.`+
      `</div>`+
      // Signature block
      `<div style="display:flex;justify-content:space-between;margin-top:48px;font-size:10px">`+
        `<div style="text-align:center;width:200px">`+
          `<div style="height:60px;border-bottom:1px solid #333;margin-bottom:5px;display:flex;align-items:flex-end;justify-content:center">`+
            `<span style="color:#bbb;font-size:9px">SEAL</span>`+
          `</div>`+
          `<div>Branch Manager Seal</div>`+
        `</div>`+
        `<div style="text-align:center;width:200px">`+
          `<div style="height:60px;border-bottom:1px solid #333;margin-bottom:5px"></div>`+
          `<div>Authorised Signatory</div>`+
          `<div style="font-weight:700;margin-top:2px">${esc(BANK)}</div>`+
        `</div>`+
      `</div>`+
      // Footer
      `<div style="margin-top:14px;border-top:1px solid #e5e7eb;padding-top:6px;font-size:8px;color:#9ca3af;text-align:center">`+
        `${esc(BANK)} · Fixed Deposit Certificate · Issue Date: ${issueDate}`+
      `</div>`;
    printDoc(body,'@page{size:A4;margin:1.5cm}*{box-sizing:border-box}body{font-family:Arial,sans-serif;font-size:11px;margin:0}','');
  }catch(err){showToast('Error: '+err.message,'err');}
}
function fdRow(label,val){
  return `<tr><td style="padding:7px 12px;border:1px solid #e5e7eb;font-weight:600;width:45%;background:#f9fafb;font-size:10px">${esc(String(label))}</td><td style="padding:7px 12px;border:1px solid #e5e7eb;font-size:11px">${val}</td></tr>`;
}

/* ── MODAL ───────────────────────────────────────────────────── */
function openModal(title,html){$('modal_title').textContent=title||'';$('modal_body').innerHTML=html;$('modal').hidden=false;}
function closeModal(){$('modal').hidden=true;$('modal_body').innerHTML='';}
function driveId(url){const s=String(url||"");const m=s.match(/\/d\/([^/]+)\//)||s.match(/id=([^&]+)/);return m?m[1]:"";}
function showPhoto(url){
  const id=driveId(url);
  const img=id?`https://drive.google.com/thumbnail?id=${id}&sz=w600`:url;
  openModal('Member photo',
    `<img src="${esc(img)}" style="max-width:100%;border-radius:10px" onerror="this.style.display='none';document.getElementById('photo_fallback').style.display='block'"/>`+
    `<p id="photo_fallback" style="display:none">Couldn't load inline. <a href="${esc(url)}" target="_blank">Open in Drive</a></p>`);
}

/* ── MEMBERS ─────────────────────────────────────────────────── */
async function addMember(){
  const btn=$('m_add');if(btn){btn.disabled=true;btn.textContent='Saving…';}
  $('m_msg').textContent='Saving…';
  try{const member={FullName:val('m_FullName'),DOB:val('m_DOB'),Phone:val('m_Phone'),Address:val('m_Address'),
    Aadhaar:val('m_Aadhaar'),PAN:val('m_PAN'),BankName:val('m_BankName'),BankAccount:val('m_BankAccount'),
    IFSC:val('m_IFSC'),Branch:val('m_Branch'),MemberType:val('m_MemberType'),ShareCapitalMember:val('m_ShareCapitalMember'),ShareCapitalCollected:val('m_ShareCapitalCollected')};
    const f=$('m_Photo').files[0];if(f){member.PhotoBase64=await fileToB64(f);member.PhotoMime=f.type;}
    const idp=$('m_IdProof').files[0];if(idp){member.IdProofBase64=await fileToB64(idp);member.IdProofMime=idp.type;member.IdProofName=idp.name;}
    if(editing.type==='member'){
      const newMId=val('m_NewId').trim();
      const mPay={memberId:editing.id,member};
      if(newMId)mPay.newMemberId=newMId;
      const mRes=await api('member_edit',mPay);
      $('m_msg').textContent='Updated '+(mRes.memberId||editing.id);
      clearForm('members');clearEdit();
      showToast('Member updated.','ok');
      await loadList('members_list','m_list','member','member');
      if(currentMemberId)await showMember(mRes.memberId||editing.id);
      return;}
    const{memberId,photoUrl,idProofUrl,warning}=await api('members_add',{member});
    $('m_Photo').value='';if($('m_IdProof'))$('m_IdProof').value='';
    let msg='Member saved — '+memberId;
    if(photoUrl)   msg+=' · Photo uploaded';
    if(idProofUrl) msg+=' · ID Proof uploaded';
    if(warning)    msg+='\n⚠ '+warning;
    $('m_msg').textContent=msg;
    showToast(photoUrl||idProofUrl?'Files uploaded to Google Drive':(warning?'⚠ '+warning:'Member saved'),warning?'warn':'ok');
    clearForm('members');  // clear all fields after save
    loadList('members_list','m_list','member','member');
  }catch(err){$('m_msg').textContent='';alert(err.message);}
  finally{if(btn){btn.disabled=false;btn.textContent=editing.type==='member'?'Update member':'Add member';}}
}
async function uploadMemberFile(memberId,type){
  const fi=type==='photo'?$('mu_Photo_'+memberId):$('mu_IdProof_'+memberId);
  const msgEl=$('mu_msg_'+memberId);
  if(!fi||!fi.files[0]){if(msgEl)msgEl.textContent='Please select a file first.';return;}
  const f=fi.files[0];if(msgEl)msgEl.textContent='Uploading…';
  try{const b64=await fileToB64(f);
    const member=type==='photo'?{PhotoBase64:b64,PhotoMime:f.type}:{IdProofBase64:b64,IdProofMime:f.type,IdProofName:f.name};
    const{photoUrl,idProofUrl,warning}=await api('member_update_files',{memberId,member});
    if(warning&&!photoUrl&&!idProofUrl){if(msgEl)msgEl.textContent='⚠ '+warning;showToast('⚠ '+warning,'warn');}
    else{if(msgEl)msgEl.textContent='Uploaded';showToast('File uploaded','ok');setTimeout(()=>showMember(memberId),800);}
  }catch(err){if(msgEl)msgEl.textContent='⚠ '+err.message;}
}
let currentMemberId=null;
async function showMember(id){
  currentMemberId=id;
  try{const{member}=await api('member_get',{memberId:id});$('m_card').hidden=false;
    window._lastMember=member;
    const pairs=[['Member ID',member.MemberID],['Full Name',member.FullName],['DOB',member.DOB],['Phone',member.Phone],
      ['Address',member.Address],['Aadhaar',member.Aadhaar],['PAN',member.PAN],['Bank Name',member.BankName],
      ['Bank A/C',member.BankAccount],['IFSC',member.IFSC],['Branch',member.Branch],
      ['Member Type',member.MemberType||'Original Member'],['Nominee',member.Nominee||'—'],['Share Capital Member',member.ShareCapitalMember],['Share Capital Collected',rupee(member.ShareCapitalCollected)]];
    let h='<div class="summary">'+pairs.map(([k,v])=>`<div><span>${esc(k)} :</span><b>${esc(v)}</b></div>`).join('')+'</div>';
    h+=`<div style="margin-top:12px">`;
    if(member.PhotoUrl)h+=`<button class="ghost" data-photo="${esc(member.PhotoUrl)}" style="margin-bottom:6px">📷 View current photo</button><br>`;
    h+=`<label style="font-size:12px;color:#5b6472">📷 ${member.PhotoUrl?'Replace':'Upload'} Photo<input type="file" id="mu_Photo_${esc(member.MemberID)}" accept="image/*" style="margin-left:8px"/></label><button class="ghost" style="margin-top:6px" onclick="uploadMemberFile('${esc(member.MemberID)}','photo')">${member.PhotoUrl?'Replace Photo':'Upload Photo'}</button></div>`;
    h+=`<div style="margin-top:8px">`;
    if(member.IdProofUrl)h+=`<a href="${esc(member.IdProofUrl)}" target="_blank" style="display:inline-block;margin-bottom:6px;padding:7px 14px;border-radius:10px;background:#eaf1fb;color:#2c4a7c;text-decoration:none;font-size:13px">📄 View current ID Proof${member.IdProofName?' — '+esc(member.IdProofName):''}</a><br>`;
    h+=`<label style="font-size:12px;color:#5b6472">📄 ${member.IdProofUrl?'Replace':'Upload'} ID Proof<input type="file" id="mu_IdProof_${esc(member.MemberID)}" accept="image/jpeg,image/png,application/pdf" style="margin-left:8px"/></label><button class="ghost" style="margin-top:6px" onclick="uploadMemberFile('${esc(member.MemberID)}','idproof')">${member.IdProofUrl?'Replace ID Proof':'Upload ID Proof'}</button></div>`;
    h+=`<div id="mu_msg_${esc(member.MemberID)}" style="margin-top:8px;font-size:13px;color:#5b6472"></div>`;
    if(member.loans&&member.loans.length){
      h+=`<h3 style="margin:16px 0 8px;font-size:14px;font-weight:700;border-bottom:1px solid var(--border);padding-bottom:4px">Loans</h3>`;
      h+='<table style="table-layout:fixed;width:100%"><colgroup>'+
        '<col style="width:20%"><col style="width:20%"><col style="width:20%"><col style="width:20%"><col style="width:20%"></colgroup>'+
        '<thead><tr><th>Loan ID</th><th class="num">Amount</th><th class="num">Paid</th><th class="num">Balance</th><th class="num">Missed EMI</th></tr></thead><tbody>';
      member.loans.forEach(l=>h+=`<tr>`+
        `<td style="white-space:nowrap;font-size:11px"><a href="#" onclick="showLoanDetail('${esc(l.loanId)}');return false" style="color:var(--primary);text-decoration:none;font-weight:600">${esc(l.loanId)}</a></td>`+
        `<td class="num">${rupee(l.amount)}</td>`+
        `<td class="num">${rupee(l.paid)}</td>`+
        `<td class="num"${l.remaining>0?' style="color:#dc2626"':''}>${rupee(l.remaining)}</td>`+
        `<td class="num" style="color:${l.missedEMI>0?'#dc2626':'#16a34a'}">${l.missedEMI>0?rupee(l.missedEMI):'—'}</td>`+
        `</tr>`);
      h+='</tbody></table>';
    }else h+=`<p style="margin-top:14px;color:#7b8794;font-size:13px">No loans linked.</p>`;
    if(member.savings&&member.savings.length){
      h+=`<h3 style="margin:16px 0 8px;font-size:14px;font-weight:700;border-bottom:1px solid var(--border);padding-bottom:4px">Savings Accounts</h3>`;
      h+='<table style="table-layout:fixed;width:100%"><colgroup>'+
        '<col style="width:40%"><col style="width:30%"><col style="width:30%"></colgroup>'+
        '<thead><tr><th>Savings ID</th><th class="num">Balance</th><th class="num">Min Balance</th></tr></thead><tbody>';
      member.savings.forEach(s=>h+=`<tr>`+
        `<td style="white-space:nowrap;font-size:11px">${esc(s.savingsId)}</td>`+
        `<td class="num">${rupee(s.balance)}</td>`+
        `<td class="num">${rupee(s.minBalance)}</td>`+
        `</tr>`);
      h+='</tbody></table>';
    }else h+=`<p style="margin-top:8px;color:#7b8794;font-size:13px">No savings accounts linked.</p>`;
    $('m_detail').innerHTML=h;$('m_card').scrollIntoView({behavior:'smooth'});
  }catch(err){alert(err.message);}
}
function downloadMembersCSV(){
  const rows=allMembers||[];
  if(!rows.length){showToast('No data to export','err');return;}
  const cols=Object.keys(rows[0]).filter(c=>!c.startsWith('_'));
  const header=cols.join(',');
  const body=rows.map(r=>cols.map(c=>{const v=String(r[c]===null||r[c]===undefined?'':r[c]);return '"'+v.replace(/"/g,'""')+'"';}).join(',')).join('\n');
  const csv=header+'\n'+body;

  const blob=new Blob([csv],{type:'text/csv;charset=utf-8;'});
  const url=URL.createObjectURL(blob);
  const a=document.createElement('a');
  a.href=url;a.download='members_'+new Date().toISOString().slice(0,10)+'.csv';
  document.body.appendChild(a);a.click();
  setTimeout(()=>{document.body.removeChild(a);URL.revokeObjectURL(url);},100);
  showToast('Downloaded as CSV','ok');
}
function printMemberList(){
  if(!allMembers||!allMembers.length){showToast('Load members list first','err');return;}
  const now=new Date().toLocaleDateString('en-IN',{timeZone:'Asia/Kolkata',day:'2-digit',month:'short',year:'numeric'});
  let rows='';
  allMembers.forEach((m,i)=>{
    rows+=`<tr><td>${i+1}</td><td>${esc(m['Member ID']||'')}</td><td>${esc(m['Full Name']||'')}</td>`+
      `<td>${esc(m.Phone||'')}</td><td>${esc(m.Branch||'')}</td>`+
      `<td style="text-align:right">${esc(m['Share Capital']||'—')}</td></tr>`;
  });
  const body=
    `<div class="lh"><img src="${LOGO_URL}" class="ll" onerror=\"this.style.display=\'none\'\"/>`+
    `<div><div class="lb">${esc(BANK)}</div><div class="lt">Member List — As on ${now}</div>`+
    `<div class="ld">Total: ${allMembers.length} members</div></div></div>`+
    `<table class="ltbl"><colgroup><col class="c1"><col class="c2"><col class="c3"><col class="c4"><col class="c5"><col class="c6"></colgroup>`+
    `<thead><tr><th>#</th><th>Member ID</th><th>Full Name</th><th>Phone</th><th>Branch</th><th>Share Capital</th></tr></thead><tbody>${rows}</tbody></table>`+
    `<div class="lf">Printed on ${now} · ${esc(BANK)}</div>`;
  const css=
    `@page{size:A4;margin:1cm}body{font-family:Arial,sans-serif;font-size:9px;margin:0;padding:0}`+
    `.lh{display:flex;align-items:center;gap:10px;border-bottom:2px solid #111;padding-bottom:8px;margin-bottom:8px}`+
    `.ll{width:42px;height:42px;object-fit:contain;flex-shrink:0}.lb{font-size:15px;font-weight:700}`+
    `.lt{font-size:11px;font-weight:600;margin-top:1px}.ld{font-size:9px;color:#666}`+
    `.ltbl{width:100%;border-collapse:collapse;table-layout:fixed}`+
    `.ltbl th{background:#1a3a8f;color:#fff;font-size:8px;text-transform:uppercase;padding:4px 5px;border:1px solid #aaa;text-align:left;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}`+
    `.ltbl td{padding:3px 5px;border:1px solid #ddd;font-size:9px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}`+
    `.ltbl tr:nth-child(even) td{background:#f5f7fc}`+
    `.ltbl col.c1{width:5%}.ltbl col.c2{width:13%}.ltbl col.c3{width:30%}.ltbl col.c4{width:15%}.ltbl col.c5{width:22%}.ltbl col.c6{width:15%}`+
    `.lf{margin-top:10px;border-top:1px solid #aaa;padding-top:4px;font-size:8px;color:#888;text-align:center}`;
  printDoc(body,css,'');
}
function printMemberDetail(){
  if(!currentMemberId){alert('Open a member first.');return;}
  const member=window._lastMember;
  if(!member){alert('Please open a member card first.');return;}
  const fv=v=>v&&String(v).trim()&&v!=='—'?esc(String(v)):'—';
  const body=
    `<div class="mb-hd">`+
      `<img src="${LOGO_URL}" class="mb-logo" onerror=\"this.style.display=\'none\'\"/>`+
      `<div><div class="mb-bname">${esc(BANK)}</div><div class="mb-title">Member Details</div></div>`+
    `</div>`+
    `<table class="mb-tbl">`+
      `<tr><td class="k">Member ID</td><td class="v">${fv(member.MemberID)}</td><td class="k">Member Type</td><td class="v">${fv(member.MemberType)}</td></tr>`+
      `<tr><td class="k">Full Name</td><td class="v" colspan="3" style="font-weight:700;font-size:13px">${fv(member.FullName)}</td></tr>`+
      `<tr><td class="k">Date of Birth</td><td class="v">${fv(member.DOB)}</td><td class="k">Phone</td><td class="v">${fv(member.Phone)}</td></tr>`+
      `<tr><td class="k">Address</td><td class="v" colspan="3">${fv(member.Address)}</td></tr>`+
      `<tr><td class="k">Branch</td><td class="v">${fv(member.Branch)}</td><td class="k">Nominee</td><td class="v">${fv(member.Nominee)}</td></tr>`+
      `<tr><td class="k">Aadhaar No.</td><td class="v">${fv(member.Aadhaar)}</td><td class="k">PAN No.</td><td class="v">${fv(member.PAN)}</td></tr>`+
      `<tr><td class="k">Bank Name</td><td class="v">${fv(member.BankName)}</td><td class="k">Bank Account</td><td class="v">${fv(member.BankAccount)}</td></tr>`+
      `<tr><td class="k">IFSC Code</td><td class="v">${fv(member.IFSC)}</td><td class="k">Member Since</td><td class="v">${fv(member.CreatedAt)}</td></tr>`+
      `<tr><td class="k">Share Capital Member</td><td class="v">${fv(member.ShareCapitalMember)}</td><td class="k">Share Capital Collected</td><td class="v" style="font-weight:700">${rupee(member.ShareCapitalCollected||0)}</td></tr>`+
    `</table>`+
    `<div class="mb-sign">`+
      `<div><div class="mb-line"></div>Member Signature</div>`+
      `<div><div class="mb-line"></div>Branch Manager Signature</div>`+
      `<div><div class="mb-line"></div>Authorised Signatory</div>`+
    `</div>`+
    `<div class="mb-foot">Computer generated member record of ${esc(BANK)}</div>`;
  const css=
    `@page{size:A4;margin:1.5cm}`+
    `*{box-sizing:border-box}`+
    `body{font-family:Arial,sans-serif;font-size:11px;color:#000;border:3px double #111;padding:20px;margin:0}`+
    `.mb-hd{display:flex;align-items:center;gap:16px;border-bottom:2px solid #111;padding-bottom:12px;margin-bottom:14px}`+
    `.mb-logo{width:64px;height:64px;object-fit:contain;flex-shrink:0}`+
    `.mb-bname{font-size:20px;font-weight:700;letter-spacing:-.3px}`+
    `.mb-title{font-size:13px;color:#555;margin-top:2px}`+
    `.mb-tbl{width:100%;border-collapse:collapse;margin-bottom:20px}`+
    `.mb-tbl td{padding:7px 10px;border:1px solid #ccc;vertical-align:top}`+
    `.mb-tbl td.k{background:#f0f0f0;font-weight:700;color:#333;width:22%;font-size:10px;text-transform:uppercase;letter-spacing:.03em}`+
    `.mb-tbl td.v{width:28%}`+
    `.mb-sign{display:flex;justify-content:space-between;margin-top:60px;font-size:11px;text-align:center}`+
    `.mb-line{border-top:1px solid #333;width:160px;margin:0 auto 5px}`+
    `.mb-foot{margin-top:24px;border-top:1px solid #aaa;padding-top:6px;font-size:9px;color:#777;text-align:center}`;
  printDoc(body,css,'');
}
async function deleteMember(){
  if(!currentMemberId){alert('Open a member first.');return;}
  const isPriv=['Admin','CEO'].includes(session.role);
  const msg=isPriv?`Delete member ${currentMemberId}?\nThis will also delete all linked loans, repayments and savings.`:`Delete member ${currentMemberId}? (Only if no loans or savings linked.)`;
  if(!confirm(msg))return;
  try{await api('member_delete',{memberId:currentMemberId,force:isPriv});
    showToast('Member deleted','ok');$('m_card').hidden=true;currentMemberId=null;
    loadList('members_list','m_list','member','member');
  }catch(err){showToast('⚠ '+err.message,'err');}
}

/* ── EXPENSES ────────────────────────────────────────────────── */
function expenseFromForm(){
  const cat=val('e_Category');
  const ex={Date:val('e_Date'),Category:cat,To:val('e_To')||'',Description:val('e_Description'),Branch:val('e_Branch'),Amount:val('e_Amount'),Remarks:val('e_Remarks')};return ex;
}
function openEditExpense(r){
  // Pre-fill the form fields
  const id=r['Expense ID']||r.expense_id||'';
  setV('e_Date',    r._rawDate||r.Date||r.date||'');
  setV('e_Category',r.Category||r.category||'');
  setV('e_To',      r.To||r.to_party||'');
  setV('e_Description',r.Description||r.description||'');
  setV('e_Branch',  r.Branch||r.branch||'');
  setV('e_Amount',  r.Amount||r.amount||'');
  setV('e_Remarks', r.Remarks||r.remarks||'');
  editing={type:'expenses',id};
  setText('e_add','Update expense');
  if($('e_cancel_edit')) $('e_cancel_edit').style.display='';
  // Scroll to form
  const card=document.querySelector('#view-expenses .add-only');
  if(card) card.scrollIntoView({behavior:'smooth',block:'start'});
  showToast('Editing '+id+' — make changes and click Update expense','ok');
}
function confirmDeleteExpense(id){
  openModal('🗑 Delete Expense',
    '<p style="margin:0 0 14px">Are you sure you want to delete <b>'+esc(id)+'</b>? This cannot be undone.</p>'
    +'<div style="display:flex;gap:8px">'
    +'<button class="primary" style="background:var(--danger)" onclick="doDeleteExpense(&quot;'+id+'&quot;)">Yes, delete</button>'
    +'<button class="ghost" onclick="closeModal()">Cancel</button>'
    +'</div>'
  );
}
async function doDeleteExpense(id){
  closeModal();
  try{
    await api('expense_delete',{id});
    showToast('Deleted '+id,'ok');
    const r=await api('expenses_list');expAllRows=r.rows||[];renderExpensesTable(expAllRows);
  }catch(err){showToast(err.message,'err');}
}
async function addExpense(){
  $('e_msg').textContent='Saving…';
  try{
    if(editing.type==='expenses'){await api('expense_edit',{id:editing.id,fields:expenseFromForm()});
      $('e_msg').textContent='Updated '+editing.id;clearEdit();
      const r2=await api('expenses_list');expAllRows=r2.rows||[];renderExpensesTable(expAllRows);return;}
    const{id,voucher}=await api('expenses_add',{expense:expenseFromForm()});
    lastVoucher=voucher;$('e_msg').textContent='Saved '+id;$('e_voucherBox').hidden=false;
    $('e_voucherView').innerHTML=summaryHtml([['Bank',esc(voucher.bankName)],['Voucher No.',esc(voucher.expenseNo)],
      ['Date',esc(voucher.date)],['To',esc(voucher.to)],['Category',esc(voucher.category)],
      ['Description',esc(voucher.description)],['Amount',rupee(voucher.amount)],['Branch',esc(voucher.branch)]]);
    const rr=await api('expenses_list');expAllRows=rr.rows||[];renderExpensesTable(expAllRows);
  }catch(err){$('e_msg').textContent='';alert(err.message);}
}
function printVoucher(v){
  if(!v){alert('Add an expense first.');return;}
  const body=`<div class="vh"><img src="${LOGO_URL}" class="vl" onerror=\"this.style.display=\'none\'\"/><div class="vbank">${esc(BANK)}</div><div class="vtitle">EXPENSE VOUCHER</div></div>`+
    `<table class="vmeta"><tr><td class="vl-col">Voucher No.</td><td class="vc-col">${esc(v.expenseNo)}</td><td class="vl-col" style="text-align:right">Date</td><td class="vr-col">${esc(v.date)}</td></tr><tr><td class="vl-col">To</td><td class="vc-col">${esc(v.to)}</td><td class="vl-col" style="text-align:right">Category</td><td class="vr-col">${esc(v.category)}</td></tr></table>`+
    `<table class="vamt"><tr><th>Description</th><th>Amount (₹)</th></tr><tr><td>${esc(v.description||v.category)}</td><td>${rupee(v.amount)}</td></tr><tr class="vtot"><td><b>Total</b></td><td><b>${rupee(v.amount)}</b></td></tr></table>`+
    `<div class="vsign"><div><div class="vline"></div>Receiver Signature</div><div><div class="vline"></div>Branch Manager Signature</div></div>`+
    `<div class="vfoot">${esc(v.branch)} Branch${v.branchAddress?' — '+esc(v.branchAddress):''}${v.branchPhone?' · '+esc(v.branchPhone):''}${v.email?' · '+esc(v.email):''}</div>`;
  const css=`@page{size:A4;margin:1cm}body{font-family:Arial,sans-serif;font-size:11px;color:#000;border:3px double #222;padding:16px;margin:0}.vh{text-align:center;border-bottom:2px solid #222;padding-bottom:10px;margin-bottom:12px}.vl{width:52px;height:52px;object-fit:contain;display:block;margin:0 auto 4px}.vbank{font-size:18px;font-weight:bold;letter-spacing:.5px}.vtitle{font-size:14px;font-weight:700;margin-top:4px;letter-spacing:2px;text-transform:uppercase;border:1px solid #444;display:inline-block;padding:2px 14px}table.vmeta{width:100%;border-collapse:collapse;margin:12px 0}table.vmeta td{padding:5px 8px;border:1px solid #ccc;font-size:11px}.vl-col{color:#555;width:80px;font-weight:600}.vc-col{font-weight:bold;width:180px}.vr-col{font-weight:bold;text-align:right;width:120px}table.vamt{width:100%;border-collapse:collapse;margin-top:8px}table.vamt th{background:#f0f0f0;border:1px solid #aaa;padding:5px 8px;font-size:11px;text-align:right}table.vamt th:first-child{text-align:left}table.vamt td{border:1px solid #ccc;padding:5px 8px;text-align:right}table.vamt td:first-child{text-align:left}.vtot td{border-top:2px solid #444;background:#f9f9f9}.vsign{display:flex;justify-content:space-between;margin-top:48px;font-size:11px;text-align:center}.vline{border-top:1px solid #333;width:160px;margin:0 auto 4px}.vfoot{margin-top:16px;border-top:1px solid #aaa;padding-top:6px;font-size:9px;color:#555;text-align:center}`;
  printDoc(body,css,'');
}
async function printPastVoucher(id){
  try{const{voucher}=await api('voucher_get',{id});printVoucher(voucher);}
  catch(err){alert(err.message);}
}

/* ── REPORTS ─────────────────────────────────────────────────── */
let lastReportName='';
function repPeriodToggle(){}
async function loadReport(){
  $('rep_grid').innerHTML='<p class="msg">Loading…</p>';
  const sheet=val('rep_sheet');lastReportName=$('rep_sheet').selectedOptions[0].text;
  const fromDate=val('rep_from'),toDate=val('rep_to');
  if(!fromDate||!toDate){$('rep_grid').innerHTML='<p class="err">Please select From and To dates.</p>';return;}
  try{const{grid}=await api('report_get',{sheet,fromDate,toDate});
    let h='<table>';grid.forEach((row,ri)=>h+='<tr>'+row.map(c=>(ri===0?`<th>${esc(c)}</th>`:`<td>${esc(c)}</td>`)).join('')+'</tr>');
    $('rep_grid').innerHTML=h+'</table>';
  }catch(err){$('rep_grid').innerHTML=`<p class="err">${err.message}</p>`;}
}
function printReport(){
  const grid=$('rep_grid').innerHTML;if(!/table/.test(grid)){alert('Load a report first.');return;}
  const from=val('rep_from'),to=val('rep_to');
  const fmtD=d=>{if(!d)return'';const dt=new Date(d);const M=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];return dt.getDate()+'-'+M[dt.getMonth()]+'-'+dt.getFullYear();};
  const tl=from&&to?`<div class="tl">Period: <b>${fmtD(from)}</b> &nbsp;to&nbsp; <b>${fmtD(to)}</b></div>`:'';
  const hqFoot=HQ_ADDRESS?`<div style="font-size:7px;color:#666;text-align:center;border-top:1px solid #ccc;padding-top:4px;margin-top:8px">${esc(HQ_ADDRESS)}${HQ_PHONE?' | Tel: '+esc(HQ_PHONE):''}${COMMON_EMAIL?' | '+esc(COMMON_EMAIL):''}</div>`:'';
  const hdr=`<div class="rh"><img src="${LOGO_URL}" class="rl" onerror=\"this.style.display=\'none\'\"/><h1>${esc(BANK)}</h1><h2>${esc(lastReportName||'Report')}</h2>${tl}</div>`;
  const css=`body{font-size:8.5px;font-family:Arial,sans-serif;color:#000}.rh{text-align:center;border-bottom:2px solid #222;padding-bottom:8px;margin-bottom:10px}.rl{width:44px;height:44px;object-fit:contain;display:block;margin:0 auto 4px}h1{margin:0;font-size:16px;text-align:center}h2{margin:2px 0 0;font-size:11px;font-weight:600;text-align:center;color:#444}.tl{font-size:9px;color:#333;margin-top:5px;text-align:center;background:#f5f5f5;padding:3px 8px;border-radius:3px;display:inline-block}table{width:100%;border-collapse:collapse;margin-top:8px;table-layout:fixed}th{background:#e8eef8;color:#1a3a8f;font-size:7.5px;padding:4px 5px;text-align:right;border:1px solid #bbb;text-transform:uppercase;font-weight:700}th:first-child,th:nth-child(2){text-align:left}td{padding:3px 5px;text-align:right;border:1px solid #ddd;font-size:8.5px;word-break:break-word}td:first-child,td:nth-child(2){text-align:left}tr:nth-child(even) td{background:#fafbff}`;
  printDoc(hdr+grid+hqFoot,'@page{size:A4 landscape;margin:1cm}',css);
}

/* ── AUDIT REPORTS ───────────────────────────────────────────── */
let _audit=null;
const AUDIT_ROLES=['Admin','CEO','Director'];
const _auStatus={ready:['Ready','#166534','#dcfce7'],check:['Review','#92400e','#fef3c7'],fill:['Fill in','#1e40af','#dbeafe']};
function auditSetFY(back){
  const now=new Date(), y=(now.getMonth()>=3?now.getFullYear():now.getFullYear()-1)-back;
  $('rep_from').value=y+'-04-01';
  $('rep_to').value=back?(y+1)+'-03-31':new Date(now.getTime()-now.getTimezoneOffset()*60000).toISOString().slice(0,10);
}
const _auAmt=v=>{ if(v===null||v===undefined||v==='')return''; const n=Number(v); if(!n)return'–';
  const t=Math.abs(n).toLocaleString('en-IN',{minimumFractionDigits:2,maximumFractionDigits:2}); return n<0?'('+t+')':t; };
const _auCell=(v,t)=>(t==='n'||t==='b')?_auAmt(v):esc(v===null||v===undefined?'':v);
function _auTable(s){
  if(!s.rows.length)return'<p class="au-nil">NIL – no entries for this period.</p>';
  const num=t=>(t==='n'||t==='b')?' class="n"':t==='i'?' class="i"':'';
  let h='<table class="au"><thead><tr>'+s.cols.map(c=>`<th${num(c[1])}>${esc(c[0])}</th>`).join('')+'</tr></thead><tbody>';
  s.rows.forEach((r,ri)=>{ const blank=r.every(c=>c===''||c===null);
    h+=`<tr${blank?' class="blank"':s.bold.includes(ri)?' class="b"':''}>`+r.map((c,i)=>`<td${num(s.cols[i][1])}>${_auCell(c,s.cols[i][1])}</td>`).join('')+'</tr>'; });
  if(s.totals)h+='<tr class="b tot">'+s.totals.map((c,i)=>`<td${num(s.cols[i][1])}>${_auCell(c,s.cols[i][1])}</td>`).join('')+'</tr>';
  return h+'</tbody></table>';
}
async function loadAudit(){
  const box=$('rep_grid'), btn=$('rep_audit'), fromDate=val('rep_from'), toDate=val('rep_to');
  if(!fromDate||!toDate){box.innerHTML='<p class="err">Please select From and To dates.</p>';return;}
  btn.disabled=true; _audit=null; box.innerHTML='<p class="msg">Preparing all audit reports…</p>';
  try{ _audit=await api('audit_pack',{fromDate,toDate}); _renderAudit(); }
  catch(err){ box.innerHTML=`<p class="err">${esc(err.message)}</p>`; }
  finally{ btn.disabled=false; }
}
function _renderAudit(){
  const {meta,summary:s,sections}=_audit, cnt=k=>sections.filter(x=>x.status===k).length;
  let h=`<div class="au-top"><div><b style="font-size:1.1em">Audit reports</b><div class="au-sub">${esc(meta.periodText)}</div></div>
    <div class="au-btns"><button class="primary" onclick="auditPrint()">Print all / Save PDF</button><button class="ghost" onclick="auditExcel()">Download Excel</button></div></div>`;
  if(meta.shortened)h+=`<p class="au-warn">The To date is in the future, so figures are up to today, ${esc(meta.asOn)}.</p>`;
  else if(!meta.fullYear)h+='<p class="au-sub" style="margin:0 0 8px">This is not a full financial year. For the annual audit choose 1 April to 31 March.</p>';
  h+='<div class="au-figs">'+[['Net profit before provisions',s.profit],['Loans outstanding',s.loans],['Overdue',s.overdue],['Deposits and savings',s.deposits],['Share capital',s.share],['Bank Book difference',s.difference]]
    .map(([k,v])=>`<div><span>${k}</span><b>₹ ${_auAmt(v)}</b></div>`).join('')+'</div>';
  if(s.points)h+=`<p class="au-warn"><b>${s.points} point${s.points>1?'s':''} to clear before the audit.</b> <a href="#" onclick="auditToggle('points',true);return false">See the list</a></p>`;
  h+=`<p class="au-sub" style="margin:0 0 4px">${cnt('ready')} ready, ${cnt('check')} to review, ${cnt('fill')} to fill in by hand.</p>`;
  let g='';
  sections.forEach(x=>{ if(x.group!==g){g=x.group;h+=`<h3 class="au-g">${esc(g)}</h3>`;}
    const st=_auStatus[x.status];
    h+=`<div class="au-row" id="au_${x.id}"><button class="au-name" onclick="auditToggle('${x.id}')"><b>${x.no}</b><span>${esc(x.title)}</span></button>
      <span class="au-chip" style="color:${st[1]};background:${st[2]}">${st[0]}</span><button class="ghost au-p" onclick="auditPrint('${x.id}')">Print</button></div><div class="au-body" id="aub_${x.id}" hidden></div>`; });
  $('rep_grid').innerHTML='<div class="au-wrap">'+h+'</div>';
}
function auditToggle(id,open){
  const b=$('aub_'+id), s=_audit&&_audit.sections.find(x=>x.id===id); if(!b||!s)return;
  if(open||b.hidden){ b.innerHTML=`<div class="au-sub">${esc(s.basis)}</div><div class="au-scroll">${_auTable(s)}</div>`+(s.note?`<p class="au-note">${esc(s.note)}</p>`:''); b.hidden=false; if(open)$('au_'+id).scrollIntoView({behavior:'smooth',block:'start'}); }
  else { b.hidden=true; b.innerHTML=''; }
}
function auditPrint(id){
  if(!_audit)return;
  const {meta,sections}=_audit, list=id?sections.filter(s=>s.id===id):sections;
  const head=(t,b)=>`<div class="ah"><div class="an">${esc(meta.bank)}</div><div class="at">${esc(t)}</div><div class="ab">${esc(b||'')}</div></div>`;
  const sign=k=>k==='accounts'?'<div class="as"><div>Accountant</div><div>Chief Executive</div><div>Director</div><div>President</div><div>Auditor<br><small>As per my / our report of even date</small></div></div>'
    :k==='board'?'<div class="as"><div>Chief Executive</div><div>Director</div><div>President</div><div>Date and seal</div></div>':'';
  let h='';
  if(!id){ let g='';
    h+=`<section><div class="cov"><img src="${LOGO_URL}" onerror="this.style.display='none'"><div class="an" style="font-size:22px">${esc(meta.bank)}</div>${HQ_ADDRESS?`<div>${esc(HQ_ADDRESS)}</div>`:''}<div style="font-size:16px;font-weight:700;margin-top:16px">Statements, Schedules and Registers for Audit</div><div>${esc(meta.periodText)}</div></div>
      <table class="au idx"><thead><tr><th>No.</th><th>Statement</th><th>Status</th></tr></thead><tbody>`+sections.map(s=>{let r='';if(s.group!==g){g=s.group;r=`<tr class="b"><td colspan="3">${esc(g)}</td></tr>`;}return r+`<tr><td>${s.no}</td><td>${esc(s.title)}</td><td>${_auStatus[s.status][0]}</td></tr>`;}).join('')+
      `</tbody></table><p class="nt">Prepared from the society's app by ${esc(meta.by)} on ${esc(new Date(meta.at).toLocaleString('en-IN',{dateStyle:'medium',timeStyle:'short'}))}. Unaudited – for the use of the board and the auditor.</p></section>`; }
  h+=list.map(s=>`<section class="${s.wide?'land':''}">${head(s.no+'. '+s.title,s.basis)}${_auTable(s)}${s.note?`<p class="nt">Note: ${esc(s.note)}</p>`:''}${sign(s.sign)}</section>`).join('');
  const css=`body{font-size:10px;margin:0}table.au.idx td,table.au.idx th{padding:1.5px 5px;font-size:9px}body{-webkit-print-color-adjust:exact;print-color-adjust:exact}section{break-after:page}section:last-child{break-after:auto}.land{page:land}
    .ah,.cov{text-align:center;margin-bottom:8px}.cov{margin:20px 0}.cov img{width:64px;height:64px;object-fit:contain}.an{font-size:15px;font-weight:700}.at{font-size:12px;font-weight:700;margin-top:3px}.ab{font-size:10px;color:#333}
    table.au{margin-top:4px;font-size:9.5px}.land table.au{font-size:8.5px}table.au th,table.au td{text-align:left;border:1px solid #888;padding:3px 5px;vertical-align:top;overflow-wrap:anywhere}table.au th{background:#eef1f7}
    table.au th.n,table.au td.n,table.au th.i,table.au td.i{text-align:right}table.au td.n{white-space:nowrap}table.au tr{break-inside:avoid}.b td{font-weight:700}.tot td{border-top:2px solid #333}.blank td{height:20px}
    .nt{font-size:9px;color:#333;margin:6px 0}.au-nil{padding:14px;border:1px solid #999;text-align:center}.as{display:flex;justify-content:space-between;gap:12px;margin-top:52px;text-align:center;break-inside:avoid}.as div{flex:1;border-top:1px solid #333;padding-top:4px}`;
  printDoc(h,'@page{size:A4 portrait;margin:1.2cm}@page land{size:A4 landscape;margin:1cm}',css);
}
/* Small self-contained .xlsx writer: no outside library, so it also works offline once loaded */
function _xlsxBlob(sheets){
  const enc=new TextEncoder(), X=s=>String(s==null?'':s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g,'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
  const col=i=>{let s='';for(i++;i;i=Math.floor((i-1)/26))s=String.fromCharCode(65+(i-1)%26)+s;return s;};
  const hd='<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n', files={};
  sheets.forEach((sh,n)=>{
    let d=''; sh.rows.forEach((r,ri)=>{ d+=`<row r="${ri+1}">`+r.map((c,ci)=>{ const a=col(ci)+(ri+1); if(c==null)return''; const st=c.s||0;
      if(c.f)return`<c r="${a}" s="${st}"><f>${X(c.f)}</f><v>${c.v}</v></c>`; if(typeof c.v==='number')return`<c r="${a}" s="${st}"><v>${c.v}</v></c>`;
      return`<c r="${a}" s="${st}" t="inlineStr"><is><t xml:space="preserve">${X(c.v)}</t></is></c>`; }).join('')+'</row>'; });
    files[`xl/worksheets/sheet${n+1}.xml`]=hd+`<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><sheetViews><sheetView workbookViewId="0" showGridLines="0">${sh.freeze?`<pane ySplit="${sh.freeze}" topLeftCell="A${sh.freeze+1}" activePane="bottomLeft" state="frozen"/>`:''}</sheetView></sheetViews><cols>${sh.widths.map((w,i)=>`<col min="${i+1}" max="${i+1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>${d}</sheetData><pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/><pageSetup paperSize="9" orientation="${sh.wide?'landscape':'portrait'}" fitToWidth="1" fitToHeight="0"/></worksheet>`; });
  files['[Content_Types].xml']=hd+'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'+sheets.map((_,n)=>`<Override PartName="/xl/worksheets/sheet${n+1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')+'</Types>';
  files['_rels/.rels']=hd+'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>';
  files['xl/workbook.xml']=hd+'<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>'+sheets.map((s,n)=>`<sheet name="${X(s.name)}" sheetId="${n+1}" r:id="rId${n+1}"/>`).join('')+'</sheets></workbook>';
  files['xl/_rels/workbook.xml.rels']=hd+'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'+sheets.map((_,n)=>`<Relationship Id="rId${n+1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${n+1}.xml"/>`).join('')+`<Relationship Id="rId${sheets.length+1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`;
  const B='<border><left style="thin"><color rgb="FFBFC5D2"/></left><right style="thin"><color rgb="FFBFC5D2"/></right><top style="thin"><color rgb="FFBFC5D2"/></top><bottom style="thin"><color rgb="FFBFC5D2"/></bottom><diagonal/></border>';
  const xf=(nf,f,fi,b,al)=>`<xf numFmtId="${nf}" fontId="${f}" fillId="${fi}" borderId="${b}" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="top"${al||''}/></xf>`;
  // styles: 0 plain · 1 title · 2 text · 3 amount · 4 header · 5 bold text · 6 bold amount · 7 note · 8 whole number
  files['xl/styles.xml']=hd+'<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0.00;(#,##0.00);&quot;-&quot;"/></numFmts><fonts count="4"><font><sz val="10"/><name val="Arial"/></font><font><b/><sz val="10"/><name val="Arial"/></font><font><b/><sz val="13"/><name val="Arial"/></font><font><i/><sz val="9"/><name val="Arial"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE8ECF4"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border>'+B+'</borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="9">'+
    xf(0,0,0,0)+xf(0,2,0,0)+xf(0,0,0,1,' wrapText="1"')+xf(164,0,0,1)+xf(0,1,2,1,' wrapText="1"')+xf(0,1,0,1,' wrapText="1"')+xf(164,1,0,1)+xf(0,3,0,0)+xf(1,0,0,1)+'</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';
  const tab=[];for(let n=0;n<256;n++){let c=n;for(let k=0;k<8;k++)c=c&1?0xEDB88320^(c>>>1):c>>>1;tab[n]=c>>>0;}
  const crc=u=>{let c=~0;for(let i=0;i<u.length;i++)c=tab[(c^u[i])&255]^(c>>>8);return(~c)>>>0;};
  const parts=[],cen=[];let off=0; const le=(...a)=>{const o=[];a.forEach(([v,n])=>{for(let i=0;i<n;i++)o.push((v>>>(8*i))&255);});return new Uint8Array(o);};
  Object.entries(files).forEach(([nm,tx])=>{const nb=enc.encode(nm),u=enc.encode(tx),c=crc(u),co=[[20,2],[0x800,2],[0,2],[0,2],[0x5b21,2],[c,4],[u.length,4],[u.length,4],[nb.length,2],[0,2]];
    parts.push(le([0x04034b50,4],...co),nb,u);cen.push(le([0x02014b50,4],[20,2],...co,[0,2],[0,2],[0,2],[0,4],[off,4]),nb);off+=30+nb.length+u.length;});
  const cl=cen.reduce((a,x)=>a+x.length,0),n=Object.keys(files).length;
  return new Blob([...parts,...cen,le([0x06054b50,4],[0,2],[0,2],[n,2],[n,2],[cl,4],[off,4],[0,2])],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});
}
function _auditSheets(){
  const {meta,sections}=_audit, colL=i=>String.fromCharCode(65+i), used=new Set(), T=(v,s)=>({v,s});
  const nameOf=s=>{let n=(s.no+' '+s.title).replace(/[\[\]:*?\/\\']/g,' ').slice(0,31).trim();while(used.has(n.toLowerCase()))n=n.slice(0,28)+' '+used.size;used.add(n.toLowerCase());return n;};
  const out=sections.map(s=>{
    const rows=[[T(meta.bank,1)],[T(s.no+'. '+s.title,1)],[T(s.basis,7)],s.cols.map(c=>T(c[0],4))], first=rows.length+1;
    s.rows.forEach((r,ri)=>rows.push(r.map((c,i)=>{const t=s.cols[i][1],b=s.bold.includes(ri),m=t==='n'||t==='b';
      if(c===null||c==='')return T('',m?3:2); if(m)return T(Number(c),b?6:3); if(t==='i'&&!isNaN(Number(c)))return T(Number(c),8); return T(c,b?5:2);})));
    if(!s.rows.length)rows.push([T('NIL – no entries for this period.',2)]);
    if(s.totals)rows.push(s.totals.map((c,i)=>typeof c==='number'?{v:c,s:6,f:`SUM(${colL(i)}${first}:${colL(i)}${first+s.rows.length-1})`}:T(c,5)));
    if(s.note)rows.push([],[T('Note: '+s.note,7)]);
    if(s.sign)rows.push([],[],[],s.sign==='accounts'?[T('Accountant / Chief Executive',7),null,T('Director / President / Auditor',7)]:[T('Chief Executive',7),null,T('Director / President',7)]);
    const widths=s.cols.map((c,i)=>{const longest=Math.max(...s.rows.slice(0,300).map(r=>c[1]==='n'||c[1]==='b'?16:String(r[i]==null?'':r[i]).length),Math.min(c[0].length,18),9);return Math.min(longest+2,46);});
    return{name:nameOf(s),rows,widths,freeze:4,wide:s.wide}; });
  out.unshift({name:'Index',freeze:4,widths:[8,60,12],rows:[[T(meta.bank,1)],[T('Audit reports: '+meta.periodText,1)],[T('Unaudited – for the use of the board and the auditor',7)],['No.','Statement','Status'].map(x=>T(x,4)),...sections.map(s=>[T(s.no,2),T(s.title,2),T(_auStatus[s.status][0],2)])]});
  return out;
}
function auditExcel(){
  if(!_audit)return; const a=document.createElement('a'), u=URL.createObjectURL(_xlsxBlob(_auditSheets()));
  a.href=u; a.download=`Audit_Reports_${_audit.meta.from}_to_${_audit.meta.to}.xlsx`; document.body.appendChild(a); a.click(); a.remove(); setTimeout(()=>URL.revokeObjectURL(u),30000);
}

/* ── SOCIETY ─────────────────────────────────────────────────── */
// Store all society txns for client-side filter/search
let socAllTxns = [];
let socBalance = 0;
let socAccountInfo = {};

async function loadSociety(){
  try{
    const{society}=await api('society_get');
    socAccountInfo = society;
    socBalance = society.balance;
    $('soc_Acc').value  = society.accountNumber||'';
    $('soc_IFSC').value = society.ifsc||'';
    $('soc_Addr').value = society.address||'';
    $('soc_Open').value = society.openingBalance||0;
    $('soc_bal').innerHTML = summaryHtml([['Current Balance', rupee(society.balance)]]);
    socAllTxns = society.txns || [];
    renderSocietyTable(socAllTxns);
  }catch(err){$('soc_list').innerHTML=`<p class="err">${err.message}</p>`;}
}

function renderSocietyTable(txns){
  const cleanStr = s => (s||'').replace(/\uFFFD/g,'-').replace(/[\u2013\u2014]/g,'-');
  if(!txns.length){$('soc_list').innerHTML='<p class="msg">No transactions match.</p>';return;}
  let totalIn=0, totalOut=0;
  let h='<table style="table-layout:fixed;width:100%"><colgroup>'+
    '<col style="width:11%"><col style="width:10%"><col style="width:8%">'+
    '<col style="width:11%"><col style="width:18%"><col style="width:10%"><col style="width:auto"></colgroup>'+
    '<thead><tr>'+['Txn No','Date','Dir','Amount','Party','Ref','Note'].map(c=>`<th>${c}</th>`).join('')+'</tr></thead><tbody>';
  txns.forEach(t=>{
    const amt=Number(String(t.Amount).replace(/[^0-9.]/g,''))||0;
    if(t.Direction==='Received') totalIn+=amt; else totalOut+=amt;
    const dir=t.Direction==='Received'
      ?'<span style="color:#16a34a;font-weight:700">In</span>'
      :'<span style="color:#dc2626;font-weight:700">Out</span>';
    h+=`<tr><td style="white-space:nowrap">${esc(t.TxnNo)}</td><td style="white-space:nowrap">${esc(t.Date)}</td><td>${dir}</td><td class="num">${rupee(t.Amount)}</td><td style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(t.Party)}</td><td style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(t.Ref)}</td><td style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#6b7280">${esc(cleanStr(t.Note))}</td></tr>`;
  });
  h+='</tbody></table>';
  // Summary row
  h+=`<div style="display:flex;gap:16px;padding:8px 4px;font-size:12px;border-top:2px solid var(--border);margin-top:4px">
    <span><b>${txns.length}</b> transaction${txns.length!==1?'s':''}</span>
    <span style="color:#16a34a">Total In: <b>${rupee(totalIn)}</b></span>
    <span style="color:#dc2626">Total Out: <b>${rupee(totalOut)}</b></span>
    <span>Net: <b style="color:${totalIn-totalOut>=0?'#16a34a':'#dc2626'}">${rupee(totalIn-totalOut)}</b></span>
  </div>`;
  $('soc_list').innerHTML = h;
}

function filterSociety(){
  const q    = (val('soc_search')||'').toLowerCase().trim();
  const from = val('soc_from');
  const to   = val('soc_to');
  let filtered = socAllTxns;
  if(from) filtered = filtered.filter(t=>t.Date>=from||t.Date.replace(/[^0-9-]/g,'')>=from.replace(/[^0-9-]/g,''));
  if(to)   filtered = filtered.filter(t=>t.Date<=to||t.Date.replace(/[^0-9-]/g,'')<=to.replace(/[^0-9-]/g,''));
  if(q)    filtered = filtered.filter(t=>[t.TxnNo,t.Date,t.Direction,t.Party,t.Ref,t.Note].some(v=>String(v||'').toLowerCase().includes(q)));
  // Update info line
  const parts=[];
  if(q)    parts.push(`search: "${q}"`);
  if(from) parts.push(`from ${from}`);
  if(to)   parts.push(`to ${to}`);
  const info=$('soc_filter_info');
  if(info) info.textContent=parts.length?`Showing ${filtered.length} of ${socAllTxns.length} transactions (${parts.join(', ')})`:'' ;
  renderSocietyTable(filtered);
}

function printSociety(){
  const q    = (val('soc_search')||'').toLowerCase().trim();
  const from = val('soc_from');
  const to   = val('soc_to');
  let filtered = socAllTxns;
  if(from) filtered = filtered.filter(t=>t.Date>=from);
  if(to)   filtered = filtered.filter(t=>t.Date<=to);
  if(q)    filtered = filtered.filter(t=>[t.TxnNo,t.Date,t.Direction,t.Party,t.Ref,t.Note].some(v=>String(v||'').toLowerCase().includes(q)));

  const cleanStr = s => (s||'').replace(/\uFFFD/g,'-').replace(/[\u2013\u2014]/g,'-');
  const dateRange = (from||to) ? `${from||'start'} to ${to||'today'}` : 'All dates';
  let totalIn=0, totalOut=0;
  let rows='';
  filtered.forEach(t=>{
    const amt=Number(String(t.Amount).replace(/[^0-9.]/g,''))||0;
    if(t.Direction==='Received') totalIn+=amt; else totalOut+=amt;
    rows+=`<tr><td>${esc(t.TxnNo)}</td><td>${esc(t.Date)}</td>`+
      `<td style="color:${t.Direction==='Received'?'#16a34a':'#dc2626'};font-weight:600">${esc(t.Direction)}</td>`+
      `<td style="text-align:right">${rupee(t.Amount)}</td>`+
      `<td>${esc(t.Party)}</td><td>${esc(t.Ref)}</td><td>${esc(cleanStr(t.Note))}</td></tr>`;
  });

  const body=
    `<div class="ph">`+
      `<img src="${LOGO_URL}" class="pl" onerror=\"this.style.display=\'none\'\"/>`+
      `<div><div class="pb">${esc(BANK)}</div><div class="pt">Society Bank Statement</div></div>`+
    `</div>`+
    `<div class="pi">Period: ${esc(dateRange)}${q?' | Filter: "'+esc(q)+'"':''} | Generated: ${new Date().toLocaleDateString('en-IN')}</div>`+
    `<table class="pt2"><thead><tr><th>Txn No</th><th>Date</th><th>Direction</th><th>Amount</th><th>Party</th><th>Ref</th><th>Note</th></tr></thead>`+
    `<tbody>${rows}</tbody></table>`+
    `<div class="ps">`+
      `<span>${filtered.length} transactions</span>`+
      `<span style="color:#16a34a">Total Received: <b>${rupee(totalIn)}</b></span>`+
      `<span style="color:#dc2626">Total Sent: <b>${rupee(totalOut)}</b></span>`+
      `<span>Net: <b>${rupee(totalIn-totalOut)}</b></span>`+
    `</div>`;

  const css=
    `@page{size:A4 landscape;margin:1.2cm}`+
    `*{box-sizing:border-box}`+
    `body{font-family:Arial,sans-serif;font-size:10px;color:#000;margin:0;padding:0}`+
    `.ph{display:flex;align-items:center;gap:14px;border-bottom:2px solid #111;padding-bottom:10px;margin-bottom:8px}`+
    `.pl{width:52px;height:52px;object-fit:contain;flex-shrink:0}`+
    `.pb{font-size:18px;font-weight:700}.pt{font-size:12px;color:#555;margin-top:2px}`+
    `.pi{font-size:10px;color:#555;margin-bottom:8px;padding:4px 0;border-bottom:1px solid #ddd}`+
    `.pt2{width:100%;border-collapse:collapse;font-size:10px}`+
    `.pt2 th{background:#e8eef8;color:#1a3a8f;font-size:9px;font-weight:700;text-transform:uppercase;`+
    `padding:5px 7px;border:1px solid #bbb;text-align:left}`+
    `.pt2 td{padding:4px 7px;border:1px solid #ddd;vertical-align:top}`+
    `.pt2 tr:nth-child(even) td{background:#fafbff}`+
    `.ps{display:flex;gap:20px;margin-top:10px;padding-top:6px;border-top:2px solid #111;font-size:10px}`;
  printDoc(body, css, '');
}
async function socSave(){
  $('soc_msg').textContent='Saving…';
  try{await api('society_update',{info:{accountNumber:val('soc_Acc'),ifsc:val('soc_IFSC'),address:val('soc_Addr'),openingBalance:val('soc_Open')}});
    $('soc_msg').textContent='Saved.';loadSociety();
  }catch(err){$('soc_msg').textContent='';alert(err.message);}
}
async function socTxn(){
  $('soc_tmsg').textContent='Posting…';
  try{const{balance}=await api('society_txn',{txn:{Date:val('soc_Date'),Direction:val('soc_Dir'),Amount:val('soc_Amt'),Party:val('soc_Party'),Note:val('soc_Note')}});
    $('soc_tmsg').textContent='Balance '+rupee(balance);$('soc_Amt').value='';loadSociety();
  }catch(err){$('soc_tmsg').textContent='';alert(err.message);}
}

/* ── SETTINGS ────────────────────────────────────────────────── */
async function loadSettings(){
  // Populate app name field
  if($('set_appname')) $('set_appname').value=localStorage.getItem('coop_app_name')||APP_NAME||'';
  if($('set_topbar_title')) $('set_topbar_title').value=localStorage.getItem('coop_topbar_title')||TOPBAR_TITLE||'';
  try{const{settings}=await api('settings_get');
    $('set_form').innerHTML=settings.map(s=>`<label>${esc(s.label)}<input data-skey="${esc(s.key)}" type="${s.type==='date'?'date':(s.type==='number'?'number':'text')}" value="${esc(s.value)}"></label>`).join('');
  }catch(err){$('set_form').innerHTML=`<p class="err">${err.message}</p>`;}
}
async function saveSettings(){
  $('set_msg').textContent='Saving…';const values={};
  document.querySelectorAll('#set_form input[data-skey]').forEach(i=>values[i.dataset.skey]=i.value);
  // Save appName — stored in DB AND locally
  const appNameEl=$('set_appname');
  if(appNameEl && appNameEl.value.trim()){
    APP_NAME = appNameEl.value.trim();
    localStorage.setItem('coop_app_name', APP_NAME);
    values['appName'] = APP_NAME;
  }
  // Save topbarTitle — stored in DB so ALL users see the new header
  const topbarEl=$('set_topbar_title');
  if(topbarEl){
    TOPBAR_TITLE = topbarEl.value.trim();
    localStorage.setItem('coop_topbar_title', TOPBAR_TITLE);
    values['topbarTitle'] = TOPBAR_TITLE;
    applyBranding(APP_NAME, BANK, TOPBAR_TITLE);
  }
  try{await api('settings_update',{values});$('set_msg').textContent='Saved.';
    try{const{bankName}=await api('bank_info');if(bankName)BANK=bankName;}catch(e){}
    // Cache common email for report footer
    try{const{settings}=await api('settings_get');const em=(settings||[]).find(s=>s.key==='commonEmail');if(em)COMMON_EMAIL=em.value||'';}catch(e){}
    applyBranding(APP_NAME,BANK);
  }catch(err){$('set_msg').textContent='';alert(err.message);}
}

/* ── HIERARCHY (#4) ──────────────────────────────────────────── */
const DEFAULT_HIERARCHY=['Admin','CEO','BranchManager','Director','Operator','Collector'];
let currentHierarchyLevels=[...DEFAULT_HIERARCHY];
function loadHierarchy(){
  const stored=localStorage.getItem('coop_hierarchy');
  let levels=stored?JSON.parse(stored):DEFAULT_HIERARCHY.slice();
  renderHierarchy(levels);
}
function renderHierarchy(levels){
  const el=$('hier_tree');if(!el)return;
  el.innerHTML='';
  levels.forEach((role,i)=>{
    const node=document.createElement('div');
    node.className='hier-node';node.draggable=true;node.dataset.idx=i;
    node.innerHTML=`<span class="hier-handle">⠿</span>`+
      `<span style="flex:1;font-weight:600">${esc(role)}</span>`+
      `<span style="font-size:11px;color:#9ca3af">${i===0?'Highest authority':i===levels.length-1?'Lowest':'Level '+(i+1)}</span>`;
    node.addEventListener('dragstart',e=>{e.dataTransfer.setData('text/plain',i);node.style.opacity='.5';});
    node.addEventListener('dragend',()=>node.style.opacity='1');
    node.addEventListener('dragover',e=>{e.preventDefault();node.classList.add('drag-over');});
    node.addEventListener('dragleave',()=>node.classList.remove('drag-over'));
    node.addEventListener('drop',e=>{
      e.preventDefault();node.classList.remove('drag-over');
      const from=parseInt(e.dataTransfer.getData('text/plain'));
      const to=parseInt(node.dataset.idx);
      if(from===to)return;
      const arr=[...levels];const[moved]=arr.splice(from,1);arr.splice(to,0,moved);
      renderHierarchy(arr);
    });
    el.appendChild(node);
  });
  currentHierarchyLevels=[...levels];
}
function clearAllModuleCache(){
  const keys=Object.keys(localStorage).filter(k=>k.startsWith('modperms_'));
  keys.forEach(k=>localStorage.removeItem(k));
  const msg=$('cache_msg');
  if(msg)msg.textContent='Cleared '+keys.length+' entry(ies). Re-login to apply.';
  showToast('Module cache cleared — please re-login','ok');
  if(session)applyModulePerms(session.userId,session.role);
}
function saveHierarchy(){
  if(!currentHierarchyLevels.length)return;
  localStorage.setItem('coop_hierarchy',JSON.stringify(currentHierarchyLevels));
  if($('hier_msg'))$('hier_msg').textContent='Saved.';showToast('Hierarchy saved','ok');
}
function resetHierarchy(){
  localStorage.removeItem('coop_hierarchy');loadHierarchy();
  if($('hier_msg'))$('hier_msg').textContent='Reset to defaults.';
}

/* ── BRANCH CONTACTS ─────────────────────────────────────────── */
let branchRows=[];
async function loadBranches(){
  try{const{branches}=await api('branches_list');branchRows=branches||[];
    // Store HQ info for report footer
    const hq=(branches||[]).find(b=>/head.?quarter/i.test(b.Branch||''))||(branches||[])[0];
    if(hq){HQ_ADDRESS=hq.Address||'';HQ_PHONE=hq.Phone||'';}
    if(!branchRows.length){$('br_list').innerHTML='<p class="msg">No branches yet.</p>';return;}
    let h='<table><tr><th style="text-align:left">Branch</th><th style="text-align:left">Address</th><th style="text-align:left">Phone</th><th></th></tr>';
    branchRows.forEach((b,i)=>{
      const canAdmin=['Admin','CEO'].includes(session.role);
      h+=`<tr><td>${esc(b.Branch)}</td><td style="text-align:left">${esc(b.Address)}</td><td style="text-align:left">${esc(b.Phone)}</td><td style="white-space:nowrap"><button class="ghost" data-bredit="${i}">Edit</button>${canAdmin?` <button class="ghost" style="color:#dc2626" onclick="deleteBranch('${esc(b.Branch)}')">Delete</button>`:''}</td></tr>`;
    });
    $('br_list').innerHTML=h+'</table>';
  }catch(err){$('br_list').innerHTML=`<p class="err">${err.message}</p>`;}
}
function fillBranch(i){
  const b=branchRows[i];if(!b)return;
  setV('br_Branch',b.Branch);setV('br_Address',b.Address);setV('br_Phone',b.Phone);
  $('br_msg').textContent='Editing '+b.Branch;
  const brInput=$('br_Branch');
  if(brInput) brInput.readOnly=!['Admin','CEO'].includes(session.role);
}
async function deleteBranch(branch){
  if(!confirm(`Delete branch "${branch}"? This cannot be undone.`))return;
  try{
    await api('branch_delete',{branch});
    showToast('Branch deleted','ok');
    loadBranches();populateBranchSelects();
  }catch(err){showToast('Error: '+err.message,'err');}
}
async function branchSave(){
  $('br_msg').textContent='Saving…';
  try{await api('branch_save',{branch:{Branch:val('br_Branch'),Address:val('br_Address'),Phone:val('br_Phone')}});
    $('br_msg').textContent='Saved.';setV('br_Branch','');setV('br_Address','');setV('br_Phone','');
    if($('br_Branch'))$('br_Branch').readOnly=false;
    await loadBranches();await populateBranchSelects();
    showToast('Branch saved.','ok');
  }catch(err){$('br_msg').textContent='';alert(err.message);}
}

/* ── USERS (#2 custom roles, #3 module perms) ────────────────── */
let editingUser=null;
async function startUserEdit(userId){
  try{const{users}=await api('users_list');
    const u=users.find(x=>x.UserID===userId);if(!u)return;
    editingUser=userId;
    setV('u_Id',u.UserID);setV('u_Name',u.Name);setV('u_Role',u.Role);setV('u_Branch',u.Branch);
    $('u_Id').readOnly=true;$('u_msg').textContent='Editing '+userId;setText('u_add','Update user');
  }catch(err){alert(err.message);}
}
async function addUser(){
  $('u_msg').textContent='Saving…';
  try{
    const role=val('u_Role').trim();
    if(editingUser){
      await api('users_edit',{user:{userId:editingUser,name:val('u_Name'),role,branch:val('u_Branch')}});
      $('u_msg').textContent='Updated '+editingUser;editingUser=null;$('u_Id').readOnly=false;setText('u_add','Add user');
    }else{
      await api('users_add',{user:{userId:val('u_Id'),name:val('u_Name'),role,branch:val('u_Branch'),password:val('u_Pw')}});
      $('u_msg').textContent='User added.';$('u_Pw').value='';
      // Add new custom role to datalist if not already there
      if(role&&!['Admin','CEO','BranchManager','Operator','Collector','Director'].includes(role)){
        const dl=$('u_role_list');
        if(dl&&![...dl.options].some(o=>o.value===role)){
          const opt=document.createElement('option');opt.value=role;dl.appendChild(opt);
        }
        // Save custom roles
        const custom=JSON.parse(localStorage.getItem('coop_custom_roles')||'[]');
        if(!custom.includes(role)){custom.push(role);localStorage.setItem('coop_custom_roles',JSON.stringify(custom));}
        // Give default perms to new role
        if(!DEFAULT_MODULES[role]) DEFAULT_MODULES[role]=['dashboard','account'];
      }
    }
    $('u_Id').value='';$('u_Name').value='';$('u_Branch').value='';
    loadUsers();loadUserDropdown();
  }catch(err){$('u_msg').textContent='';alert(err.message);}
}
async function loadUsers(){
  try{const{users}=await api('users_list');
    let h='<table><tr><th>User ID</th><th>Name</th><th>Role</th><th>Branch</th><th>Active</th><th>Last Login (IST)</th><th></th></tr>';
    users.forEach(u=>{
      // LastLogin is now an ISO string from backend; parse and format in IST
      let ll='Never';
      if(u.LastLogin){
        try{
          ll=new Date(u.LastLogin).toLocaleString('en-IN',{
            timeZone:'Asia/Kolkata',day:'2-digit',month:'short',year:'numeric',
            hour:'2-digit',minute:'2-digit',hour12:true
          });
        }catch(e){ ll=String(u.LastLogin); }
      }
      const roleDisplay=esc(u.Role).replace(/([a-z])([A-Z])/g,'$1 $2');
      h+=`<tr>
        <td>${esc(u.UserID)}</td>
        <td style="font-weight:600">${esc(u.Name)}</td>
        <td>${roleDisplay}</td>
        <td>${esc(u.Branch)}</td>
        <td><span style="color:${u.Active?'#16a34a':'#dc2626'};font-weight:600">${u.Active?'Active':'Inactive'}</span></td>
        <td style="font-size:12px;color:#6b7280">${ll}</td>
        <td style="white-space:nowrap">
          <button class="ghost" data-edituser="${esc(u.UserID)}">Edit</button>
          <button class="ghost" data-reset="${esc(u.UserID)}">Reset PW</button>
          <button class="ghost" data-toggle="${esc(u.UserID)}" data-active="${u.Active}">${u.Active?'Disable':'Enable'}</button>
          <button class="ghost" onclick="showUserActivity('${esc(u.UserID)}','${esc(u.Name)}')">Activity</button>
        </td></tr>`;
    });
    $('u_list').innerHTML=h+'</table>';
  }catch(err){$('u_list').innerHTML=`<p class="err">${err.message}</p>`;}
}
async function loadUserDropdown(){
  if(!$('mp_user'))return;
  try{const{users}=await api('users_list');
    $('mp_user').innerHTML=users.map(u=>`<option value="${esc(u.UserID)}">${esc(u.Name)} (${esc(u.Role)})</option>`).join('');
  }catch(e){}
}
function loadModulePerms(){
  const userId=val('mp_user');if(!userId)return;
  const userSel=$('mp_user');
  const opt=userSel?userSel.selectedOptions[0]:null;
  const roleMatch=(opt?opt.textContent:'').match(/\(([^)]+)\)/);
  const role=roleMatch?roleMatch[1]:'Operator';
  const allowed=getModulePerms(userId,role);
  const MODULE_LABELS={dashboard:'Dashboard',members:'Members',loans:'Loans',repayments:'Repayments',
    deposits:'Fixed Deposits',savings:'Savings',shares:'Share Capital',transfers:'Transfers',society:'Society Bank',
    expenses:'Expenses',reports:'Reports',approvals:'Loan Approvals',foir:'FOIR Calculator','member-portal-admin':'Members Portal','loan-history':'Loan History',settings:'Settings',users:'Users',activity:'Activity Log',account:'My Account'};
  let h='';
  ALL_MODULES.forEach(mod=>{
    const checked=allowed.includes(mod)?'checked':'';
    h+=`<div class="mod-toggle"><label>${esc(MODULE_LABELS[mod]||mod)}</label>`+
      `<label class="toggle-sw"><input type="checkbox" id="mp_${mod}" ${checked}/><span></span></label></div>`;
  });
  $('mp_perms').innerHTML=h;
  if($('mp_actions'))$('mp_actions').style.display='flex';
}
// saveModulePerms — defined below (async version with DB sync)
function resetModulePerms(){
  const userId=val('mp_user');if(!userId)return;
  localStorage.removeItem('modperms_'+userId);
  loadModulePerms();showToast('↩ Reset to role defaults','ok');
  if(session&&session.userId===userId){
    applyModulePerms(userId,session.role);
  }
}
async function toggleUser(userId,active){try{await api('users_update',{userId,active:!active});loadUsers();}catch(e){alert(e.message);}}
async function resetUser(userId){try{const{tempPassword}=await api('users_reset_pw',{userId});alert('New temp password for '+userId+':\n\n'+tempPassword);}catch(e){alert(e.message);}}

/* ── USER ACTIVITY MODAL (#4) ────────────────────────────────── */
async function showUserActivity(userId, userName){
  openModal('Recent Activity — '+userName,
    `<div id="ua_loading" style="text-align:center;padding:20px;color:#6b7280">Loading activity…</div>`);
  try{
    const{activity}=await api('user_activity',{userId});
    if(!activity||!activity.length){
      $('ua_loading').innerHTML='<p style="color:#6b7280;text-align:center">No recorded activity for this user.</p>';
      return;
    }
    const TYPE_COLORS={
      'Repayment':'#16a34a','Loan Added':'#2563eb','Expense':'#dc2626',
      'Savings Txn':'#7c3aed','Deposit':'#d97706','Member Added':'#0891b2'
    };
    let h='<div style="max-height:60vh;overflow-y:auto">';
    h+='<table><tr><th style="text-align:left">Type</th><th style="text-align:left">Ref</th><th style="text-align:left">Detail</th><th style="text-align:left">Date / Time (IST)</th></tr>';
    activity.forEach(a=>{
      const color=TYPE_COLORS[a.type]||'#374151';
      let ts='—';
      if(a.at){try{ts=new Date(a.at).toLocaleString('en-IN',{timeZone:'Asia/Kolkata',day:'2-digit',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit',hour12:true});}catch(e){ts=a.at;}}
      h+=`<tr><td><span style="background:${color}18;color:${color};padding:2px 7px;border-radius:10px;font-size:11px;font-weight:600;white-space:nowrap">${esc(a.type)}</span></td>`+
         `<td style="font-size:12px;font-weight:600">${esc(a.ref||'')}</td>`+
         `<td style="font-size:12px;max-width:200px">${esc(a.detail||'')}</td>`+
         `<td style="font-size:11px;color:#6b7280;white-space:nowrap">${ts}</td></tr>`;
    });
    h+='</table></div>';
    $('ua_loading').outerHTML=h;
  }catch(err){
    if($('ua_loading'))$('ua_loading').innerHTML=`<p style="color:#dc2626">${esc(err.message)}</p>`;
  }
}

/* ── PASSWORD CHANGE ─────────────────────────────────────────── */
async function changePw(){
  $('cp_msg').textContent='';
  try{await api('change_password',{oldPassword:val('cp_Old'),newPassword:val('cp_New')});
    $('cp_msg').textContent='Updated.';$('cp_Old').value=$('cp_New').value='';
  }catch(err){$('cp_msg').textContent=err.message;}
}

/* ── PROFILE (#9 profile photo) ─────────────────────────────── */
async function loadProfile(){
  try{const{profile}=await api('profile_get');
    setV('prof_Name',profile.name);setV('prof_DisplayName',profile.displayName);
    setV('prof_Phone',profile.phone);setV('prof_Email',profile.email);setV('prof_Address',profile.address);
  }catch(e){}
  // Always refresh avatars after profile loads (Fix 1: sync PWA+desktop)
  refreshAvatars();
  // Show current avatar in profile page
  if(session){
    const avatar=localStorage.getItem('avatar_'+session.userId);
    const wrap=$('prof_avatar_wrap');if(!wrap)return;
    if(avatar) wrap.innerHTML=`<img src="${avatar}" style="width:72px;height:72px;border-radius:50%;object-fit:cover;border:3px solid var(--primary)" />`;
    else wrap.innerHTML=`<div style="width:72px;height:72px;border-radius:50%;background:var(--chip-bg);display:flex;align-items:center;justify-content:center;font-size:28px;font-weight:700;color:var(--chip-fg);border:3px solid var(--primary)">${esc((session.name||'?')[0].toUpperCase())}</div>`;
  }
}
async function saveProfile(){
  $('prof_msg').textContent='Saving…';
  try{await api('profile_update',{profile:{name:val('prof_Name'),displayName:val('prof_DisplayName'),phone:val('prof_Phone'),email:val('prof_Email'),address:val('prof_Address')}});
    $('prof_msg').textContent='Profile saved.';
  }catch(err){$('prof_msg').textContent=err.message;}
}
// Live crop preview (#7)
document.addEventListener('change', e=>{
  if(e.target.id!=='prof_photo') return;
  const f=e.target.files[0]; if(!f) return;
  const reader=new FileReader();
  reader.onload=ev=>{
    const img=new Image();
    img.onload=()=>{
      const prev=$('prof_crop_preview'); const canvas=$('prof_crop_canvas');
      if(!prev||!canvas) return;
      const sz=Math.min(img.width,img.height);
      const ctx=canvas.getContext('2d');
      ctx.clearRect(0,0,100,100);
      const sx=(img.width-sz)/2, sy=(img.height-sz)/2;
      ctx.drawImage(img,sx,sy,sz,sz,0,0,100,100);
      prev.style.display='block';
    };
    img.src=ev.target.result;
  };
  reader.readAsDataURL(f);
});
async function saveProfilePhoto(){
  const f=$('prof_photo').files[0];if(!f){showToast('Please select a photo first.','warn');return;}
  const reader=new FileReader();
  reader.onload=e=>{
    const img=new Image();
    img.onload=()=>{
      const canvas=document.createElement('canvas');
      const OUTPUT=200; canvas.width=OUTPUT; canvas.height=OUTPUT;
      const ctx=canvas.getContext('2d');
      const sz=Math.min(img.width,img.height);
      const sx=(img.width-sz)/2, sy=(img.height-sz)/2;
      ctx.drawImage(img,sx,sy,sz,sz,0,0,OUTPUT,OUTPUT);
      const compressed=canvas.toDataURL('image/jpeg',0.85);
      localStorage.setItem('avatar_'+session.userId,compressed);
      showToast('Profile photo saved','ok');
      // Hide preview
      if($('prof_crop_preview'))$('prof_crop_preview').style.display='none';
      if($('prof_photo'))$('prof_photo').value='';
      loadProfile();
      // Refresh topbar + sidebar avatar without full re-login
      refreshAvatars();
    };
    img.src=e.target.result;
  };
  reader.readAsDataURL(f);
}
function refreshAvatars(){
  if(!session) return;
  const avatar=localStorage.getItem('avatar_'+session.userId);
  const avatarHtml=avatar
    ?`<img src="${avatar}" class="topbar-avatar" title="My profile" onclick="showView('account')" />`
    :`<div class="topbar-avatar-placeholder" title="My profile" onclick="showView('account')">${esc((session.name||'?')[0].toUpperCase())}</div>`;
  // Update topbar who area avatar
  const whoEl=$('who'); if(whoEl){
    const existing=whoEl.querySelector('.topbar-avatar,.topbar-avatar-placeholder');
    if(existing){const newEl=document.createElement('div');newEl.innerHTML=avatarHtml;const newAvatar=newEl.firstChild;if(newAvatar)whoEl.replaceChild(newAvatar,existing);}
  }
  // Update sidebar
  if($('nav_lastlogin')){
    const avDiv=$('nav_lastlogin').querySelector('.nl-avatar,.nl-avatar-ph');
    if(avDiv){const newEl=document.createElement('div');newEl.innerHTML=avatar?`<img src="${avatar}" class="nl-avatar" />`:`<div class="nl-avatar-ph">${esc((session.name||'?')[0].toUpperCase())}</div>`;if(newEl.firstChild)avDiv.replaceWith(newEl.firstChild);}
  }
}

/* ── LOAN APPROVALS (#6 full workflow) ───────────────────────── */
/* Notifications stored in localStorage per user */
function getApprovalNotifs(userId){try{return JSON.parse(localStorage.getItem('apnotif_'+userId)||'[]');}catch(e){return[];}}
function addApprovalNotif(userId,msg){const n=getApprovalNotifs(userId);n.unshift({msg,ts:new Date().toISOString()});localStorage.setItem('apnotif_'+userId,JSON.stringify(n.slice(0,20)));}
function checkApprovalNotifications(){
  if(!session)return;
  const n=getApprovalNotifs(session.userId);
  const badge=$('ap_badge');if(badge)badge.style.display=n.length?'inline-block':'none';
}
function clearApprovalForm(){
  if($('ap_LoanId'))$('ap_LoanId').value='';
  if($('ap_Remarks'))$('ap_Remarks').value='';
  if($('ap_Doc'))$('ap_Doc').value='';
  if($('ap_msg'))$('ap_msg').textContent='';
}
function clearApprovalView(){
  if($('ap_list'))$('ap_list').innerHTML='<p class="msg">View cleared. Click Refresh to reload.</p>';
}
async function loadApprovals(){
  // Show & clear notifications
  const notifs=getApprovalNotifs(session.userId);
  if($('ap_badge'))$('ap_badge').style.display='none';
  localStorage.setItem('apnotif_'+session.userId,'[]');
  try{const{approvals}=await api('approval_list');
    if(!approvals.length){$('ap_list').innerHTML='<p class="msg">No approvals yet.</p>';return;}
    let h='';
    approvals.forEach(a=>{
      const l=a.loan||{};
      // Status display mapping for actual DB values
      // Determine display status from routing prefix and director action
      let displayStatus='Pending (with CEO)';
      if(a.status==='Approved'&&a.director_action) displayStatus='Approved by Director';
      else if(a.status==='Rejected'&&a.director_action) displayStatus='Rejected by Director';
      else if(a.status==='Approved') displayStatus='Approved';
      else if(a.status==='Rejected') displayStatus='Rejected by CEO';
      else if((a.ceo_remarks||'').startsWith('[TO_DIRECTOR]')&&!a.director_name) displayStatus='CEO Approved — Awaiting Director';
      const isFullyApproved=a.status==='Approved'&&!!a.director_action;
      const isRejected=a.status==='Rejected';
      const isCEORouted=(a.ceo_remarks||'').startsWith('[TO_DIRECTOR]')&&!a.director_name;
      const statusClass=isFullyApproved?'approved':isRejected?'rejected':isCEORouted?'approved':'';
      const statusColor=isFullyApproved?'#16a34a':isRejected?'#dc2626':isCEORouted?'#2563eb':'#d97706';
      h+=`<div class="card ap-card ${statusClass}" style="margin:10px 0">`;
      h+=`<div class="card-head"><h2>Loan ${esc(a.loan_id)} — ${esc(l.borrower||'')}</h2><span style="color:${statusColor};font-weight:700">${esc(displayStatus)}</span></div>`;
      const submittedAt=a.submitted_at?new Date(a.submitted_at).toLocaleString('en-IN',{timeZone:'Asia/Kolkata',day:'2-digit',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit',hour12:true}):'-';
      // Build approval detail table — avoids overlap with long values
      const apRows=[['Branch',esc(l.branch||'')],['Amount',rupee(l.amount||0)],['Loan Type',esc(l.loan_type||'')],['Submitted at',submittedAt],['BM Remarks',esc(a.bm_remarks||'—')]];
      const ceoRaw=a.ceo_remarks||'';
      const ceoClean=ceoRaw.replace(/^\[TO_DIRECTOR\]\s*/,'');
      const ceoMsgM=ceoClean.match(/\| Message to Director: (.+)$/);
      const ceoMain=ceoClean.replace(/\| Message to Director:.+$/,'').trim();
      if(ceoMain) apRows.push(['CEO Note',esc(ceoMain)]);
      if(ceoMsgM) apRows.push(['CEO Message to Director',`<b style="color:#2563eb">${esc(ceoMsgM[1])}</b>`]);
      if(a.director_name) apRows.push(['Director',esc(a.director_name)],['Director Decision',esc(a.director_action||'—')]);
      if(a.director_remarks) apRows.push(['Director Reply',`<b>${esc(a.director_remarks)}</b>`]);
      if(a.all_directors&&a.all_directors.length>1){
        const pending=(a.director_pending||[]);
        if(pending.length) apRows.push(['Still awaiting',esc(pending.join(', '))]);
      }
      h+=`<table class="ap-detail-table">${apRows.map(([k,v])=>`<tr><td class="ap-k">${k}</td><td class="ap-v">${v}</td></tr>`).join('')}</table>`;
      if(a.doc_url) h+=`<div style="margin:8px 0"><a href="${esc(a.doc_url)}" target="_blank" class="ghost" style="padding:6px 12px;border-radius:8px;background:#eaf1fb;color:#2c4a7c;text-decoration:none;font-size:12px">View Document${a.doc_name?' — '+esc(a.doc_name):''}</a></div>`;
      if(notifs.length) h+=`<div style="background:#fef3c7;border-radius:6px;padding:6px 10px;font-size:12px;margin:6px 0">${notifs.map(n=>`${esc(n.msg)}`).join('<br>')}</div>`;
      const role=session.role;
      // CEO can act on Pending; Director can act on CEO_Approved; Admin can act on anything
      const canReview=(role==='CEO'&&a.status==='Pending'&&!isCEORouted)||(role==='Director'&&isCEORouted)||(role==='Admin');
      if(canReview){
        const opts=role==='Director'
          ?`<option value="Approved">Approve</option><option value="Rejected">Reject</option><option value="Keep Pending">Keep Pending</option>`
          :`<option value="Approved">Approve — send to Director</option><option value="Rejected">Reject — return to BM</option>`;
        h+=`<div style="margin-top:12px;padding-top:10px;border-top:1px solid var(--border)">`;
        const ceoMsgField=(role==='CEO'||role==='Admin')?`<label style="grid-column:1/-1">Message to Director (optional)<input id="ap_dirmsg_${esc(a.loan_id)}" placeholder="Instructions for the Director…" /></label>`:'';
        const dirReplyField=role==='Director'?`<label style="grid-column:1/-1">Reply to CEO and Branch Manager<input id="ap_reply_${esc(a.loan_id)}" placeholder="Your remarks visible to CEO and BM…" /></label>`:'';
        h+=`<div class="grid" style="grid-template-columns:1fr 1fr;margin-bottom:10px">`;
        h+=`<label>Decision<select id="ap_status_${esc(a.loan_id)}">${opts}</select></label>`;
        h+=`<label>Note / Comment<input id="ap_comment_${esc(a.loan_id)}" placeholder="Add your note" /></label>`;
        h+=ceoMsgField+dirReplyField;
        h+=`</div>`;
        h+=`<button class="primary" data-approveaction="save" data-loanid="${esc(a.loan_id)}">Save decision</button>`;
        h+=`</div>`;
      }
      // Re-submit button for BM when CEO sends back
      const canResubmit=(role==='BranchManager')&&a.status==='Rejected'&&!a.director_action;
      if(canResubmit){
        h+=`<div style="margin-top:10px;padding-top:10px;border-top:1px solid var(--border)">`;
        h+=`<p style="font-size:12px;color:#dc2626;margin:0 0 8px">Returned by CEO with note: <b>${esc(a.ceo_remarks||'—')}</b></p>`;
        h+=`<div class="grid" style="grid-template-columns:1fr;margin-bottom:8px">`;
        h+=`<label>Updated remarks / attachment<input id="ap_resub_remarks_${esc(a.loan_id)}" value="${esc(a.remarks||'')}" /></label>`;
        h+=`<label>Updated document<input type="file" id="ap_resub_doc_${esc(a.loan_id)}" accept="image/*,application/pdf" /></label>`;
        h+=`</div>`;
        h+=`<button class="primary" data-resubmit="${esc(a.loan_id)}">↩ Re-submit for approval</button>`;
        h+=`</div>`;
      }
      h+=`</div>`;
    });
    $('ap_list').innerHTML=h;
  }catch(err){$('ap_list').innerHTML=`<p class="err">${err.message}</p>`;}
}
async function submitApproval(){
  $('ap_msg').textContent='Submitting…';
  const loanId=val('ap_LoanId').trim();
  if(!loanId){$('ap_msg').textContent='Loan ID required.';return;}
  const f=$('ap_Doc').files[0];
  const payload={loanId,remarks:val('ap_Remarks'),nextRole:val('ap_SendTo')||'CEO'};
  if(f){payload.docBase64=await fileToB64(f);payload.docMime=f.type;payload.docName=f.name;}
  try{const{nextRole}=await api('approval_submit',payload);
    $('ap_msg').textContent='';
    // Show detailed success popup (Fix #3)
    const nowIST=new Date().toLocaleString('en-IN',{timeZone:'Asia/Kolkata',day:'2-digit',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit',hour12:true});
    showApprovalConfirm(loanId,nextRole,nowIST);
    notifyRoleUsers(nextRole,'New loan approval submitted: Loan '+loanId+' from '+session.name);
    clearApprovalForm();
    loadApprovals();
  }catch(err){$('ap_msg').textContent='';showToast('⚠ '+err.message,'err');}
}
function showApprovalConfirm(loanId,nextRole,timeStr){
  openModal('Loan Submitted for Approval',
    `<div style="text-align:center;padding:8px 0">`+
    `<div style="font-size:40px;margin-bottom:8px;color:#16a34a">&#10003;</div>`+
    `<h3 style="margin:0 0 12px;font-size:16px;color:#16a34a">Submitted Successfully</h3>`+
    `<table class="meta" style="width:100%;text-align:left"><tr><td style="padding:6px 8px;color:#6b7280;font-size:12px">Loan ID</td><td style="padding:6px 8px;font-weight:700">${esc(loanId)}</td></tr>`+
    `<tr style="background:#f9fafb"><td style="padding:6px 8px;color:#6b7280;font-size:12px">Submitted to</td><td style="padding:6px 8px;font-weight:700;color:#2563eb">${esc(nextRole)}</td></tr>`+
    `<tr><td style="padding:6px 8px;color:#6b7280;font-size:12px">Submitted at</td><td style="padding:6px 8px;font-weight:600">${esc(timeStr)}</td></tr>`+
    `<tr style="background:#f9fafb"><td style="padding:6px 8px;color:#6b7280;font-size:12px">Submitted by</td><td style="padding:6px 8px">${esc(session?.name||'')}</td></tr>`+
    `</table>`+
    `<p style="margin:14px 0 0;font-size:12px;color:#6b7280">The ${esc(nextRole)} will review and take action. You will be notified of the decision.</p>`+
    `<button class="primary" onclick="closeModal()" style="margin-top:16px;width:100%">OK</button>`+
    `</div>`);
}
async function handleApprovalAction(action,loanId){
  const statusRaw=document.getElementById(`ap_status_${loanId}`)?.value||'Pending';
  const comments=document.getElementById(`ap_comment_${loanId}`)?.value||'';
  const dirMsg=document.getElementById(`ap_dirmsg_${loanId}`)?.value||'';
  const dirReply=document.getElementById(`ap_reply_${loanId}`)?.value||'';
  if((statusRaw==='Rejected'||statusRaw==='Keep Pending')&&!comments.trim()){
    alert('Please add a note when rejecting or keeping pending.');return;
  }
  const statusForApi=statusRaw==='Keep Pending'?'Pending':statusRaw;
  const commentsForApi=dirReply||comments;
  try{await api('approval_update',{loanId,status:statusForApi,comments:commentsForApi,directorMessage:dirMsg});
    showToast('Decision saved: '+statusRaw,'ok');
    notifyAboutDecision(loanId,statusRaw,comments);
    loadApprovals();
  }catch(err){showToast('⚠ '+err.message,'err');}
}
async function resubmitApproval(loanId){
  const remarks=$(`ap_resub_remarks_${loanId}`)?.value||'';
  const docInput=$(`ap_resub_doc_${loanId}`);
  const payload={loanId,remarks,nextRole:'CEO'};
  if(docInput&&docInput.files[0]){const f=docInput.files[0];payload.docBase64=await fileToB64(f);payload.docMime=f.type;payload.docName=f.name;}
  try{await api('approval_submit',payload);
    showToast('Re-submitted to CEO','ok');
    notifyRoleUsers('CEO','Loan '+loanId+' re-submitted by '+session.name+' with updated documents.');
    loadApprovals();
  }catch(err){showToast('⚠ '+err.message,'err');}
}
function notifyRoleUsers(role,msg){
  // Notify any logged-in users of that role (stored so they see it next time they open approvals)
  try{const{users}=JSON.parse(localStorage.getItem('coop_users_cache')||'{}');
    if(users) users.filter(u=>u.Role===role&&u.Active).forEach(u=>addApprovalNotif(u.UserID,msg));
  }catch(e){}
  // Always store for the current session if role matches
  if(session&&session.role===role) addApprovalNotif(session.userId,msg);
}
function notifyAboutDecision(loanId,status,comments){
  const msg=`Loan ${loanId}: ${status} by ${session.name}${comments?' — Note: '+comments:''}`;
  // Notify BM and CEO
  ['CEO','BranchManager'].forEach(role=>notifyRoleUsers(role,msg));
  checkApprovalNotifications();
  // Update badge
  if($('ap_badge'))$('ap_badge').style.display='inline-block';
}
// Cache users list for notification lookup
(async()=>{try{if(token()){const r=await api('users_list');localStorage.setItem('coop_users_cache',JSON.stringify(r));}}catch(e){}})();

/* ── RESET ALL ───────────────────────────────────────────────── */
async function resetAll(){
  if(val('reset_confirm').trim()!=='RESET'){$('reset_msg').textContent='Type RESET to confirm.';return;}
  if(!confirm('This will permanently delete ALL transaction data. User accounts will be kept.\n\nAre you absolutely sure?'))return;
  $('reset_msg').textContent='Deleting…';
  try{const{message}=await api('reset_all',{confirm:'CONFIRMED'});$('reset_msg').textContent=message;$('reset_confirm').value='';}
  catch(err){$('reset_msg').textContent=err.message;}
}async function saveModulePerms(){
  const userId=val('mp_user');if(!userId)return;
  const allowed=ALL_MODULES.filter(m=>{const cb=$('mp_'+m);return cb&&cb.checked;});
  setModulePerms(userId,allowed);
  try{
    await api('user_set_perms',{userId,perms:allowed});
    if($('mp_msg'))$('mp_msg').textContent='Saved.';
    showToast('Permissions saved for user','ok');
  }catch(e){
    if($('mp_msg'))$('mp_msg').textContent='Saved locally.';
    showToast('Server error: '+e.message,'err');
  }
  if(session&&session.userId===userId) applyModulePerms(userId,session.role);
}let receiptSortOrder='desc';

/* ── BUILD STAMP — shown at the bottom of the left menu so you can see which version is running ── */
const APP_BUILD='2026-12-26-b';
(function(){
  const n=document.getElementById('nav');
  if(n&&!document.getElementById('build_stamp')){
    const d=document.createElement('div');d.id='build_stamp';
    d.style.cssText='font-size:10px;color:#9ca3af;padding:8px 12px';d.textContent='Build '+APP_BUILD;n.appendChild(d);
  }
})();
