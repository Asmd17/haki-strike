/* HAKI Strike, standalone: the only place that touches your keys. Wallets are stored sealed with your password
   (chrome.storage.local: {wallets: [{pub, label, box}]}, all with the same password); unlocking keeps the keys in chrome.storage.session
   (memory only, gone when Chrome closes, never readable by web pages or by the script on axiom.trade). 'sel' = the wallets that trade
   together (multi-wallet: each one buys the amount, each one sells its own %). The page script asks here and gets JSON back. */
importScripts('core.js', 'evm.js', 'bsc.js');   /* 3.14.0: BSC */

/* Self-update. This extension runs unpacked from a folder on your PC; a new version is written into that same folder and build.txt
   last. The worker notices build.txt changed and reloads the extension (your wallet, settings and PnL history stay: they live in
   chrome.storage.local), then puts the panel back into the open Axiom tabs. Only the local folder is read; nothing is downloaded.
   Never in the middle of a trade (waits until no transaction is being watched). A reload locks the wallets (the unlocked keys only
   live in memory), so while they are unlocked the new version waits: the panel shows "Update ready" and it is applied when you press
   it, or by itself when the wallets are locked anyway (Chrome restarted, Lock pressed). */
let UPD = '', UPD_GO = false;
async function buildNow() { try { return (await (await fetch(chrome.runtime.getURL('build.txt'), { cache: 'no-store' })).text()).trim(); } catch (_) { return ''; } }
const STORE = !!chrome.runtime.getManifest().update_url;   /* installed from the Chrome Web Store: the store updates it, no folder to watch */
async function buildCheck() {
  if (STORE) return;
  const v = await buildNow(); if (!v) return;
  const { build0 } = await chrome.storage.session.get({ build0: '' });
  if (!build0) { await chrome.storage.session.set({ build0: v }); return; }   /* first look since this version was loaded */
  if (v === build0 || [...RB.values()].some(x => Date.now() - x.t < 30000)) return;
  const open = Object.keys(await seedsAll()).length > 0;
  if (!open || UPD_GO || await keepOn()) { chrome.runtime.reload(); return; }   /* staying unlocked: nothing to lose, update now */
  if (UPD !== v) { UPD = v; for (const p of LIVE.ports) p.say({ upd: v }); }
}
setInterval(buildCheck, 3000); buildCheck();
try { chrome.alarms.create('build', { periodInMinutes: 0.5 }); chrome.alarms.onAlarm.addListener(a => { if (a.name === 'build') buildCheck(); }); } catch (_) {}
chrome.runtime.onInstalled.addListener(async d => {
  if (d.reason !== 'update' && d.reason !== 'install') return;
  try {   /* the panel back into Axiom tabs that are already open (the old one stopped with the old version) */
    for (const t of await chrome.tabs.query({ url: ['https://axiom.trade/*', 'https://*.axiom.trade/*', 'https://gmgn.ai/*', 'https://*.gmgn.ai/*', 'https://trade.padre.gg/*'] })) {   /* 3.13.0: + GMGN, Terminal */
      chrome.scripting.executeScript({ target: { tabId: t.id }, files: ['early.js'] }).catch(() => {});
      chrome.scripting.executeScript({ target: { tabId: t.id, allFrames: true }, files: ['content.js'] }).catch(() => {});
    }
  } catch (_) {}
});
/* 3.29.27 (owner 1125: "three presets: 1 the cheapest, 2 faster, 3 the speed of light; sells must always go through whatever the volatility"):
   P1 ~0.0004 SOL a trade (priority 0.0002 + tip 0.0002: Helius Sender's SWQOS lane), P2 ~0.002 (0.001 + 0.001: Jito and SWQOS at once),
   P3 ~0.01 (0.005 + 0.005: top of the block and of Jito's auction). Sells 100 % slippage on all three: a sell never fails on price. */
/* 3.29.29 (owner 1126: "I do not want to pay more, I want my trades to land in under a second and never fail"): the speed is bought by
   the first ~0.001 SOL of priority (with HAKI's tight compute limits that is 8-16M micro-lamports a unit, the top of a block) and a 0.001
   tip (the least at which Helius Sender sends to Jito and the SWQOS lanes at once); P3's 0.005 + 0.005 paid 5x for almost nothing.
   P3 = priority 0.002 + tip 0.001 (~0.003 SOL a trade): twice P2's place in the block when many trade the same coin in the same slot. */
const PRESETS = [{ slip: 20, prio: 0.0002, tip: 0.0002, sslip: 100 }, { slip: 25, prio: 0.001, tip: 0.001, sslip: 100 }, { slip: 30, prio: 0.002, tip: 0.001, sslip: 100 }];
const DEF = { soru: false, autoSpeed: false, feeMig: 0, presetMig: 0, presetMig2: 0, oneTx: true, autoSlip: true, mevGuard: true, bscBuys: [0.01, 0.05, 0.1, 0.25], bscBuys2: [0.02, 0.2, 0.5, 1], usdBuy: false, solBase: '', bscBase: '', usdBuys: [5, 10, 25, 50], usdBuys2: [100, 250, 500, 1000], buys2: [0.25, 2, 5, 10], sells2: [33, 55, 75, 90], bscSlip: 15, bscGwei: 0, maxBnb: 2, sellExact: true, exactTol: 2, exactTolBuy: 5, buys: [0.1, 0.5, 1, 3.5], sells: [25, 50, 75, 100], quick: 0.1, slip: 20, tip: 0.001, tipMig: 0, presets: null, preset: 0, hk: true, hkMod: 'none', hkBuy: ['q', 'w', 'e', 'r'], hkSell: ['a', 's', 'd', 'f'], pulse: true, maxSol: 5, rpc: '', jupKey: '', heliusKey: '',
  cTexts: [], cAuto: false, cMin: 0.5, fvMode: 'dim', b0: true, siteMode: 'mark', sound: true, vol: 0.7, ui: 0.85, pz: 1, autoFee: 'off', spamW: '', spamN: 5, spamFresh: true, feeTo: '' };

/* pump.fun Callout from the panel: the same requests pump.fun's own Callout button sends, with your pump.fun login in this Chrome
   (its cookies; this worker has host access to frontend-api-v3.pump.fun). Eligibility first: pump.fun needs a few seconds to see a new buy. */
const PF = 'https://frontend-api-v3.pump.fun';
/* pump.fun's API refuses requests whose Origin is not pump.fun ("Not allowed by CORS"). For this worker's own requests only (tabIds -1:
   not from any tab, so your pump.fun browsing is untouched) the Origin / Referer are set to pump.fun, as when you press its button. */
function pfRule() {
  try {
    chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [7101], addRules: [{ id: 7101, priority: 1,
      action: { type: 'modifyHeaders', requestHeaders: [{ header: 'origin', operation: 'set', value: 'https://pump.fun' }, { header: 'referer', operation: 'set', value: 'https://pump.fun/' }] },
      condition: { requestDomains: ['frontend-api-v3.pump.fun'], tabIds: [-1], resourceTypes: ['xmlhttprequest', 'other'] } }] }).catch(() => {});
  } catch (_) {}
}
pfRule();
async function pfElig(mint) {
  const r = await fetch(PF + '/callout/eligibility/' + mint, { credentials: 'include' }), txt = await r.text(); let j = {}; try { j = JSON.parse(txt); } catch (_) {}
  if (/Just a moment|cf-chl|challenge-platform/i.test(txt)) return 'VERIFY';   /* Cloudflare wants this browser checked: open pump.fun once */
  if (r.status === 401 || r.status === 403 || (j.preflight && j.preflight.userFound === false)) return 'LOGIN';
  const a = ((j.preflight && j.preflight.postableAccounts) || [])[0] || {}, cr = (j.preflight && j.preflight.create) || {};
  /* a callout already there is updated the way pump.fun's Update button does it: a reply by its author on that callout
     (POST /callout/{calloutId}/replies, read from pump.fun's own route table 2026-11-16); a second create is refused DUPLICATE_CALLOUT */
  const left = a.attemptsRemaining != null ? +a.attemptsRemaining : cr.attemptsRemaining != null ? +cr.attemptsRemaining : 0;
  PFL.set(mint, { left, id: a.existingCalloutId || cr.existingCalloutId || '', t: Date.now() });
  if (a.existingCalloutId || a.verdict === 'EXISTING_CALLOUT' || cr.verdict === 'EXISTING_CALLOUT') return 'CALLED';
  return a.verdict || ((j.preflight && j.preflight.create) || {}).verdict || (r.ok ? 'UNKNOWN' : 'HTTP_' + r.status);
}
const PFL = new Map();   /* mint -> {left: create attempts pump.fun still allows, id: your callout on it} */
const PFERR = { DUPLICATE_CALLOUT: 'you already called this coin: write the text and press Update', ATTEMPT_LIMIT: 'no updates left on this coin (pump.fun allows 3 per coin)', COOLDOWN: 'pump.fun cooldown: try again in a moment',
  INVALID_CONTENT: 'pump.fun refused the text', INSUFFICIENT_BALANCE: 'hold the coin first', SPAM_RESTRICTED: 'pump.fun limited your callouts for now' };
async function pfCallout(mint, text, waitMs, update) {
  let v = '';
  for (const t0 = Date.now(); ;) {
    v = await pfElig(mint).catch(() => 'NETWORK');
    if (v === 'ELIGIBLE') break;
    if (v === 'LOGIN') throw new Error('log in to pump.fun in this Chrome first');
    if (v === 'VERIFY') throw new Error('open pump.fun once in this Chrome (Cloudflare check), then try again');
    if (v === 'CALLED') {
      if (!update) throw new Error('you already called this coin: write the new text and press Update');
      if (!String(text || '').trim()) throw new Error('write the update first');
      const id = (PFL.get(mint) || {}).id; if (!id) throw new Error('pump.fun did not say which callout is yours: update it on pump.fun this time');
      const fu = new FormData(); fu.append('content', String(text).slice(0, 2000));
      const ru = await fetch(PF + '/callout/' + encodeURIComponent(id) + '/replies', { method: 'POST', body: fu, credentials: 'include' }), tu = await ru.text(); let ju = {}; try { ju = JSON.parse(tu); } catch (_) {}
      if (!ru.ok && /Just a moment|cf-chl|challenge-platform/i.test(tu)) throw new Error('open pump.fun once in this Chrome (Cloudflare check), then try again');
      if (!ru.ok) { const code = String(ju.code || ju.error || ''); throw new Error(PFERR[code] || (code + ' ' + (Array.isArray(ju.message) ? ju.message.join('; ') : (ju.message || ru.status))).trim()); }
      return { ok: true, update: true };
    }
    if (!/INSUFFICIENT_BALANCE|PENDING|INDEX|NETWORK|UNKNOWN/i.test(v) || Date.now() - t0 > waitMs) throw new Error('pump.fun says: ' + v.toLowerCase().replace(/_/g, ' '));
    await new Promise(r => setTimeout(r, 2500));
  }
  const fd = new FormData(); fd.append('coinMint', mint); if (text) fd.append('thesis', String(text).slice(0, 2000));
  const r = await fetch(PF + '/callout/create', { method: 'POST', body: fd, credentials: 'include' }), txt = await r.text(); let j = {}; try { j = JSON.parse(txt); } catch (_) {}
  if (!r.ok && /Just a moment|cf-chl|challenge-platform/i.test(txt)) throw new Error('open pump.fun once in this Chrome (Cloudflare check), then post again');
  if (!r.ok) { const code = String(j.code || j.error || ''); throw new Error(PFERR[code] || (code + ' ' + (Array.isArray(j.message) ? j.message.join('; ') : (j.message || r.status))).trim()); }
  const { pfCalled = {} } = await chrome.storage.local.get({ pfCalled: {} }); pfCalled[mint] = Date.now();
  for (const k of Object.keys(pfCalled)) if (Date.now() - pfCalled[k] > 86400000) delete pfCalled[k];
  await chrome.storage.local.set({ pfCalled }); return { ok: true };
}
const CALLING = new Set();
/* 3.44.0: {coin} in a callout text = the coin's ticker ($WIF, $狗哥), so one saved text fits every coin */
async function coinFill(text, mint, c) {
  if (!/\{(coin|ticker)\}/i.test(text || '')) return text;
  const s = /^0x[0-9a-f]{40}$/i.test(mint) ? await BSC.meta(mint).then(x => x && x.sym).catch(() => '') : await SOLX.coinMeta(mint, rpcUrl(c)).then(x => x && x.symbol).catch(() => '');
  const t = String(s || '').replace(/[\x00-\x1F$]/g, '').trim().slice(0, 16);
  if (!t) throw new Error("could not read the coin's ticker for {coin}: write it in");
  return text.replace(/\{(coin|ticker)\}/gi, '$' + t);
}
async function autoCallout(c, mint) {   /* after a buy through this panel: your texts, from cMin SOL bought in the last 10 min, once per coin per 6 h */
  if (!c.cAuto || CALLING.has(mint)) return;
  const { led = {}, pfCalled = {} } = await chrome.storage.local.get({ led: {}, pfCalled: {} });
  if (pfCalled[mint] && Date.now() - pfCalled[mint] < 6 * 3600000) return;
  const sum = (led[mint] || []).filter(e => e.side === 'buy' && !e.ext && Date.now() - e.t < 600000).reduce((a, e) => a + e.sol, 0);
  if (sum < (+c.cMin || 0)) return;
  const L = c.cTexts; let text = L.length ? L[Math.floor(Math.random() * L.length)] : '';
  CALLING.add(mint);
  try { text = await coinFill(text, mint, c); await pfCallout(mint, text, 45000); for (const p of LIVE.ports) p.say({ callout: { ok: true, text: 'posted: ' + text } }); }
  catch (e) { for (const p of LIVE.ports) p.say({ callout: { ok: false, text: String(e.message || e) } }); }
  finally { CALLING.delete(mint); }
}
try { chrome.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' }); } catch (_) {}
chrome.storage.local.remove(['aiKey', 'aiModel']).catch(() => {});   /* 3.22.3 (owner): tweet translation removed; a saved Anthropic key is wiped */

/* 3.22.0 (owner: "an admin panel: how many users, what bugs; a Report button"): HAKI's own small stats server (Cloudflare).
   It gets ONLY: a random install ID (made here, not tied to you), the version, the site (axiom / gmgn / padre), the chain (sol / bsc),
   error texts with every address, signature and number removed, and the reports you write. Never a wallet, key, balance or trade.
   Settings -> Report a problem -> "Anonymous stats" turns the automatic part off. If the server is down nothing waits for it. */
const API = 'https://haki-strike-api.strike-api.workers.dev', VERS = chrome.runtime.getManifest().version;
const scrubT = s => String(s == null ? '' : s).slice(0, 400).replace(/0x[0-9a-fA-F]{20,}/g, '‹0x›').replace(/[1-9A-HJ-NP-Za-km-z]{32,90}/g, '‹addr›').replace(/\d+(\.\d+)?/g, '#');
const hostOf = u => /axiom\.trade/.test(u) ? 'axiom' : /gmgn\.ai/.test(u) ? 'gmgn' : /padre\.gg/.test(u) ? 'padre' : /^chrome-extension:/.test(u) ? 'popup' : 'other';
async function iid() {
  let { iid = '' } = await chrome.storage.local.get({ iid: '' });
  if (!/^[a-z0-9]{16,40}$/.test(iid)) { iid = [...crypto.getRandomValues(new Uint8Array(12))].map(x => x.toString(16).padStart(2, '0')).join(''); await chrome.storage.local.set({ iid }); }
  return iid;
}
const teleOn = async () => (await chrome.storage.local.get({ tele: true })).tele !== false;
const apiPost = (p, o) => fetch(API + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(o), signal: AbortSignal.timeout(8000) }).then(r => r.json()).catch(() => null);
const osOf = () => { try { return String((navigator.userAgentData && navigator.userAgentData.platform) || '').slice(0, 16); } catch (_) { return ''; } };
/* ---- 3.28.0 subscription: 1 SOL / 30 days, 7 days free once, paper trading always free. The server answers with a token signed by HAKI
   (Ed25519); it is checked here with the public key below, so a fake answer does not count. Buying, Snipe and Multi launch need it;
   SELLING NEVER DOES (what you hold can always be sold). Sent: the install ID, a device hash, your wallet ADDRESSES each with a signature
   of "HAKI Strike license <id> <time>" (proof the wallet is here, never a key). ---- */
const LICPUB = 'qwx2gAqcjjzKSEyjztDluXLMhe9aCj/nQ8lkes8wSTs=';
async function licRead(L) {
  try { const k = await crypto.subtle.importKey('raw', SOLX.unb64(LICPUB), 'Ed25519', false, ['verify']);
    if (!(await crypto.subtle.verify('Ed25519', k, SOLX.unb64(L.sig), new TextEncoder().encode(L.tok)))) return null;
    const p = JSON.parse(L.tok); return p.id === await iid() ? p : null; } catch (_) { return null; }
}
async function licState() {
  const { lic = null } = await chrome.storage.local.get({ lic: null }), p = lic && await licRead(lic), now = Date.now();
  if (!p) return { st: 'unknown', ok: false };
  return Object.assign({}, p, { ok: ['free', 'paid', 'trial', 'open'].includes(p.st) && p.until > now && p.exp > now, left: Math.max(0, p.until - now) });
}
let LICP = null;
async function licHello(force, check) {
  const { licAt = 0 } = await chrome.storage.local.get({ licAt: 0 });
  if (!force && !check && Date.now() - licAt < 20 * 60e3) { const s = await licState(); if (s.st !== 'unknown') return s; }
  if (LICP) return LICP;
  LICP = (async () => {
    const id = await iid(), t = Date.now(), K = await seedsAll(), W = await walletsAll(), msg = new TextEncoder().encode('HAKI Strike license ' + id + ' ' + t), w = [];
    for (const x of W) if (K[x.pub]) try { w.push({ pub: x.pub, sig: SOLX.b58e(await SOLX.sign(SOLX.unb64(K[x.pub]), msg)) }); } catch (_) {}
    const { fp = '' } = await chrome.storage.local.get({ fp: '' }), bsc = (await bwalletsAll()).length > 0;
    const r = await apiPost('/v1/lic', { id, ver: VERS, t, fp, w, bsc, check: !!check });
    if (r && r.tok && r.sig && await licRead(r)) await chrome.storage.local.set({ lic: { tok: r.tok, sig: r.sig }, licAt: Date.now() });
    return licState();
  })().finally(() => { LICP = null; });
  return LICP;
}
const licWhy = s => s.st === 'ended' ? 'Your HAKI Strike ' + (s.paidBefore ? 'subscription' : 'free week') + ' has ended. Renew: Settings → Subscription (' + s.price + ' SOL / 30 days). Selling still works.'
  : s.st === 'notrial' ? 'The free week was already used on this PC, network or wallet. Subscribe: Settings → Subscription (' + s.price + ' SOL / 30 days). Selling still works.'
  : s.st === 'pending' ? 'Unlock your wallet once so HAKI Strike can start your free week'
  : 'Could not check your HAKI Strike subscription (no connection?). Try again in a moment. Selling still works.';
/* 3.30.3: BNB gas per preset when Settings has no fixed price: P1 0.12 gwei = what most four.meme router trades pay, P2 0.3 = above 90 % of
   them, P3 1 = the top of the block (measured 1201: median 0.12, p90 0.3, max 1). ~250k gas used: P1 ~0.00003 BNB, P3 ~0.00025 BNB */
const BSCG = [0.12, 0.3, 1];
/* 3.39.0 Soru (owner 1206: "a super fast mode for Solana, like Soru on BNB"): on BNB Chain the gas price is never under P3's 1 gwei */
const bscPg = c => c.soru ? Math.max(1, BSCG[c.preset || 0] || BSCG[0]) : BSCG[c.preset || 0] || BSCG[0];
const bscGw = c => +c.bscGwei > 0 ? (c.soru ? Math.max(1, +c.bscGwei) : +c.bscGwei) : 0;
async function licGate() { let s = await licState(); if (!s.ok) s = await licHello(true); if (!s.ok) throw new Error(licWhy(s)); }
let PINGING = false;
async function telePing(host, chain) {   /* at most every 6 h: counts you as active today */
  if (!(await teleOn()) || PINGING) return; const { tping2 = 0 } = await chrome.storage.local.get({ tping2: 0 }); if (Date.now() - tping2 < 6 * 3600e3) return;
  /* 3.22.2: the time is kept only after the server said ok (a failed try, e.g. no internet, is tried again on the next coin) */
  PINGING = true; try { const r = await apiPost('/v1/ping', { id: await iid(), ver: VERS, host, chain, os: osOf() }); if (r && r.ok) await chrome.storage.local.set({ tping2: Date.now() }); } finally { PINGING = false; }
}
/* errors: kept here (the last 20, for a report) and counted for the server in one batch a minute; your own typos are not bugs */
const ERRS = [], EQ = new Map(); let eqT = 0, LHOST = 'other';
const USERERR = /not enough|hold none|nothing to sell|above your|password|choose|pick a|tick the|is locked|no wallet|unlock|already added|at least|too little|cancel/i;
function teleErr(kind, msg) {
  const m = scrubT(msg); if (!m || USERERR.test(m)) return;
  ERRS.push({ t: Date.now(), kind, msg: m }); if (ERRS.length > 20) ERRS.shift();
  const k = kind + '|' + m, x = EQ.get(k); if (x) x.n++; else if (EQ.size < 20) EQ.set(k, { kind, msg: m, n: 1 });
  if (!eqT) eqT = setTimeout(async () => { eqT = 0; const list = [...EQ.values()]; EQ.clear(); if (list.length && await teleOn()) apiPost('/v1/err', { id: await iid(), ver: VERS, host: LHOST, list }); }, 20000);   /* 3.43.7: 20 s (was 60: a worker asleep by then lost the queue) */
}
/* 3.23.0 (owner: "paper trading"): practice on live prices with play money. Nothing is signed or sent: a buy or sell is priced exactly
   like a real one (pump.fun's curve formula with its fee tiers, else a Jupiter quote; BSC: the same quote the real trade uses), the
   preset's priority fee + tip (gas on BSC) is taken off, and the result is kept here: {on, sol, bnb, pos: {coin: {raw, dec, in, out, nb, ns}}}. */
const PAPER0 = { sol: 10, bnb: 1 }, WSOL_ = 'So11111111111111111111111111111111111111112', PAPERW = '11111111111111111111111111111111', BSC0 = '0x0000000000000000000000000000000000000001';
const paperGet = async () => { const { paper } = await chrome.storage.local.get({ paper: null }); const p = paper && typeof paper === 'object' ? paper : {};
  return { on: !!p.on, sol: +p.sol >= 0 ? +p.sol : PAPER0.sol, bnb: +p.bnb >= 0 ? +p.bnb : PAPER0.bnb, pos: p.pos && typeof p.pos === 'object' ? p.pos : {} }; };
let PQ = Promise.resolve();
const paperDo = f => { const r = PQ.then(async () => { const p = await paperGet(); const out = await f(p); await chrome.storage.local.set({ paper: p }); return out; }); PQ = r.catch(() => {}); return r; };
const paperPnl = (x, val) => { if (!x || !(x.nb || x.ns)) return null; const pnl = x.out + val - x.in; return { bought: x.in, sold: x.out, pnl, pct: x.in > 0 ? pnl / x.in * 100 : null, gas: 0, nb: x.nb, ns: x.ns }; };
async function paperSolOut(side, m, amt, url) {   /* tokens for lamports (buy) or lamports for tokens (sell), as the real trade would get */
  const st = await SOLX.pumpState(m, PAPERW, url, 1500), cv = st.curve;
  if (cv && !cv.complete && cv.quote === WSOL_) { const conf = await SOLX.pumpConf(url), fee = SOLX.feeOf(conf, cv); return { out: side === 'buy' ? SOLX.buyOut(cv, fee, amt) : SOLX.sellOut(cv, fee, amt), st }; }
  const q = side === 'buy' ? await SOLX.quote(WSOL_, m, String(amt), 500) : await SOLX.quote(m, WSOL_, String(amt), 500);
  return { out: BigInt(q.outAmount), st };
}
const PJX = new Map();   /* mint -> {t, px}: lamports per raw unit from a Jupiter quote, kept 4 s */
async function paperPx(st, m, url) {
  const cv = st.curve; if (cv && !cv.complete && cv.quote === WSOL_ && cv.vT > 0n) return Number(cv.vQ) / Number(cv.vT);
  const h = PJX.get(m); if (h && Date.now() - h.t < 4000) return h.px;
  const unit = 10n ** BigInt(st.dec || 6), q = await SOLX.quote(m, WSOL_, String(unit), 500), px = Number(q.outAmount) / Number(unit);
  PJX.set(m, { t: Date.now(), px }); if (PJX.size > 200) PJX.clear(); return px;
}

/* 3.24.0 (owner: "anti-sandwich autopilot, for everyone"): a sandwich can take at most your slippage. The panel already gets the coin's
   price every block (WebSocket; BSC every 1.5 s), so the slippage is set from what the price really does between a click and its block:
   the 90th percentile of adverse moves over 1.6 s in the last 40 s, +25 % and +0.8 %, never under 1.5 % and never over your preset.
   Too little data (a new page, a quiet coin) = your preset. A trade that still misses on price is retried once with your preset. */
const PXH = new Map(), AMAP = new Map();   /* mint / token -> [[t, price]]; the page's address -> the mint */
function pxSample(k, px) {
  if (!k || !(px > 0) || !isFinite(px)) return; let L = PXH.get(k); if (!L) { if (PXH.size > 60) PXH.delete(PXH.keys().next().value); PXH.set(k, L = []); }
  const now = Date.now(); if (L.length && now - L[L.length - 1][0] < 150) L[L.length - 1] = [now, px]; else L.push([now, px]);
  while (L.length && now - L[0][0] > 40000) L.shift();
}
function autoSlip(k, side, cap) {
  const L = PXH.get(k); cap = +cap || 20; if (!L || L.length < 10 || L[L.length - 1][0] - L[0][0] < 15000 || Date.now() - L[L.length - 1][0] > 10000) return null;
  const mv = []; let j = 0;
  for (let i = 0; i < L.length; i++) {
    let worst = 0; for (j = i + 1; j < L.length && L[j][0] - L[i][0] <= 1600; j++) { const r = L[j][1] / L[i][1] - 1, adv = side === 'sell' ? -r : r; if (adv > worst) worst = adv; }
    if (j > i + 1) mv.push(worst);
  }
  if (mv.length < 8) return null; mv.sort((x, y) => x - y);
  const p90 = mv[Math.min(mv.length - 1, Math.floor(mv.length * 0.9))], s = Math.ceil((p90 * 1.25 + 0.008) * 1000) / 10;
  return Math.max(1.5, Math.min(cap, s));
}

self.addEventListener('unhandledrejection', e => teleErr('worker', (e.reason && (e.reason.message || e.reason)) || 'rejection'));
self.addEventListener('error', e => teleErr('worker', e.message || 'error'));

async function cfg() {
  const c = Object.assign({}, DEF, await chrome.storage.local.get(DEF));
  c.cTexts = (Array.isArray(c.cTexts) ? c.cTexts : []).filter(t => t && t !== 'Looks good, aiming for 2x');   /* the old built-in sample text is not yours: dropped */
  SOLX.CONF.jupKey = String(c.jupKey || '').trim();
  /* 3.41.0: Helius Sender needs a Helius key now: the one in Settings, else the one in your own Helius RPC address */
  { const hk = String(c.heliusKey || '').trim(); SOLX.CONF.sndKey = /api-key=/.test(hk) ? (hk.match(/api-key=([A-Za-z0-9-]+)/) || [])[1] || '' : hk; }   /* a pasted Helius address works too */
  SOLX.CONF.rpc = (c.rpc && /^https:\/\//.test(c.rpc)) ? c.rpc : '';
  SOLX.CONF.soru = !!c.soru;
  SOLX.MEV.on = c.mevGuard !== false;   /* 3.29.18 */
  /* P1 / P2 / P3 like HAKI: slippage, priority fee, tip each; an older single setting becomes P1 */
  /* 3.20.5 (owner: "faster"): P1's old default tip 0.0003 SOL only reached Helius' SWQOS lane; from 0.001 it goes to Jito and SWQOS at once.
     Once: a P1 still on the old default 0.0003 moves to 0.001 (a tip someone set themselves stays) */
  if (!c.tipMig) { let ch = false; if (+c.tip === 0.0003) { c.tip = 0.001; ch = true; }
    const p0 = Array.isArray(c.presets) && c.presets[0]; if (p0) { if (+p0.tip === 0.0003) { p0.tip = 0.001; ch = true; } if (+p0.stip === 0.0003) { p0.stip = 0.001; ch = true; } }
    c.tipMig = 1; chrome.storage.local.set(Object.assign({ tipMig: 1 }, ch ? { tip: c.tip } : {}, ch && p0 ? { presets: c.presets } : {})).catch(() => {}); }
  /* 3.29.22 (owner 1124: "ping 837, buys often do not land, raise the bribe: we were about speed and the first block"): his buys went out
     with tip 0.001 + priority ~0.0001 SOL (1 lamport per compute unit) while his P3 says 0.001 + 0.001: smart fees cut the priority to
     the floor (the node's per-slot MINIMUM fees on the coin are what it measured) and the self-tuning tip eased the rest down while trades
     landed. Both are off now and a trade pays its preset (priority ~10x higher on a buy); Settings -> Speed and fees turns them back on */
  if (!c.feeMig) { c.autoFee = 'off'; c.autoSpeed = false; c.feeMig = 1; SPD.f = [1, 1, 1]; SPD.g = [0, 0, 0]; spdSave();
    chrome.storage.local.set({ autoFee: 'off', autoSpeed: false, feeMig: 1 }).catch(() => {}); }
  const P = Array.isArray(c.presets) && c.presets.length === 3 ? c.presets : [Object.assign({}, PRESETS[0], { slip: +c.slip || 20, tip: c.tip != null ? +c.tip : 0.001 }), PRESETS[1], PRESETS[2]];
  /* each preset: buy slip / prio / tip and its own sell sslip / sprio / stip (a preset saved before 3.3.7 sells with its buy values) */
  const S = v => Math.min(100, Math.max(0.1, +v)), F = (v, d) => Math.min(0.01, Math.max(0, +v >= 0 && v !== '' && v != null ? +v : d)), T = (v, d) => Math.min(SOLX.TIP_MAX, Math.max(0, +v >= 0 && v !== '' && v != null ? +v : d));
  c.presets = P.map((p, i) => { const b = { slip: S(+p.slip || PRESETS[i].slip), prio: F(p.prio, PRESETS[i].prio), tip: T(p.tip, PRESETS[i].tip) };
    return Object.assign(b, { sslip: +p.sslip ? S(p.sslip) : PRESETS[i].sslip || b.slip, sprio: F(p.sprio, b.prio), stip: T(p.stip, b.tip) }); });
  /* 3.29.27 once: the three tiers above are written into your presets (priority fee and tip, buy and sell; sell slippage 100 %; your buy
     slippage stays), and Smart fees / Self-tuning tip go off again: they paid the floor instead of the preset (23:36-23:38 1125: 0.0001-0.0004
     SOL of priority under a 0.005 preset). Settings -> Presets changes any of it. */
  if (!c.presetMig) {
    c.presets = c.presets.map((p, i) => Object.assign({}, p, { prio: PRESETS[i].prio, tip: PRESETS[i].tip, sprio: PRESETS[i].prio, stip: PRESETS[i].tip, sslip: 100 }));
    c.presetMig = 1; c.autoFee = 'off'; c.autoSpeed = false; SPD.f = [1, 1, 1]; SPD.g = [0, 0, 0]; spdSave();
    chrome.storage.local.set({ presets: c.presets, presetMig: 1, autoFee: 'off', autoSpeed: false }).catch(() => {});
  }
  if (!c.presetMig2) {   /* 3.29.29 once: P2 and P3 get the fees above (buy and sell); P1, slippage and the rest stay yours */
    c.presets = c.presets.map((p, i) => i ? Object.assign({}, p, { prio: PRESETS[i].prio, tip: PRESETS[i].tip, sprio: PRESETS[i].prio, stip: PRESETS[i].tip }) : p);
    c.presetMig2 = 1; chrome.storage.local.set({ presets: c.presets, presetMig2: 1 }).catch(() => {});
  }
  c.preset = [0, 1, 2].includes(+c.preset) ? +c.preset : 0;
  const a = c.presets[c.preset]; c.slip = a.slip; c.prio = a.prio; c.tip = a.tip; c.sslip = a.sslip; c.sprio = a.sprio; c.stip = a.stip;
  return c;
}
const feeOf = (c, side) => Object.assign(side === 'sell' ? { slip: c.sslip, prio: c.sprio, tip: c.stip } : { slip: c.slip, prio: c.prio, tip: c.tip }, { auto: ['fast', 'eco', 'off'].includes(c.autoFee) ? c.autoFee : 'off' });   /* smart fees: the preset is the cap */   /* the preset's buy or sell settings */
/* 3.12.21 (owner 1120: "I sell at 12K, it fills at 10K"): Exact sell. A sell you click fills within 2 % of what the coin gives at the
   click (the quote at the click already has the pump.fun fee and your own size in it) or not at all: no fill far below the price you saw,
   and no automatic second try with more slippage. Auto sell (take profit / stop) keeps the preset's slippage: a stop must fill. */
/* 3.18.4 (owner: "Exact is not needed"): trades use the preset slippage */
/* 3.26.0 (owner: "self-tuning speed"): every trade's way to the chain is measured (the click -> sent time, and the slots from sending to
   landing, both slots from the WebSocket). While your trades of a preset keep landing in the next block, its tip and priority fee are
   eased down (x0.85 after 4 in a row); one that needs 3+ slots puts them back up (x1.4), a trade that does not land puts them back to
   your preset. Your preset is always the most; a tip from 0.001 SOL never goes under 0.001 (the Jito + SWQOS lanes). */
const SLOT = { v: 0, t: 0 }, LAND = new Map(), SPD = { f: [1, 1, 1], g: [0, 0, 0], h: [] };
/* 3.41.0: everything measured before went without Helius Sender (its old addresses were closed): measured again from here */
chrome.storage.local.get({ spd: null, spdV: 0 }).then(o => { if (o.spd && Array.isArray(o.spd.f)) Object.assign(SPD, o.spd);
  if (o.spdV < 341) { SPD.h = []; SPD.f = [1, 1, 1]; SPD.g = [0, 0, 0]; chrome.storage.local.set({ spd: SPD, spdV: 341 }).catch(() => {}); } }).catch(() => {});
let spdT = 0; const spdSave = () => { clearTimeout(spdT); spdT = setTimeout(() => chrome.storage.local.set({ spd: SPD }).catch(() => {}), 1500); };
const slotNow = () => SLOT.v ? SLOT.v + Math.floor((Date.now() - SLOT.t) / 400) : 0;
function landNote(sig, r, c) { if (!sig) return; LAND.set(sig, { t: Date.now(), slot: slotNow(), ms: +r.ms || 0, tip: +r.tip || 0, prio: +r.prio || 0, cap: +r.cap || 0, so: !!r.so, pd: +r.pd >= 0 && +r.pd < 5000 ? +r.pd : null, k: [0, 1, 2].includes(+c.preset) ? +c.preset : 0 }); if (LAND.size > 200) LAND.delete(LAND.keys().next().value); }
function landSeen(sig, slot, err) {
  const x = LAND.get(sig); if (!x) return; LAND.delete(sig);
  const land = Date.now() - x.t, slots = slot && x.slot ? Math.max(0, slot - x.slot) : Math.round(land / 400), k = x.k;
  SPD.h.push({ t: Date.now(), ms: x.ms, land, slots, tip: x.tip, prio: x.prio, cap: x.cap, ok: !err, so: x.so, pd: x.pd }); if (SPD.h.length > 100) SPD.h.shift();
  if (!err) { if (slots <= 1) { if (++SPD.g[k] >= 4) { SPD.f[k] = Math.max(0.3, SPD.f[k] * 0.85); SPD.g[k] = 0; } } else if (slots >= 3) { SPD.f[k] = Math.min(1, SPD.f[k] * 1.4); SPD.g[k] = 0; } }
  spdSave();
}
setInterval(() => { for (const [s, x] of LAND) if (Date.now() - x.t > 60000) { LAND.delete(s); SPD.f[x.k] = 1; SPD.g[x.k] = 0; spdSave(); } }, 15000);   /* never landed: back to your preset */
/* 3.39.0 Soru: every Solana trade pays at least P3's tip and priority fee, never eased down (self-tuning speed and smart fees only
   raise it then: core.js smart()) and is sent the moment the key is pressed (content.js). 3.41.0: Helius closed the regional Sender
   addresses Soru sent to; every trade now goes to Helius' one Sender address (Gatekeeper, with your Helius key) */
const SORU = { tip: 0.001, prio: 0.002 };
const feeT = (c, side, auto) => { const f = feeT0(c, side, auto);
  if (c.soru) { f.soru = true; f.tip = Math.max(+f.tip || 0, SORU.tip); f.prio = Math.max(+f.prio || 0, SORU.prio); return f; }
  if (!auto && c.autoSpeed !== false) { const fac = SPD.f[[0, 1, 2].includes(+c.preset) ? +c.preset : 0] || 1;
    if (fac < 0.999) { const t0 = +f.tip || 0, p0 = +f.prio || 0; f.cap = t0 + p0;
      f.tip = Math.min(t0, t0 >= 0.001 ? Math.max(0.001, t0 * fac) : Math.max(0.0002, t0 * fac)); f.prio = Math.min(p0, Math.max(0.00002, p0 * fac)); } }
  return f; };
const feeT0 = (c, side) => feeOf(c, side);
const BAL = { v: null, t: 0 }, BALS = new Map(), SBALS = new Map();   /* 3.33.0 SBALS: wallet|USDC-or-USD1 mint -> {v: raw BigInt, t} */   /* BALS: each wallet's last balance read */   /* the last balance read (state / pos): a buy checks against it instead of asking the node again */
/* wallets: a single 'box' from before 3.4 becomes Wallet 1 (kept in place, nothing re-sealed) */
async function walletsAll() {
  const { wallets = null, box = null } = await chrome.storage.local.get({ wallets: null, box: null });
  if (Array.isArray(wallets)) return wallets;
  const W = box ? [{ pub: box.pub, label: 'Wallet 1', box }] : []; if (box) await chrome.storage.local.set({ wallets: W, sel: [box.pub] }); return W;
}
async function selected() {   /* the wallets that trade now (at least the first one) */
  const W = await walletsAll(), { sel = null } = await chrome.storage.local.get({ sel: null });
  const S = W.filter(w => Array.isArray(sel) && sel.includes(w.pub)); return S.length ? S : W.slice(0, 1);
}
/* "Stay unlocked on this PC" (the owner's choice, 2026-11-16: no password after updates or a Chrome restart). The unlocked keys are
   kept in chrome.storage.local encrypted (AES-GCM) with a key that only this extension can use (a non-extractable WebCrypto key in its
   IndexedDB). It stops a copied settings file from showing the keys, but someone with access to this PC's Chrome profile could still
   use them; Lock in the toolbar popup turns it off and wipes the copy. */
function kdb() { return new Promise((res, rej) => { const r = indexedDB.open('hk-keep', 1); r.onupgradeneeded = () => r.result.createObjectStore('k'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); }
async function kdbDo(mode, fn) { const db = await kdb(); return new Promise((res, rej) => { const tx = db.transaction('k', mode), q = fn(tx.objectStore('k')); tx.oncomplete = () => res(q && q.result); tx.onerror = () => rej(tx.error); }); }
async function keepSave(seeds) {
  let key = await kdbDo('readonly', s => s.get('key'));
  if (!key) { key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']); await kdbDo('readwrite', s => s.put(key, 'key')); }
  const iv = crypto.getRandomValues(new Uint8Array(12)), ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(seeds))));
  await chrome.storage.local.set({ keep: { iv: SOLX.b64(iv), ct: SOLX.b64(ct) } });
}
async function keepLoad() {
  const { keep } = await chrome.storage.local.get({ keep: null }); if (!keep) return null;
  try { const key = await kdbDo('readonly', s => s.get('key')); if (!key) return null;
    return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: SOLX.unb64(keep.iv) }, key, SOLX.unb64(keep.ct)))); } catch (_) { return null; }
}
async function keepClear() { await chrome.storage.local.remove('keep'); try { await kdbDo('readwrite', s => s.delete('key')); } catch (_) {} }
const keepOn = async () => !!(await chrome.storage.local.get({ keep: null })).keep;
let LOCKGEN = 0;   /* 3.21.5: Lock bumps it; a "stays unlocked" read that started before the Lock does not put the keys back */
async function seedsAll() {
  const g = LOCKGEN, { seeds = {}, seed = null } = await chrome.storage.session.get({ seeds: {}, seed: null });
  if (seed && !Object.keys(seeds).length) { const W = await walletsAll(); if (W[0]) seeds[W[0].pub] = seed; }   /* unlocked by 3.3.x */
  if (!Object.keys(seeds).length) { const k = await keepLoad(); if (k && Object.keys(k).length && g === LOCKGEN) { await chrome.storage.session.set({ seeds: k }); return k; } }   /* stays unlocked */
  return seeds;
}
async function box() { return (await selected())[0] || null; }   /* the main wallet: the first one that trades */
/* ---- BSC wallet (3.14.0): {bwallets: [{addr, label, box}]} sealed with the same password; unlocked keys in session 'bseeds' (address ->
   base64 key); "stay unlocked" keeps them encrypted with the same device key as the Solana ones ('bkeep'). ---- */
async function bwalletsAll() { const { bwallets = [] } = await chrome.storage.local.get({ bwallets: [] }); return Array.isArray(bwallets) ? bwallets : []; }
async function bkeepSave(K) {
  let key = await kdbDo('readonly', s => s.get('key'));
  if (!key) { key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']); await kdbDo('readwrite', s => s.put(key, 'key')); }
  const iv = crypto.getRandomValues(new Uint8Array(12)), ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(K))));
  await chrome.storage.local.set({ bkeep: { iv: SOLX.b64(iv), ct: SOLX.b64(ct) } });
}
async function bkeepLoad() {
  const { bkeep } = await chrome.storage.local.get({ bkeep: null }); if (!bkeep) return null;
  try { const key = await kdbDo('readonly', s => s.get('key')); if (!key) return null;
    return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: SOLX.unb64(bkeep.iv) }, key, SOLX.unb64(bkeep.ct)))); } catch (_) { return null; }
}
/* 3.29.32: a BSC box is checked by its 0x address. unseal used to check every key as a Solana seed, so a BSC key never opened: Unlock left
   the BSC wallet locked (only "Stay unlocked" and a fresh import carried it), and a BSC-only password check always said wrong */
const bscChk = box => s => EVM.addressOf(s).toLowerCase() === String(box.pub || '').toLowerCase();
async function bseedsAll() {
  const g = LOCKGEN, { bseeds = {} } = await chrome.storage.session.get({ bseeds: {} });
  if (!Object.keys(bseeds).length) { const k = await bkeepLoad(); if (k && Object.keys(k).length && g === LOCKGEN) { await chrome.storage.session.set({ bseeds: k }); return k; } }
  return bseeds;
}
/* 3.43.0 (owner 1208 "несколько bnb кошельков как на солане"): up to 20 BSC wallets; the ticked ones ('bsel', like 'sel' on Solana) trade
   together: each buys its share of the amount (3.43.2), each sells its own %. The main one = the first ticked (dust sell, bridge, the default of Show key). */
const lowA = x => String(x || '').toLowerCase();
async function bselected() {
  const W = await bwalletsAll(), { bsel = null } = await chrome.storage.local.get({ bsel: null });
  const S = W.filter(w => Array.isArray(bsel) && bsel.some(x => lowA(x) === lowA(w.addr))); return S.length ? S : W.slice(0, 1);
}
async function bscOne(addr) { const W = await bwalletsAll(); return (addr && W.find(w => lowA(w.addr) === lowA(addr))) || (await bselected())[0] || null; }
async function bscKeys() {   /* the ticked wallets: the unlocked ones with their keys, and the locked ones */
  const S = await bselected(); if (!S.length) throw new Error('add your BSC wallet in HAKI Strike settings (toolbar icon)');
  const K = await bseedsAll(), on = S.filter(w => K[w.addr]);
  if (!on.length) throw new Error('unlock your wallets in HAKI Strike settings (toolbar icon)');
  return { list: on.map(w => ({ addr: w.addr, label: w.label || 'BSC wallet', key: SOLX.unb64(K[w.addr]) })), locked: S.filter(w => !K[w.addr]) };
}
async function bscKey() { return (await bscKeys()).list[0]; }
async function bscKeyOf(addr) { const w = await bscOne(addr), K = await bseedsAll(); if (!w) throw new Error('add your BSC wallet first'); if (!K[w.addr]) throw new Error((w.label || 'the BSC wallet') + ' is locked: unlock it in HAKI Strike settings (toolbar icon)'); return { addr: w.addr, label: w.label, key: SOLX.unb64(K[w.addr]) }; }
/* 3.43.2 (owner 1208: "если 2 кошелька выбрано и я покупаю на 1 bnb он должен покупать по 0.5 на каждый"): a buy's amount is SHARED by
   the ticked wallets (sells: each its own %). Equal shares; a wallet short of its share puts in what it has (less the network fee of the
   biggest route at your gas price) and the others make up the rest, so the total stays the amount clicked; not enough in all of them = no buy */
const bscEq = (v, n, d) => n > 1 ? Math.floor(v / n * 10 ** d) / 10 ** d : v;
async function bscNOn() { const S = await bselected(), K = await bseedsAll(); return S.filter(w => K[w.addr]).length; }
async function bscShares(WS, total, base, c) {
  const n = WS.length, d = base ? 6 : 8, eq = bscEq(total, n, d); if (n < 2) return { amt: [total] };
  const M = WS.map(w => w.addr), none = () => M.map(() => null);
  const raw = await (base ? BSC.balKnown(base, M, 8000) : BSC.bnbKnown(M, 8000)).catch(none);
  const fee = base ? 0 : Math.max(0.0005, (bscGw(c) || 0.1) * 2.6e-3), MIN = base ? 0.5 : 0.001, fl = x => Math.floor(x * 10 ** d) / 10 ** d;
  const bal = raw.map(v => v == null ? null : Number(v) / 1e18), cap = bal.map(v => v == null ? Infinity : v - fee);
  if (cap.every(x => x >= eq)) return { amt: M.map(() => eq), bal };
  const amt = M.map(() => 0); let left = total, act = M.map((_, i) => i).filter(i => cap[i] >= MIN);
  while (act.length) { const sh = left / act.length, und = act.filter(i => cap[i] < sh);
    if (!und.length) { act.forEach(i => { amt[i] = fl(sh); }); left = 0; break; }
    und.forEach(i => { amt[i] = fl(cap[i]); left -= amt[i]; }); act = act.filter(i => !und.includes(i)); }
  if (left > total * 0.002) throw new Error('not enough ' + (base ? '$' : 'BNB') + ' in the ticked wallets: ' + bal.reduce((s, v) => s + (v || 0), 0).toFixed(4) + ' together, this buy is ' + total + (base ? '' : ' BNB + the network fee'));
  return { amt, bal };
}
async function bscReady() { const S = await bselected(), K = await bseedsAll(); return S.filter(w => K[w.addr]).slice(0, 5).map(w => w.addr); }   /* prepared trades: the first 5 ticked, unlocked */
let BLQ = Promise.resolve();
const bledDo = f => { const p = BLQ.then(f); BLQ = p.catch(() => {}); return p; };   /* 3.43.0: ledger writes one after another (several wallets' sales land together) */
async function unlockedOf(pub) { const s = (await seedsAll())[pub]; return s ? { seed: SOLX.unb64(s), pub } : null; }
async function unlocked() { const b = await box(); return b ? unlockedOf(b.pub) : null; }
const legacyW = async () => ((await walletsAll())[0] || {}).pub;   /* trades booked before 3.4 have no wallet: they are Wallet 1's */
async function ledOf(mint, pubs) {   /* this coin's trades of the given wallets */
  const { led = {} } = await chrome.storage.local.get({ led: {} }), w1 = await legacyW(), P = new Set(pubs);
  return (led[mint] || []).filter(e => P.has(e.w || w1));
}
/* the position of several wallets on one coin, as one: tokens and value added up; the coin's state (curve / pool) is the first wallet's */
async function posAll(c, a, isMint, pubs) {
  const ps = await Promise.all(pubs.map(pub => SOLX.position(a, pub, rpcUrl(c), isMint)));
  const p = Object.assign({}, ps[0]), raw = ps.reduce((s, q) => s + BigInt(q.raw || 0), 0n);
  p.raw = raw.toString(); p.ui = p.dec != null ? Number(raw) / 10 ** p.dec : 0; p.value_sol = ps.every(q => q.value_sol != null) ? ps.reduce((s, q) => s + (+q.value_sol || 0), 0) : null;
  p.parts = ps.map((q, i) => ({ pub: pubs[i], raw: q.raw, ata: q.ata })); p.n = pubs.length; return p;
}
const rpcUrl = c => (c.rpc && /^https:\/\//.test(c.rpc)) ? c.rpc : undefined;
const busy = new Set(), done = new Map();
/* 3.29.30 Bridge history ('bridges', the last 20) and its watcher: Relay's status every 2 s for up to 5 min after the deposit */
async function bridgeSet(e) { return MUT(async () => { const { bridges = [] } = await chrome.storage.local.get({ bridges: [] }); const i = bridges.findIndex(x => x.id === e.id);
  if (i >= 0) bridges[i] = Object.assign(bridges[i], e); else bridges.push(e); await chrome.storage.local.set({ bridges: bridges.slice(-20) }); }); }
const BRW = new Set();
async function bridgeWatch(id) {
  if (BRW.has(id)) return; BRW.add(id);
  try { for (let i = 0; i < 150; i++) { await new Promise(z => setTimeout(z, 2000)); const s = await SOLX.bridgeStatus(id).catch(() => null); if (!s) continue;
    await bridgeSet({ id, st: s.st, out: s.out }); if (/^(success|failure|refund|refunded)$/.test(s.st)) return; } }
  finally { BRW.delete(id); }
}
/* 3.29.26 (owner 1125, "отстает": Flor showed Sold 1.447 while the chain and Axiom had the 7th sell, Copyinu Sold 0.519 = PnL 0.2 SOL low):
   a sell's tokens left Holding the moment it landed, but its SOL entered Sold only once the ledger could read the transaction (seconds,
   behind the sandwich checks' history reads; bookSoon gave up after ~25 tries). A trade of this extension that landed counts at once now:
   a sell = the tokens it sold x the coin's current price, a buy = its amount, with its tip + priority fee; the chain's own numbers replace
   it when it is booked. */
const FLY = new Map(), PXR = new Map();
function flyAdd(r, pub, sol) {
  if (!r || !r.sig || !r.mint) return; const n = r.sig1 ? 2 : 1, pr = +r.prio > 0 && +r.prio < 0.1 ? +r.prio : 0;
  FLY.set(r.sig, { mint: r.mint, side: r.side, w: pub, sol: r.side === 'buy' ? +sol || 0 : 0, amt: r.side === 'sell' ? Number(r.amt || 0) : 0,
    gas: (+r.tip || 0) + (+r.tip1 || 0) + n * (pr + 0.000005), t: Date.now(), at: 0 });
  for (const [s, f] of FLY) if (FLY.size > 60 || Date.now() - f.t > 200000) FLY.delete(s); else break;
}
function flyLand(sig, err) { const f = FLY.get(sig); if (!f) return; if (err) FLY.delete(sig); else if (!f.at) f.at = Date.now(); }
function pnlFly(L, mint, pubs, raw, v) {
  L = L || []; const r = Number(raw || 0), now = Date.now(); if (mint && r > 0 && v > 0) PXR.set(mint, v / r);
  const px = PXR.get(mint), add = [];
  for (const [sig, f] of FLY) {
    if (now - f.t > 200000) { FLY.delete(sig); continue; }
    if (f.mint !== mint || !f.at || !(pubs || []).includes(f.w)) continue;
    if (L.some(e => e.sig === sig)) { FLY.delete(sig); continue; }   /* booked: the chain's numbers are in the ledger */
    const sol = f.side === 'buy' ? f.sol : px ? f.amt * px : 0; if (!(sol > 0)) continue;
    add.push({ t: f.at, side: f.side, sol, gas: f.gas, fly: true, sig });
  }
  const A = add.length ? L.concat(add) : L; return A.length ? SOLX.pnlOf(A, v) : null;
}

/* PnL ledger (chrome.storage.local 'led' = {mint: [{t, side, sol, gas, rent, tok, sig}]}): every trade this extension sent is kept as
   pending (storage.session 'pend') and booked once the chain shows it, with the amounts read from the transaction itself. */
/* 3.29.10 (owner 1123, Chip: Sold 1.301 where the chain says 1.550, PnL -0.001 instead of +0.14): the ledger and the pending list were
   read, changed during network calls and written back whole by several tasks at once (a trade's two steps, the chain sync, the booking):
   the last writer erased what the others had just added (step 2 of a sell, 0.154 SOL, lost). Every change now goes through MUT, one at a
   time, on a fresh read; network calls stay outside it. */
let MUTQ = Promise.resolve();
const MUT = fn => { const r = MUTQ.then(fn); MUTQ = r.catch(() => {}); return r; };
async function pend(sig, mint, side, tipLamports, w, pair, base) { return MUT(async () => { const { pend = {} } = await chrome.storage.session.get({ pend: {} }); pend[sig] = Object.assign({ mint, side, tip: tipLamports, t: Date.now(), w, pair }, base ? { base } : {}); await chrome.storage.session.set({ pend }); }); }
/* 3.33.0 (owner 1205, stablecoin trading; his $50 USDC buy on Axiom showed Bought 0.0027 SOL, PnL +35620 %): a trade paid with a dollar
   coin (or paying one out) is booked with e.usd = its $ value (the dollar coin it spent / got + its SOL part at the SOL price now) and
   e.sol = the same in SOL, so Bought / Sold / PnL, auto sell, the periods and the share card all see it; e.px = the SOL price used */
const pxOf = async () => { try { const v = +(await SOLX.solUsd()); return v > 0 ? v : null; } catch (_) { return null; } };
function usdPart(e, ud, px) {
  const su = e.side === 'buy' ? Math.max(0, -(+ud || 0)) : Math.max(0, +ud || 0);
  if (px > 0) { e.usd = +(e.sol * px + su).toFixed(6); e.sol += su / px; e.px = +px.toFixed(4); } else if (su > 0) e.usd = +su.toFixed(6);
}
const solEq = usd => { const p = +(SOLX.pxNow && SOLX.pxNow()); return p > 0 && +usd > 0 ? +usd / p : 0; };
async function book(c, pub0, only) {
  const { pend = {} } = await chrome.storage.session.get({ pend: {} }); let ch = false;
  for (const [sig, p] of Object.entries(pend)) {
    if (only && sig !== only && p.pair !== only) continue;   /* 3.29.6: step 1 of a two-step trade with its step 2 */
    const pub = p.w || pub0;
    let x = null; try { x = await SOLX.txDeltas(sig, pub, p.mint, p.tip, rpcUrl(c)); } catch (_) { x = null; }
    if (!x) { if (Date.now() - p.t > 180000) { FLY.delete(sig); await MUT(async () => { const { pend: q = {} } = await chrome.storage.session.get({ pend: {} }); delete q[sig]; await chrome.storage.session.set({ pend: q }); }); ch = true; } continue; }   /* not visible after 3 min: dropped (failed / expired) */
    ch = true;
    if (x.failed) { FLY.delete(sig); await MUT(async () => { const { pend: q = {} } = await chrome.storage.session.get({ pend: {} }); delete q[sig]; await chrome.storage.session.set({ pend: q }); }); continue; }
    const e = { t: x.t || Date.now(), side: p.side, gas: (x.fee + x.tip) / 1e9, fee: x.fee / 1e9, base: x.base / 1e9, tip: x.tip / 1e9, plat: x.plat / 1e9, back: x.back / 1e9, v: 2, rent: x.rent / 1e9, tok: x.tok, dec: x.dec, sig, w: pub };
    e.sol = p.side === 'buy' ? Math.max(0, -x.d - x.fee - x.tip - x.rent) / 1e9 : Math.max(0, x.d + x.fee + x.tip) / 1e9;
    usdPart(e, p.base ? x.usd : 0, await pxOf());   /* 3.33.0: a trade of this extension in USDC / USD1 */
    const added = await MUT(async () => {   /* booked and taken off the pending list in one step */
      const { led = {} } = await chrome.storage.local.get({ led: {} }), { pend: q = {} } = await chrome.storage.session.get({ pend: {} }); const L = led[p.mint] = led[p.mint] || [];
      let n = false; if (!L.some(y => y.sig === sig)) { L.push(e); L.sort((a, b) => a.t - b.t); if (L.length > 300) L.splice(0, L.length - 300); await chrome.storage.local.set({ led }); n = true; }
      delete q[sig]; await chrome.storage.session.set({ pend: q }); return n; });
    if (added && e.side === 'buy') autoCallout(c, p.mint).catch(() => {});
    if (added) setTimeout(() => mevQueue(c, sig, p.mint, e.side), 3000);   /* 3.29.18: the back-run lands within the validator's 1.6 s */
  }
  if (ch) liveLedger();
  return ch;
}
/* every trade of this wallet on the coin, wherever it was made (Axiom's own buttons, another terminal): read from the chain through the
   wallet's token account, booked like ours (SOL into / out of the trade; network fee + tips = gas; rent apart). Known signatures are skipped. */
const SEEN = new Map(), SYNCING = new Set();
async function syncChain(c, pub, mint, ata) {
  const k = mint + '|' + pub; if (!ata || SYNCING.has(k)) return; SYNCING.add(k);
  try {
    const sigs = await SOLX.rpc('getSignaturesForAddress', [ata, { limit: 40, commitment: 'confirmed' }], rpcUrl(c)).catch(() => []);
    const seen = SEEN.get(k) || new Set(); SEEN.set(k, seen);
    const { pend = {} } = await chrome.storage.session.get({ pend: {} }), { led: led0 = {} } = await chrome.storage.local.get({ led: {} });
    const L = (led0[mint] || []).slice(), known = new Set(L.map(y => y.sig)); let ch = false; const adds = [], upd = new Map();
    for (const s of (sigs || []).slice().reverse()) {
      const g = s.signature;
      if (s.err || seen.has(g) || pend[g] || known.has(g)) { seen.add(g); continue; }
      let x = null; try { x = await SOLX.txDeltas(g, pub, mint, null, rpcUrl(c)); } catch (_) { seen.add(g); continue; }
      if (!x) continue;   /* not visible yet: next time */
      seen.add(g);
      if (x.failed || !x.payer || x.tok === '0') continue;   /* tokens sent to you by someone else are not a trade */
      const buy = BigInt(x.tok) > 0n, e = { t: x.t || Date.now(), side: buy ? 'buy' : 'sell', gas: (x.fee + x.tip) / 1e9, fee: x.fee / 1e9, base: x.base / 1e9, tip: x.tip / 1e9, plat: x.plat / 1e9, back: x.back / 1e9, v: 2, rent: x.rent / 1e9, tok: x.tok, dec: x.dec, sig: g, ext: true, w: pub };
      e.sol = buy ? Math.max(0, -x.d - x.fee - x.tip - x.rent) / 1e9 : Math.max(0, x.d + x.fee + x.tip - x.back) / 1e9;
      usdPart(e, x.usd, await pxOf());   /* 3.33.0: paid / paid out in USDC, USDT or USD1 on the host site */
      adds.push(e); ch = true;
    }
    /* trades booked before 3.3.5 have the gas as one number: read them once more for the split (network / priority / tips, Axiom's fee) */
    let n = 0;
    const w1 = await legacyW();
    for (const e of L) {
      if (e.v === 2 || !e.sig || n >= 25 || (e.w || w1) !== pub) continue; n++;
      let x = null; try { x = await SOLX.txDeltas(e.sig, pub, mint, null, rpcUrl(c)); } catch (_) { upd.set(e.sig, { v: 2 }); ch = true; continue; }
      if (!x || x.failed) { if (x || Date.now() - (e.t || 0) > 600000) { upd.set(e.sig, { v: 2 }); ch = true; } continue; }   /* 3.29.16: not found 10 min on = never asked again */
      const tip = Math.max(0, e.gas - x.fee / 1e9);   /* what we booked as gas stays; the part above the network fee is the tip */
      upd.set(e.sig, { fee: x.fee / 1e9, base: x.base / 1e9, tip, plat: x.plat / 1e9, back: e.side === 'sell' ? x.back / 1e9 : 0, v: 2 }); ch = true;
    }
    if (ch) { await MUT(async () => {   /* 3.29.10: merged into the ledger as it is NOW (it may have new trades since the read above) */
      const { led = {} } = await chrome.storage.local.get({ led: {} }), M = led[mint] = led[mint] || [];
      for (const e of adds) if (!M.some(y => y.sig === e.sig)) M.push(e);
      for (const y of M) { const u = upd.get(y.sig); if (u) Object.assign(y, u); }
      M.sort((a, b) => a.t - b.t); if (M.length > 300) M.splice(0, M.length - 300); await chrome.storage.local.set({ led }); }); liveLedger(); }
  } finally { SYNCING.delete(k); }
}
/* ---- Share PnL: the card data for share/share.html (HAKI's share card). The coin's name / picture / price history come from
   GeckoTerminal (public, no key); without it the line is drawn from your own fills. Nothing is posted anywhere from here. ---- */
const GT = 'https://api.geckoterminal.com/api/v2/networks/solana';
const gtGet = async u => { const r = await fetch(GT + u, { headers: { accept: 'application/json' } }); if (!r.ok) throw new Error('gt ' + r.status); return r.json(); };
async function dataUri(u) {   /* the coin picture as data: (the card is exported as one image, so it can not point outside) */
  try {
    if (!/^https:\/\//i.test(String(u || ''))) return '';   /* 3.21.5 security: https only, 6 s, never more than 3 MB read */
    const ac = new AbortController(), tm = setTimeout(() => ac.abort(), 6000);
    const r = await fetch(u, { signal: ac.signal }).finally(() => clearTimeout(tm)); if (!r.ok) return ''; const t = (r.headers.get('content-type') || 'image/png').split(';')[0]; if (!/^image\//.test(t)) return '';
    if (+r.headers.get('content-length') > 3e6) return '';
    const rd = r.body.getReader(), parts = []; let n = 0;
    for (;;) { const { done, value } = await rd.read(); if (done) break; n += value.length; if (n > 3e6) { ac.abort(); return ''; } parts.push(value); }
    const b = new Uint8Array(n); { let o = 0; for (const p of parts) { b.set(p, o); o += p.length; } }
    let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
    return 'data:' + t + ';base64,' + btoa(s);
  } catch (_) { return ''; }
}
const COIN = new Map(), LINE = new Map();   /* mint -> {info + logo data URI, t}; line key -> {line, t} */
/* 3.46.0 (list marks, "own website"): when a coin's website domain was registered, from its registry's public RDAP answer (the registry
   found through IANA's list, kept 7 days; every answer kept). Only the domain name is sent; at most 3 asked at once */
let RDB = null, RDN = 0; const DAQ = new Map(), RDW = [];
async function rdapBase(tld) {
  if (!RDB) { const { rdapB } = await chrome.storage.local.get({ rdapB: null });
    if (rdapB && rdapB.m && Date.now() - rdapB.t < 7 * 86400e3) RDB = rdapB.m;
    else { const j = await fetch('https://data.iana.org/rdap/dns.json', { signal: AbortSignal.timeout(8000) }).then(r => r.json()); const m = {};
      for (const [tl, u] of j.services || []) for (const t of tl) if (/^https:\/\//.test(u[0] || '')) m[t] = u[0];
      RDB = m; await chrome.storage.local.set({ rdapB: { t: Date.now(), m } }); } }
  return RDB[tld] || null;
}
async function domAge(d) {
  d = String(d || '').toLowerCase(); if (d.length > 80 || !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(d)) return { t: 0 };
  const { doms = {} } = await chrome.storage.local.get({ doms: {} }), k = doms[d]; if (k && (k.t > 0 || Date.now() - k.at < 86400e3)) return { t: k.t };
  if (DAQ.has(d)) return DAQ.get(d);
  const p = (async () => {
    while (RDN >= 3) await new Promise(z => RDW.push(z)); RDN++; let t = 0, ok = false;
    try { const base = await rdapBase(d.split('.').pop());
      if (!base) ok = true;
      else { const r = await fetch(base.replace(/\/?$/, '/') + 'domain/' + d, { headers: { accept: 'application/rdap+json' }, signal: AbortSignal.timeout(8000) });
        if (r.ok) { const j = await r.json(), e = (j.events || []).find(x => x.eventAction === 'registration'); t = e ? Date.parse(e.eventDate) || 0 : 0; ok = true; } else if (r.status === 404) ok = true; }
    } catch (_) {} finally { RDN--; const w = RDW.shift(); if (w) w(); }
    if (ok) await MUT(async () => { const { doms: D = {} } = await chrome.storage.local.get({ doms: {} }); D[d] = { t, at: Date.now() };
      const ks = Object.keys(D); for (const x of ks.slice(0, Math.max(0, ks.length - 3000))) delete D[x]; await chrome.storage.local.set({ doms: D }); });
    return { t, ok };
  })();
  DAQ.set(d, p); p.finally(() => DAQ.delete(d)); return p;
}
async function coinFull(mint) {   /* name / picture / pool, kept 30 min (the picture as data: for the exported card) */
  const h = COIN.get(mint); if (h && (h.p || Date.now() - h.t < 1800e3)) return h.p || h;
  const p = (async () => { const i = await coinInfo(mint); i.logo = i.image ? await dataUri(i.image) : ''; const r = Object.assign(i, { t: Date.now() }); COIN.set(mint, r); return r; })();
  COIN.set(mint, { p }); try { return await p; } catch (e) { COIN.delete(mint); throw e; }
}
async function coinInfo(mint) {
  let o = { ticker: '', name: '', image: '', pool: '' };
  try {
    const j = await gtGet('/tokens/' + mint + '?include=top_pools'), a = (j.data || {}).attributes || {}, tp = ((((j.data || {}).relationships || {}).top_pools || {}).data || [])[0];
    o = { ticker: a.symbol || '', name: a.name || '', image: a.image_url && !/missing/.test(a.image_url) ? a.image_url : '', pool: tp ? String(tp.id).replace(/^solana_/, '') : '' };
  } catch (_) {}
  /* 3.19.1 (owner: the card showed "J" instead of the coin): a fresh pump.fun coin is not on GeckoTerminal yet; Jupiter has its icon */
  if (!o.image || !o.name) try {
    const r = await fetch('https://lite-api.jup.ag/tokens/v2/search?query=' + mint), L = await r.json(), t = Array.isArray(L) ? L.find(x => x.id === mint) || L[0] : null;
    if (t) { o.image = o.image || t.icon || ''; o.name = o.name || t.name || ''; o.ticker = o.ticker || t.symbol || ''; }
  } catch (_) {}
  return o;
}
/* the price line over the holding time (with a margin on both sides) and where each fill sits on it */
async function priceLine(pool, L, from, to, cur) {
  const N = 120, span = Math.max(60e3, to - from), t0 = from - Math.max(span * .25, 5 * 60e3), t1 = to + (to >= Date.now() - 60e3 ? 0 : Math.max(span * .25, 5 * 60e3));
  let pts = [];
  if (pool) {
    const W = t1 - t0, [tf, ag, sec] = W <= 16 * 3600e3 ? ['minute', 1, 60] : W <= 3 * 86400e3 ? ['minute', 5, 300] : W <= 10 * 86400e3 ? ['minute', 15, 900] : ['hour', 1, 3600];
    try {
      const j = await gtGet(`/pools/${pool}/ohlcv/${tf}?aggregate=${ag}&limit=1000&currency=usd&token=base&before_timestamp=${Math.ceil(t1 / 1000) + sec}`);
      pts = (((j.data || {}).attributes || {}).ohlcv_list || []).map(r => [r[0] * 1000, +r[4]]).filter(p => p[1] > 0 && p[0] >= t0 - sec * 1000).sort((a, b) => a[0] - b[0]);
    } catch (_) { pts = []; }
  }
  if (pts.length < 3) {   /* not indexed yet: the fills' own prices (SOL per token) and the price now */
    pts = L.filter(e => e.tok && e.tok !== '0' && e.sol > 0).map(e => [e.t, e.sol / (Math.abs(Number(e.tok)) / 10 ** (e.dec || 6))]);
    if (cur > 0) pts.push([Date.now(), cur]);
    pts.sort((a, b) => a[0] - b[0]);
  }
  if (!pts.length) return { chart: Array(N).fill(1), trades: [] };
  const a = Math.min(t0, pts[0][0]), b = Math.max(t1, pts[pts.length - 1][0]), chart = [];
  for (let i = 0, k = 0; i < N; i++) {   /* straight lines between the known prices (flat before the first / after the last) */
    const t = a + (b - a) * i / (N - 1); while (k + 1 < pts.length && pts[k + 1][0] <= t) k++;
    const p0 = pts[k], p1 = pts[k + 1], v = t <= pts[0][0] ? pts[0][1] : !p1 ? p0[1] : p0[1] + (p1[1] - p0[1]) * (t - p0[0]) / Math.max(1, p1[0] - p0[0]);
    chart.push(+v.toPrecision(6));
  }
  const trades = [];
  for (const e of L) { const i = Math.max(0, Math.min(N - 1, Math.round((e.t - a) / (b - a) * (N - 1)))), s = e.side === 'buy' ? 'b' : 's';
    if (!trades.some(x => x.side === s && Math.abs(x.i - i) <= 3)) trades.push({ i, side: s }); }
  return { chart, trades: trades.slice(-10) };
}
const heldFor = ms => { const m = Math.max(1, Math.round(ms / 60e3)); return m < 60 ? m + 'm' : m < 1440 ? Math.floor(m / 60) + 'h ' + (m % 60) + 'm' : Math.floor(m / 1440) + 'd ' + Math.floor(m % 1440 / 60) + 'h'; };
/* quick: only what is already here (the panel's position, cached name / picture / line) -> the window opens at once; the full pass
   fills in what was missing and the window updates by itself */
async function shareData(c, pubs, a, isMint, title, opt = {}) {
  const lp = opt.p && opt.p.mint && opt.p.raw != null ? opt.p : null;
  const p = lp || await posAll(c, a, isMint, pubs);
  const L = (await ledOf(p.mint, pubs)).sort((x, y) => x.t - y.t);
  if (!L.length) throw new Error('no trades on this coin from ' + (pubs.length > 1 ? 'these wallets' : 'this wallet') + ' yet');
  const ch = COIN.get(p.mint), have = ch && !ch.p ? ch : null;
  const [x, usd, info] = await Promise.all([Promise.resolve(SOLX.pnlOf(L, p.value_sol)), SOLX.solUsd().catch(() => null),
    opt.quick ? Promise.resolve(have || { ticker: '', name: '', logo: '', pool: '' }) : coinFull(p.mint).catch(() => ({ ticker: '', name: '', logo: '', pool: '' }))]);
  const open = +p.raw > 0 && x.hold > 0.00001, first = L[0].t, end = open ? Date.now() : L[L.length - 1].t;
  const cur = +p.raw > 0 ? x.hold / (Number(p.raw) / 10 ** (p.dec || 6)) : 0;
  const lk = p.mint + '|' + pubs.join(',') + '|' + L.length + '|' + open, lc = LINE.get(lk);
  let line = lc && Date.now() - lc.t < 90e3 ? lc.line : null; const cached = !!line;   /* the real line from a moment ago (hover) */
  if (!line) {
    if (opt.quick) line = await priceLine('', L, first, end, cur);   /* the fills' own prices for now */
    else { line = await priceLine(info.pool, L, first, end, cur); LINE.set(lk, { line, t: Date.now() }); }
  }
  const full = cached;
  const ticker = info.ticker || (String(title || '').match(/^\s*\$?([A-Za-z0-9]{1,12})\b/) || [])[1] || p.mint.slice(0, 4);
  const U = v => usd ? v * usd : null, net = x.net;
  return { a: p.mint, at: Date.now(), done: !opt.quick || (full && !!have), ticker, name: info.name, chain: 'SOL', logo: info.logo || '', open,
    pnlBnb: +net.toFixed(6), pnlUsd: usd ? +(net * usd).toFixed(2) : null, pnlPct: x.netPct != null ? +x.netPct.toFixed(1) : 0,
    boughtBnb: x.bought, soldBnb: x.sold, holdBnb: x.hold, boughtUsd: U(x.bought), soldUsd: U(x.sold), holdUsd: U(x.hold),
    gasBnb: x.gas, gasUsd: U(x.gas), gross: { boughtUsd: U(x.bought), soldUsd: U(x.sold), holdUsd: U(x.hold), boughtBnb: x.bought, soldBnb: x.sold, holdBnb: x.hold },
    held: heldFor(end - first), chart: line.chart, trades: line.trades, user: { name: '', x: '', avatar: '' }, ref: '', brandX: 'haki', brandSite: 'hakitrade.com' };
}
/* 3.12.15 (owner: "daily PnL I can share, daily / weekly etc."): realized PnL of every trade the extension knows (panel trades and
   the Axiom-button trades it read from the chain), per period. Per coin in time order: a buy adds its SOL to the cost of the tokens held,
   a sell realizes (SOL out - the average cost of the tokens sold); network fees + tips of the period's trades are taken off (net, like the
   coin card). A sell of tokens bought before the ledger knew the coin has no cost to compare with and is left out. */
async function pnlPeriods() {
  const { led = {} } = await chrome.storage.local.get({ led: {} }), d0 = new Date(); d0.setHours(0, 0, 0, 0);
  const P = { today: { from: d0.getTime() }, week: { from: Date.now() - 7 * 86400e3 }, all: { from: 0 } };
  for (const p of Object.values(P)) Object.assign(p, { pnl: 0, gas: 0, basis: 0, buys: 0, sells: 0, coins: new Map() });
  for (const [mint, L0] of Object.entries(led)) {
    const L = (L0 || []).filter(e => e && e.t).sort((x, y) => x.t - y.t); let held = 0, cost = 0;
    for (const e of L) {
      let tk = 0; try { tk = Math.abs(Number(BigInt(e.tok || 0))); } catch (_) { tk = 0; }
      let real = null, bas = 0;
      if (e.side === 'buy') { held += tk; cost += +e.sol || 0; }
      else if (held > 0 && tk > 0) { const f = Math.min(1, tk / held); bas = cost * f; real = (+e.sol || 0) - bas; cost -= bas; held = Math.max(0, held - tk); if (held < 1) { held = 0; cost = 0; } }
      for (const p of Object.values(P)) {
        if (e.t < p.from) continue;
        p.gas += +e.gas || 0; if (e.side === 'buy') p.buys++; else p.sells++;
        if (real == null) continue;
        p.pnl += real; p.basis += bas;
        const c = p.coins.get(mint) || { mint, pnl: 0, basis: 0, t: 0 }; c.pnl += real; c.basis += bas; c.t = Math.max(c.t, e.t); p.coins.set(mint, c);
      }
    }
  }
  for (const p of Object.values(P)) { p.pnl -= p.gas; p.pct = p.basis > 0 ? p.pnl / p.basis * 100 : 0; }
  return P;
}
async function periodCard(k) {
  const P = await pnlPeriods(), p = P[k] || P.today, usd = await SOLX.solUsd().catch(() => null), U = v => usd ? +(v * usd).toFixed(2) : null;
  const C = [...p.coins.values()].sort((x, y) => Math.abs(y.pnl) - Math.abs(x.pnl));
  if (!C.length && !p.buys) throw new Error('no trades ' + (k === 'today' ? 'today' : k === 'week' ? 'in the last 7 days' : 'yet'));
  const top = C.slice(0, 5), info = await Promise.all(top.map(c => Promise.race([coinFull(c.mint).catch(() => null), new Promise(z => setTimeout(z, 2500))])));
  const hm = t => { const d = new Date(t); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
  const md = t => new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  const rows = C.map((c, i) => ({ t: k === 'today' ? hm(c.t) : md(c.t), ticker: (i < 5 && info[i] && info[i].ticker) || c.mint.slice(0, 4), bnb: +c.pnl.toFixed(6), usd: U(c.pnl), pct: c.basis > 0 ? +(c.pnl / c.basis * 100).toFixed(1) : 0 }));
  const now = new Date(), first = C.length ? Math.min(...C.map(c => c.t)) : Date.now();
  const date = k === 'today' ? now.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }).replace(',', '')
    : md(k === 'week' ? Date.now() - 6 * 86400e3 : first) + ' – ' + md(Date.now()) + ' ' + now.getFullYear();
  const prof = C.filter(c => c.pnl > 0).reduce((s, c) => s + c.pnl, 0), loss = C.filter(c => c.pnl < 0).reduce((s, c) => s + c.pnl, 0);
  return { kind: '1d', a: 'period:' + k, k, ticker: k === 'today' ? 'Today' : k === 'week' ? '7 days' : 'All time', range: k === 'today' ? 'Today' : k === 'week' ? 'Last 7 days' : 'All time',
    badge: k === 'today' ? String(now.getDate()) : k === 'week' ? '7D' : 'ALL', date, chain: 'SOL', at: Date.now(), done: true,
    pnlBnb: +p.pnl.toFixed(6), pnlUsd: U(p.pnl), pnlPct: +p.pct.toFixed(1), profitBnb: prof, profitUsd: U(prof), lossBnb: loss, lossUsd: U(loss),
    buys: p.buys, sells: p.sells, rows, user: { name: '', x: '', avatar: '' }, ref: '', brandX: 'haki', brandSite: 'hakitrade.com' };
}
let SHARE_WIN = null;
/* 3.21.2: the card over the open Axiom / GMGN / Terminal tab (the same window as the panel's Share); false = no such tab */
async function shareOnPage() {
  try {
    const w = await chrome.windows.getLastFocused({ windowTypes: ['normal'] }); const [t] = await chrome.tabs.query({ active: true, windowId: w.id });
    if (!t) return false;
    const r = await chrome.tabs.sendMessage(t.id, { shareShow: true }, { frameId: 0 }); if (!r || !r.ok) return false;
    await chrome.windows.update(w.id, { focused: true }); return true;
  } catch (_) { return false; }
}
async function openShare(d) {
  await chrome.storage.session.set({ share: d });
  if (SHARE_WIN != null) { try { await chrome.windows.update(SHARE_WIN, { focused: true }); return; } catch (_) { SHARE_WIN = null; } }
  const w = await chrome.windows.create({ url: chrome.runtime.getURL('share/share.html'), type: 'popup', width: 856, height: 852, focused: true });
  SHARE_WIN = w.id;
}
let SET_WIN = null;
chrome.windows.onRemoved.addListener(id => { if (id === SHARE_WIN) SHARE_WIN = null; if (id === SET_WIN) SET_WIN = null; });
/* ---- Auto sell: Safe trade (2x -> initials back), take profit, stop loss, trailing stop. Every coin held in the trading wallets is
   checked every 2 s against its average entry price (this position's buys); each rule fires once per position (a new position after
   selling out starts fresh). Runs while Chrome is open; the sell goes out like a panel click (all trading wallets, the preset's sell
   settings, one automatic retry). ---- */
const AUTO_DEF = { safe: false, tp: { on: false, at: 100, pct: 50, by: 'pct', mc: 30000 }, sl: { on: false, at: 30, pct: 100, by: 'pct', mc: 5000 }, tr: { on: false, at: 25, pct: 100, by: 'pct', mc: 0 } };   /* by: 'pct' from the entry | 'mc' market cap in $ */
async function autoCfg() {
  const { auto } = await chrome.storage.local.get({ auto: null }), a = auto || {}, r = { safe: !!a.safe };
  for (const k of ['tp', 'sl', 'tr']) { const d = AUTO_DEF[k], x = a[k] || {}; r[k] = { on: !!x.on, at: +x.at > 0 ? +x.at : d.at, pct: +x.pct > 0 ? Math.min(100, +x.pct) : d.pct, by: k !== 'tr' && x.by === 'mc' ? 'mc' : 'pct', mc: +x.mc >= 100 ? +x.mc : d.mc }; }
  return r;
}
const AUTO = { busy: false, quiet: new Map() };   /* quiet: mint -> until (no tokens there: do not ask the node every tick) */
async function autoTick() {
  if (AUTO.busy) return; AUTO.busy = true;
  try {
    const A = await autoCfg(); if (!A.safe && !A.tp.on && !A.sl.on && !A.tr.on) return;
    const K = await seedsAll(), pubs = (await selected()).filter(w => K[w.pub]).map(w => w.pub); if (!pubs.length) return;
    const c = await cfg(), { led = {}, afired = {} } = await chrome.storage.local.get({ led: {}, afired: {} }), w1 = await legacyW(), P = new Set(pubs);
    const usd = (A.tp.on && A.tp.by === 'mc') || (A.sl.on && A.sl.by === 'mc') ? await SOLX.solUsd().catch(() => null) : null;
    let ch = false;
    for (const [mint, all] of Object.entries(led)) {
      const L = all.filter(e => P.has(e.w || w1) && e.tok).sort((a, b) => a.t - b.t);
      let net = 0n, start = 0; L.forEach((e, i) => { const prev = net; net += BigInt(e.tok); if (prev <= 0n && net > 0n) start = i; });
      if (net <= 0n) { if (afired[mint]) { delete afired[mint]; ch = true; } continue; }
      if ((AUTO.quiet.get(mint) || 0) > Date.now()) continue;
      const seg = L.slice(start), dec = (seg.find(e => e.dec != null) || {}).dec ?? 6;
      let bS = 0, bT = 0, sS = 0; for (const e of seg) { if (e.side === 'buy') { bS += e.sol; bT += Number(BigInt(e.tok)) / 10 ** dec; } else sS += e.sol; }
      if (!(bS > 0 && bT > 0)) continue;
      const p = await posAll(c, mint, true, pubs).catch(() => null);
      if (!p || !(+p.raw > 0) || !(p.value_sol > 0)) { AUTO.quiet.set(mint, Date.now() + 300e3); continue; }   /* sold elsewhere / not readable */
      const x = (p.value_sol / (Number(BigInt(p.raw)) / 10 ** p.dec)) / (bS / bT);   /* price now / average entry */
      let f = afired[mint]; if (!f || f.open !== seg[0].t) { f = afired[mint] = { open: seg[0].t, peak: x }; ch = true; }
      if (x > (f.peak || 0)) { f.peak = x; ch = true; }
      if (f.err && Date.now() - f.err < 15000) continue;
      const mcNow = usd > 0 && p.mc_sol > 0 ? p.mc_sol * usd : 0;
      const fire = SOLX.autoRule(A, f, x, bS - sS, p.value_sol, mcNow > 0 ? { now: mcNow, entry: mcNow / x } : null);
      if (fire && fire[0] === 'safe-done') { f.safe = Date.now(); ch = true; continue; }   /* the initials are already out */
      if (!fire) continue;
      f[fire[0]] = Date.now(); await chrome.storage.local.set({ afired }); ch = false;
      autoSell(mint, fire, x).catch(() => {});
    }
    if (ch) await chrome.storage.local.set({ afired });
  } catch (_) {} finally { AUTO.busy = false; }
}
async function autoSell(mint, [kind, pct, label], x) {
  const say = o => { for (const p of LIVE.ports) p.say({ auto: Object.assign({ kind, label, mint, x: +x.toFixed(2) }, o) }); };
  pct = Math.max(1, Math.round(pct * 10) / 10);
  const r = await handle({ op: 'trade', arg: { side: 'sell', a: mint, pct, isMint: true, key: 'auto-' + kind + '-' + mint.slice(0, 8) + '-' + Date.now() } }).catch(e => ({ err: String((e && e.message) || e) }));
  if (r.err) {
    const { afired = {} } = await chrome.storage.local.get({ afired: {} }); if (afired[mint]) { afired[mint][kind] = 0; afired[mint].err = Date.now(); await chrome.storage.local.set({ afired }); }
    say({ st: 'failed', why: r.err.slice(0, 160) }); return;
  }
  say({ st: 'sent', pct, ms: r.ms });
  const go = (r.list || [r]).filter(y => y.sig && !y.err);
  const res = await Promise.all(go.map(y => autoWatch(y.sig)));
  const ok = res.filter(y => y.ok).length;
  say({ st: ok ? 'landed' : 'failed', pct, n: ok, of: go.length, why: res.filter(y => !y.ok).map(y => y.why).join('; ').slice(0, 160) });
}
async function autoWatch(sig) {   /* like the panel's watch: follows the automatic retry */
  for (let t0 = Date.now(); Date.now() - t0 < 45000;) {
    await new Promise(r => setTimeout(r, 400));
    const r = await handle({ op: 'tx', arg: { sig } }).catch(() => ({ st: 'pending' }));
    if (r.st === 'retry') { sig = r.sig; t0 = Date.now(); continue; }
    if (r.st === 'failed') return { ok: false, why: r.why || 'failed' };
    if (r.st === 'confirmed' || r.st === 'finalized' || r.st === 'processed') return { ok: true };
  }
  return { ok: false, why: 'not landed in 45 s' };
}
setInterval(autoTick, 2000);
/* 3.14.3 (owner 1122: "where is Safe trade on BSC"): the same Auto sell rules (Safe 2x, take profit, stop loss, trailing) for BSC coins
   held from the panel. The ledger 'bled' (token -> BNB in / out); x = what the holding is worth now / the BNB still in it (in - out).
   Sold through the BSC engine; the sale goes into the ledger from its quote once the receipt is there. */
const BAUTO = { busy: false, quiet: new Map() };
async function bscAutoTick() {
  if (BAUTO.busy) return; BAUTO.busy = true;
  try {
    const A = await autoCfg(); if (!A.safe && !A.tp.on && !A.sl.on && !A.tr.on) return;
    const BS = await bselected(), BK0 = await bseedsAll(); if (!BS.some(w => BK0[w.addr])) return; const mes = BS.map(w => w.addr);   /* 3.43.0: the ticked wallets */
    const { bled = {}, bafired = {} } = await chrome.storage.local.get({ bled: {}, bafired: {} }); let ch = false;
    for (const [tok, L] of Object.entries(bled)) {
      const basis = (+L.in || 0) - (+L.out || 0);
      if ((BAUTO.quiet.get(tok) || 0) > Date.now()) continue;
      const p = await BSC.positionMany(tok, mes).catch(() => null);
      if (!p || BigInt(p.raw || '0') <= 0n || !(p.value_bnb > 0)) { if (bafired[tok]) { delete bafired[tok]; ch = true; } BAUTO.quiet.set(tok, Date.now() + 60e3); continue; }
      if (!(basis > 0) && !A.tr.on) continue;
      const x = basis > 0 ? p.value_bnb / basis : (bafired[tok] && bafired[tok].peak) || 1;
      let f = bafired[tok]; if (!f || f.open !== L.nb) { f = bafired[tok] = { open: L.nb, peak: x }; ch = true; }
      if (x > (f.peak || 0)) { f.peak = x; ch = true; }
      if (f.err && Date.now() - f.err < 15000) continue;
      const fire = SOLX.autoRule(A, f, x, Math.max(0, basis), p.value_bnb, null);
      if (fire && fire[0] === 'safe-done') { f.safe = Date.now(); ch = true; continue; }
      if (!fire) continue;
      f[fire[0]] = Date.now(); await chrome.storage.local.set({ bafired }); ch = false;
      bscAutoSell(tok, fire, x).catch(() => {});
    }
    if (ch) await chrome.storage.local.set({ bafired });
  } catch (_) {} finally { BAUTO.busy = false; }
}
async function bscAutoSell(tok, [kind, pct, label], x) {
  const say = o => { for (const p of LIVE.ports) p.say({ auto: Object.assign({ kind, label: label + ' (BSC)', mint: tok, x: +x.toFixed(2) }, o) }); };
  pct = Math.max(1, Math.round(pct * 10) / 10);
  const r = await handle({ op: 'bscTrade', arg: { side: 'sell', token: tok, pct } }).catch(e => ({ err: String((e && e.message) || e) }));
  if (r.err) { const { bafired = {} } = await chrome.storage.local.get({ bafired: {} }); if (bafired[tok]) { bafired[tok][kind] = 0; bafired[tok].err = Date.now(); await chrome.storage.local.set({ bafired }); } say({ st: 'failed', why: r.err.slice(0, 160) }); return; }
  say({ st: 'sent', pct });
  const T = r.list ? r.list.filter(x => x.hash) : [r], px = +r.px || 0;   /* 3.43.0: several wallets: each sale booked once its block is in */
  const one = async x => { for (let i = 0; i < 60; i++) {
    await new Promise(z => setTimeout(z, 500)); const s = await BSC.receipt(x.hash).catch(() => ({ st: 'pending' }));
    if (s.st === 'confirmed') { await bledDo(async () => { const { bled = {} } = await chrome.storage.local.get({ bled: {} }); const L = Object.assign({ in: 0, out: 0, nb: 0, ns: 0 }, bled[tok]); const ob = Number(BigInt(x.out || 0)) / 1e18; if (px > 0) { if (L.uin == null) { L.uin = L.in * px; L.uout = L.out * px; } L.uout += ob * px; } L.out += ob; L.ns++;   /* 3.34.0: the $ ledger too */ bled[tok] = L; await chrome.storage.local.set({ bled }); }); return 'landed'; }
    if (s.st === 'failed') return 'failed'; } return 'pending'; };
  const R = await Promise.all(T.map(one));
  if (R.includes('landed')) say({ st: 'landed', pct }); else if (R.includes('failed')) say({ st: 'failed', why: 'failed on chain' });
}
setInterval(bscAutoTick, 3000);
try { chrome.alarms.create('auto', { periodInMinutes: 0.5 }); chrome.alarms.onAlarm.addListener(a => { if (a.name === 'auto') autoTick(); }); } catch (_) {}
/* after a confirmation the chain may need a moment to show the transaction: try again in the background, the panel updates by itself */
/* 3.29.26: it kept trying for ~10 s only; a trade not readable by then waited for the panel to be opened again. Now until it is booked or
   dropped (3 min, book): every 0.4 s, then every 1 s, then every 3 s */
function bookSoon(c, pub, sig) {   /* pub: only the fallback; a pending trade knows its wallet */ let n = 0; const go = async () => { const { pend = {} } = await chrome.storage.session.get({ pend: {} }); if (!pend[sig] || n++ > 120) return; await book(c, pub, sig).catch(() => {}); setTimeout(go, n < 15 ? 400 : n < 45 ? 1000 : 3000); }; setTimeout(go, 250); }
const RB = new Map();   /* sig -> signed transaction, sent again every 1.5 s until the chain shows it (25 s max) */

/* 3.12.3 the new wallets of Multi (hidden: not in the wallet list). Their keys are encrypted with a key of their own (a non-extractable
   WebCrypto key in IndexedDB 'hk-lw'; Lock does not wipe it, so the creator fees can still be claimed). Every 30 min the worker claims
   each coin's creator fees once they are worth it (>= 0.002 SOL): the launch wallet pays the fee, everything goes to the wallet chosen
   in Settings (Claimed fees go to), one of your own. Wallets older than 14 days with nothing to claim are dropped. */
function lwDb() { return new Promise((res, rej) => { const r = indexedDB.open('hk-lw', 1); r.onupgradeneeded = () => r.result.createObjectStore('k'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); }
async function lwKey() {
  const db = await lwDb(), get = () => new Promise((res, rej) => { const q = db.transaction('k').objectStore('k').get('key'); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
  let k = await get(); if (k) return k;
  k = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  await new Promise((res, rej) => { const tx = db.transaction('k', 'readwrite'); tx.objectStore('k').put(k, 'key'); tx.oncomplete = res; tx.onerror = () => rej(tx.error); }); return k;
}
async function lwLoad() { const { lwBox = null } = await chrome.storage.local.get({ lwBox: null }); if (!lwBox) return [];
  return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: SOLX.unb64(lwBox.iv) }, await lwKey(), SOLX.unb64(lwBox.ct)))); }
async function lwSave(L) { const iv = crypto.getRandomValues(new Uint8Array(12)), ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await lwKey(), new TextEncoder().encode(JSON.stringify(L))));
  await chrome.storage.local.set({ lwBox: { iv: SOLX.b64(iv), ct: SOLX.b64(ct) } }); }
let LWQ = Promise.resolve();   /* one writer at a time */
const lwAdd = (F, meta) => (LWQ = LWQ.then(async () => { const L = await lwLoad(); for (const f of F) L.push({ pub: f.pub, seed: SOLX.b64(f.seed), sym: meta.symbol, t: Date.now() }); await lwSave(L); }));
let LWC = false;
async function lwClaim() {
  if (LWC) return; LWC = true;
  try {
    const c = await cfg(), W = await walletsAll(), K = await seedsAll(), payer = W.find(w => w.pub === c.spamW) || W[0], to = W.find(w => w.pub === c.feeTo && K[w.pub]) || payer;   /* 3.21.5: an unlocked wallet of yours */
    if (!payer || !K[payer.pub]) return;
    const L = await lwLoad(); if (!L.length) return;
    const url = rpcUrl(c), keepL = []; let got = 0;
    for (const x of L) {
      let r = null; try { r = await SOLX.claimFresh(SOLX.unb64(x.seed), x.pub, SOLX.unb64(K[payer.pub]), payer.pub, to.pub, url); } catch (_) {}
      if (r) { got += r.lamports; x.claimed = (x.claimed || 0) + r.lamports; x.last = Date.now(); }
      if (Date.now() - (x.last || x.t) < 14 * 86400000) keepL.push(x);
    }
    await (LWQ = LWQ.then(async () => { const cur = await lwLoad(), have = new Set(L.map(x => x.pub)); await lwSave(keepL.concat(cur.filter(x => !have.has(x.pub)))); }));
    if (got) { const { lwGot = 0 } = await chrome.storage.local.get({ lwGot: 0 }); await chrome.storage.local.set({ lwGot: lwGot + got }); }
  } finally { LWC = false; }
}
try { chrome.alarms.create('lwClaim', { periodInMinutes: 30 }); chrome.alarms.onAlarm.addListener(a => { if (a.name === 'lwClaim') lwClaim(); }); } catch (_) {}

const OGR = new Map();   /* mint -> {t, p}: OG answers */
async function handle(m) {
  const a = m.arg || {}, c = await cfg();
  if (m.op === 'tele') { const k = String(a.kind || ''); if (/^(sol|bsc)_(fail|slow)$/.test(k)) teleErr(k, String(a.msg || '').slice(0, 400)); return { ok: true }; }   /* 3.43.7: the panel's failed / slow trade lines */
  if (m.op === 'cfg') { const b = await box(), u = await unlocked(), S = await selected(); return { upd: UPD, soru: !!c.soru, bscBuys: c.bscBuys, bscBuys2: c.bscBuys2, usdBuy: !!c.usdBuy, solBase: ['USDC', 'USD1'].includes(c.solBase) ? c.solBase : '', bscBase: ['USDT', 'USDC', 'USD1'].includes(c.bscBase) ? c.bscBase : '', usdBuys: c.usdBuys, usdBuys2: c.usdBuys2, buys2: c.buys2, sells2: c.sells2, bscSlip: c.bscSlip, bscGwei: c.bscGwei, buys: c.buys, sells: c.sells, quick: c.quick, slip: c.slip, presets: c.presets, preset: c.preset, sellExact: c.sellExact !== false, exactTol: Math.max(0.5, +c.exactTol || 2), exactTolBuy: Math.max(0.5, +c.exactTolBuy || 5), hk: !!c.hk, snipe: typeof SNIPE !== 'undefined', autoSlip: false, hkMod: c.hkMod, hkBuy: c.hkBuy, hkSell: c.hkSell, pulse: c.pulse, fvMode: c.fvMode, b0: c.b0 !== false, siteMode: c.siteMode, sound: c.sound !== false, vol: +c.vol, ui: Math.min(1, Math.max(0.6, +c.ui || 1)), pz: Math.min(1.5, Math.max(0.75, +c.pz || 1)), ready: !!(b && u), wallet: b ? b.pub : '', nw: S.length, cTexts: c.cTexts, cAuto: !!c.cAuto, cMin: c.cMin }; }
  if (m.op === 'wallets') {   /* the list with balances (panel menu, settings); 3.15.0 with a = the coin on the page: how much of it each wallet holds */
    const W = await walletsAll(), S = new Set((await selected()).map(w => w.pub)), K = await seedsAll(), url = rpcUrl(c);
    const mint = a && a.a && !/^0x/i.test(a.a) ? await SOLX.mintOf(a.a, url, !!a.isMint).catch(() => null) : null;
    const [bal, tok, sym] = await Promise.all([
      Promise.all(W.map(w => SOLX.balance(w.pub, url).then(v => v / 1e9).catch(() => null))),
      mint ? Promise.all(W.map(w => SOLX.tokBal(w.pub, mint, url).then(t => t.dec != null ? Number(t.raw) / 10 ** t.dec : 0).catch(() => null))) : [],
      mint ? symOf(mint, url) : null]);
    return { keep: await keepOn(), list: W.map((w, i) => ({ pub: w.pub, label: w.label || 'Wallet ' + (i + 1), sel: S.has(w.pub), open: !!K[w.pub], sol: bal[i], tok: mint ? tok[i] : null, sym })) };
  }
  if (m.op === 'consolidate' || m.op === 'split') {   /* 3.15.0 (owner: like Axiom / GMGN): SOL between your own wallets only, as 'move' */
    const W = await walletsAll(), K = await seedsAll(), url = rpcUrl(c), RENT = 890880, FEE = 5100;
    const send1 = (f, t, lam) => SOLX.moveSol(SOLX.unb64(K[f.pub]), f.pub, t.pub, lam, url).then(sig => ({ label: m.op === 'split' ? t.label : f.label, sig, sol: lam / 1e9 }), e => ({ label: m.op === 'split' ? t.label : f.label, err: String((e && e.message) || e).slice(0, 80) }));
    let list;
    if (m.op === 'consolidate') {   /* every other unlocked wallet sends all its SOL to a.to */
      const t = W.find(w => w.pub === a.to && K[w.pub]); if (!t) throw new Error('choose one of your unlocked wallets');   /* 3.21.5 security */
      const src = W.filter(w => w !== t && K[w.pub]), bal = await Promise.all(src.map(w => SOLX.balance(w.pub, url).catch(() => 0))), dst = await SOLX.balance(t.pub, url).catch(() => 0);
      const go = src.map((w, i) => [w, bal[i] - FEE]).filter(x => x[1] > 10000);
      if (!go.length) throw new Error('no other unlocked wallet holds SOL');
      if (dst + go.reduce((s, x) => s + x[1], 0) < RENT) throw new Error('too little SOL to move');
      list = await Promise.all(go.map(([w, lam]) => send1(w, t, lam)));
    } else {   /* a.from shares its SOL evenly with the wallets in a.to (it keeps one share) */
      const f = W.find(w => w.pub === a.from), to = (Array.isArray(a.to) ? a.to : []).map(p => W.find(w => w.pub === p)).filter(w => w && w !== f && K[w.pub]);   /* 3.21.5: unlocked ones only */
      if (!f || !to.length) throw new Error('pick a wallet and tick the wallets to split into');
      if (!K[f.pub]) throw new Error(f.label + ' is locked');
      const have = await SOLX.balance(f.pub, url), share = Math.floor((have - FEE * to.length) / (to.length + 1));
      if (!(share >= RENT)) throw new Error(f.label + ' has ' + (have / 1e9).toFixed(4) + ' SOL: too little to split ' + (to.length + 1) + ' ways');
      list = []; for (const t of to) list.push(await send1(f, t, share));
    }
    return { ok: true, list, sol: list.filter(x => x.sig).reduce((s, x) => s + x.sol, 0) };
  }
  if (m.op === 'tokConsolidate' || m.op === 'tokSplit') {   /* 3.36.0 (owner 1205, like the reference): the coin on the page between your own unlocked, ticked wallets */
    const W = await walletsAll(), K = await seedsAll(), S = new Set((await selected()).map(w => w.pub)), url = rpcUrl(c);
    const mint = a.a && !/^0x/i.test(a.a) ? await SOLX.mintOf(a.a, url, !!a.isMint).catch(() => null) : null; if (!mint) throw new Error('open a Solana coin first');
    const act = W.filter(w => (m.op === 'tokConsolidate' || S.has(w.pub)) && K[w.pub]);   /* 3.43.5 (owner): Consolidate takes the coin from every unlocked wallet, ticked or not; Split stays on the ticked ones */
    const raws = await Promise.all(act.map(w => SOLX.tokBal(w.pub, mint, url).then(t => BigInt(t.raw || 0)).catch(() => 0n)));
    const mv = (f, t, raw, close) => SOLX.moveTok(SOLX.unb64(K[f.pub]), f.pub, t.pub, mint, raw, url, close)
      .then(sig => ({ label: f.label + ' → ' + t.label, sig }), e => ({ label: f.label + ' → ' + t.label, err: String((e && e.message) || e).slice(0, 80) }));
    const lab = (w, i) => Object.assign({}, w, { label: w.label || 'Wallet ' + (W.indexOf(w) + 1) });
    let list = [];
    if (m.op === 'tokConsolidate') {   /* every other unlocked wallet that holds the coin sends all of it to a.to; its emptied token account is closed (rent back) */
      const t0 = W.find(w => w.pub === a.to && K[w.pub]); if (!t0) throw new Error('choose one of your unlocked wallets');
      const t = lab(t0), go = act.map((w, i) => [lab(w), raws[i]]).filter(([w, r]) => w.pub !== t.pub && r > 0n);
      if (!go.length) throw new Error('no other wallet holds this coin');
      list = await Promise.all(go.map(([w, r]) => mv(w, t, r, true)));
    } else {   /* the coin of the ticked wallets shared evenly between them, each share +-20 % so the wallets do not look alike */
      if (act.length < 2) throw new Error('tick at least two unlocked wallets');
      const T = raws.reduce((x, r) => x + r, 0n); if (T <= 0n) throw new Error('the ticked wallets hold none of this coin');
      const wt = act.map(() => BigInt(800 + Math.floor(Math.random() * 401))), ws = wt.reduce((x, v) => x + v, 0n);
      const tgt = wt.map(v => T * v / ws); tgt[0] += T - tgt.reduce((x, v) => x + v, 0n);
      const give = act.map((w, i) => [lab(w), raws[i] - tgt[i]]).filter(x => x[1] > 0n), take = act.map((w, i) => [lab(w), tgt[i] - raws[i]]).filter(x => x[1] > 0n);
      const min = T / 1000n, pairs = [];
      for (const g of give) for (const k of take) { if (g[1] <= 0n) break; const n = g[1] < k[1] ? g[1] : k[1]; if (n <= 0n) continue; g[1] -= n; k[1] -= n; if (n > min) pairs.push([g[0], k[0], n]); }
      if (!pairs.length) throw new Error('already split');
      list = await Promise.all(pairs.map(([f, t, n]) => mv(f, t, n, false)));
    }
    return { ok: true, list };
  }
  if (m.op === 'selWallets') {
    const W = await walletsAll(), want = (Array.isArray(a.pubs) ? a.pubs : []).filter(p => W.some(w => w.pub === p));
    if (!want.length) throw new Error('keep at least one wallet on');
    await chrome.storage.local.set({ sel: W.map(w => w.pub).filter(p => want.includes(p)) }); for (const p of LIVE.ports) p.resub(); return { ok: true };
  }
  if (m.op === 'autoCfg') return autoCfg();
  if (m.op === 'saveAuto') {   /* the panel's Auto sell section */
    const x = a || {}, n = (v, lo, hi, d) => { v = +String(v).replace(',', '.'); return v >= lo && v <= hi ? v : d; }, out = { safe: !!x.safe };
    for (const k of ['tp', 'sl', 'tr']) { const d = AUTO_DEF[k], y = x[k] || {}; out[k] = { on: !!y.on, at: n(y.at, 1, k === 'tp' ? 10000 : 99, d.at), pct: n(y.pct, 1, 100, d.pct), by: k !== 'tr' && y.by === 'mc' ? 'mc' : 'pct', mc: k === 'tr' ? 0 : n(y.mc, 100, 1e12, d.mc) }; }
    await chrome.storage.local.set({ auto: out }); autoTick(); return out;
  }
  if (m.op === 'savePanel') {
    const out = {}, n = (v, lo, hi) => { v = +String(v).replace(',', '.'); if (!(v >= lo && v <= hi)) throw new Error('out of range'); return Math.round(v * 1e9) / 1e9; };
    if (a.buys) { out.buys = a.buys.slice(0, 4).map(v => n(v, 0.0001, 100)); if (out.buys.length !== 4) throw new Error('4 buy amounts'); }
    if (a.sells) { out.sells = a.sells.slice(0, 4).map(v => n(v, 0.1, 100)); if (out.sells.length !== 4) throw new Error('4 sell amounts'); }
    if (a.buys2) { out.buys2 = a.buys2.slice(0, 4).map(v => n(v, 0.0001, 100)); if (out.buys2.length !== 4) throw new Error('4 buy amounts'); }   /* 3.16.0 second row */
    if (a.sells2) { out.sells2 = a.sells2.slice(0, 4).map(v => n(v, 0.1, 100)); if (out.sells2.length !== 4) throw new Error('4 sell amounts'); }
    if (a.presets) { if (!Array.isArray(a.presets) || a.presets.length !== 3) throw new Error('3 presets');
      out.presets = a.presets.map(p => ({ slip: n(p.slip, 0.1, 100), prio: n(p.prio, 0, 0.01), tip: n(p.tip, 0, SOLX.TIP_MAX), sslip: n(p.sslip, 0.1, 100), sprio: n(p.sprio, 0, 0.01), stip: n(p.stip, 0, SOLX.TIP_MAX) })); }
    await chrome.storage.local.set(out); return { ok: true };
  }
  if (m.op === 'calloutCheck') { const mint = /^0x[0-9a-f]{40}$/i.test(a.a || '') ? a.a : await SOLX.mintOf(a.a, rpcUrl(c), !!a.isMint), v = await pfElig(mint); return { v, left: (PFL.get(mint) || {}).left || 0 }; }
  if (m.op === 'callout') { const mint = /^0x[0-9a-f]{40}$/i.test(a.a || '') ? a.a : await SOLX.mintOf(a.a, rpcUrl(c), !!a.isMint);   /* 3.14.3: pump.fun takes BSC coins by their 0x address (x2 boost) */ const text = await coinFill(a.text, mint, c); return Object.assign({}, await pfCallout(mint, text, 45000, !!a.update), { text }); }   /* 3.44.0 {coin} */
  if (m.op === 'snipe') { if (typeof SNIPE === 'undefined') throw new Error('not in this build'); if (a.do === 'arm') await licGate(); return SNIPE.op(Object.assign({}, a, { set: undefined, reset: undefined }), c); }
  if (m.op === 'snipeCfg') { if (typeof SNIPE === 'undefined') throw new Error('not in this build'); return SNIPE.op(Object.assign({}, a, { do: 'cfg' }), c); }   /* settings window only (auto trading on / off) */
  if (m.op === 'lic') return a.check ? licHello(true, true) : a.force ? licHello(true) : licHello(false);
  if (m.op === 'licPay') {   /* popup only: pay from one of YOUR wallets to HAKI's address shown in the signed token (never an address from a page) */
    const s = await licHello(true); if (!s.treasury) throw new Error('Payments are not open yet');
    const K = await seedsAll(), W = await walletsAll(), w = W.find(x => x.pub === a.pub); if (!w || !K[w.pub]) throw new Error('Unlock this wallet first');
    const lam = Math.round(+s.pay * 1e9); if (!(lam > 0)) throw new Error('bad amount');
    const sig = await SOLX.paySol(SOLX.unb64(K[w.pub]), w.pub, s.treasury, lam, 'HAKI-' + s.code, rpcUrl(c));
    const r = await apiPost('/v1/paid', { id: await iid(), sig }); return Object.assign({ sig, credited: !!(r && r.ok) }, await licHello(true));
  }
  if (m.op === 'speedStats') {   /* 3.26.0: Settings -> Speed and fees -> Your speed */
    const H = SPD.h.filter(x => x.ok), med = L => { if (!L.length) return null; const s = [...L].sort((p, q) => p - q); return s[Math.floor(s.length / 2)]; };
    const k = [0, 1, 2].includes(+c.preset) ? +c.preset : 0, f0 = feeT0(c, 'buy'), f1 = feeT(c, 'buy');
    const saved = H.reduce((s, x) => s + (x.cap > 0 ? Math.max(0, x.cap - x.tip - x.prio) : 0), 0);
    return { n: H.length, clickMs: med(H.map(x => x.ms).filter(v => v > 0)), landMs: med(H.map(x => x.land)), next: H.length ? H.filter(x => x.slots <= 1).length / H.length : null,
      snd: SOLX.sndSrc(rpcUrl(c)),   /* 3.41.0: 'key' / 'rpc' / '' = Helius Sender off */
      slots: med(H.map(x => x.slots)), preset: k + 1, fac: SPD.f[k], tipNow: f1.tip, prioNow: f1.prio, tipCap: f0.tip, prioCap: f0.prio, saved, on: c.autoSpeed !== false,
      /* 3.39.1 Soru vs without: the key press to landed (a trade without Soru waited for the key to be let go: your usual press is added) */
      soru: (() => { const S1 = H.filter(x => x.so), S0 = H.filter(x => !x.so), tot = x => (+x.ms || 0) + x.land, press = med(S0.map(x => x.pd).filter(v => v > 0 && v < 3000));
        return { n: S1.length, t: med(S1.map(tot)), n0: S0.length, t0: med(S0.map(tot)), press, np: S0.filter(x => x.pd > 0).length }; })() };
  }
  if (m.op === 'paperSet') { await paperDo(async P => { if (a.reset) { P.sol = PAPER0.sol; P.bnb = PAPER0.bnb; P.pos = {}; } if (a.on != null) P.on = !!a.on; }); return paperGet(); }
  if (m.op === 'paperTrade') {   /* {side, a, isMint, v: SOL / BNB to buy or % to sell} */
    const isB = /^0x[0-9a-fA-F]{40}$/.test(String(a.a || ''));
    if (isB) {
      const r = await BSC.route(a.a); if (!BSC.ROUTES.includes(r.route)) throw new Error(r.why || 'no BNB market for this coin');
      const k = String(r.token).toLowerCase(), GASB = 0.00005, four = r.route === 'four' || r.route === 'four_x';
      if (a.side === 'buy') {
        const v = +a.v; if (!(v > 0 && v <= 1000)) throw new Error('amount must be above 0');
        const out = await BSC.quote(r, 'buy', BigInt(Math.round(v * 1e18))); if (!(out > 0n)) throw new Error('no quote for this trade');
        return paperDo(async P => { if (v + GASB > P.bnb + 1e-12) throw new Error('not enough paper BNB: ' + P.bnb.toFixed(4) + ' left (Reset it in the wallet menu)');
          const x = P.pos[k] || (P.pos[k] = { chain: 'bsc', raw: '0', dec: r.dec, in: 0, out: 0, nb: 0, ns: 0 });
          P.bnb -= v + GASB; x.raw = (BigInt(x.raw) + out).toString(); x.in += v + GASB; x.nb++; return { ok: true, paper: true, side: 'buy', got: Number(out) / 10 ** r.dec, cur: 'BNB', bal: P.bnb }; });
      }
      const P0 = await paperGet(), x0 = P0.pos[k], have = x0 ? BigInt(x0.raw) : 0n, pct = Math.max(0, Math.min(100, +a.v || 0));
      const amt = pct >= 100 ? have : have * BigInt(Math.round(pct * 100)) / 10000n; if (!(amt > 0n)) throw new Error('you hold none of this coin (paper)');
      const out = await BSC.quote(r, 'sell', four ? amt / 10n ** 9n * 10n ** 9n : amt), got = Math.max(0, Number(out) / 1e18 - GASB);
      return paperDo(async P => { const x = P.pos[k]; if (!x || BigInt(x.raw) < amt) throw new Error('you hold none of this coin (paper)');
        P.bnb += got; x.raw = (BigInt(x.raw) - amt).toString(); x.out += got; x.ns++; return { ok: true, paper: true, side: 'sell', got, cur: 'BNB', bal: P.bnb }; });
    }
    const url = rpcUrl(c), mint = await SOLX.mintOf(a.a, url, !!a.isMint);
    if (a.side === 'buy') {
      const v = +a.v, fe = (+c.prio || 0) + (+c.tip || 0); if (!(v > 0 && v <= 1000)) throw new Error('amount must be above 0');
      const { out, st } = await paperSolOut('buy', mint, BigInt(Math.round(v * 1e9)), url); if (!(out > 0n)) throw new Error('no tokens for this amount');
      return paperDo(async P => { if (v + fe > P.sol + 1e-12) throw new Error('not enough paper SOL: ' + P.sol.toFixed(4) + ' left (Reset it in the wallet menu)');
        const x = P.pos[mint] || (P.pos[mint] = { chain: 'sol', raw: '0', dec: st.dec, in: 0, out: 0, nb: 0, ns: 0 });
        P.sol -= v + fe; x.raw = (BigInt(x.raw) + out).toString(); x.in += v + fe; x.nb++; return { ok: true, paper: true, side: 'buy', got: Number(out) / 10 ** st.dec, cur: 'SOL', bal: P.sol }; });
    }
    const P0 = await paperGet(), x0 = P0.pos[mint], have = x0 ? BigInt(x0.raw) : 0n, pct = Math.max(0, Math.min(100, +a.v || 0));
    const amt = pct >= 100 ? have : have * BigInt(Math.round(pct * 100)) / 10000n; if (!(amt > 0n)) throw new Error('you hold none of this coin (paper)');
    const fe = (+c.sprio || 0) + (+c.stip || 0), { out } = await paperSolOut('sell', mint, amt, url), got = Math.max(0, Number(out) / 1e9 - fe);
    return paperDo(async P => { const x = P.pos[mint]; if (!x || BigInt(x.raw) < amt) throw new Error('you hold none of this coin (paper)');
      P.sol += got; x.raw = (BigInt(x.raw) - amt).toString(); x.out += got; x.ns++; return { ok: true, paper: true, side: 'sell', got, cur: 'SOL', bal: P.sol }; });
  }
  if (m.op === 'paperPos') {   /* the panel's position line, from the paper book, valued at the live price */
    const P = await paperGet(), isB = /^0x[0-9a-fA-F]{40}$/.test(String(a.a || ''));
    if (isB) {
      const p = await BSC.position(a.a, BSC0), x = P.pos[String(p.token).toLowerCase()], raw = x ? BigInt(x.raw) : 0n, ui = Number(raw) / 10 ** p.dec, val = ui * (p.price || 0);
      return { paper: true, bal: P.bnb, mint: a.a, raw: raw.toString(), ui, dec: p.dec, value_sol: val, mc_sol: p.mc_bnb, usd: null, pnl: paperPnl(x, val) };
    }
    const url = rpcUrl(c), mint = await SOLX.mintOf(a.a, url, !!a.isMint), x = P.pos[mint], raw = x ? BigInt(x.raw) : 0n;
    const st = await SOLX.pumpState(mint, PAPERW, url, 1500), px = await paperPx(st, mint, url).catch(() => 0), val = Number(raw) * px / 1e9;
    return { paper: true, bal: P.sol, mint, raw: raw.toString(), ui: Number(raw) / 10 ** st.dec, dec: st.dec, value_sol: val, mc_sol: px * Number(st.supply) / 1e9, usd: await SOLX.solUsd().catch(() => null), pnl: paperPnl(x, val) };
  }
  if (m.op === 'report') {   /* 3.22.0: Settings -> Report a problem */
    const text = String(a.text || '').trim().slice(0, 2000); if (text.length < 3) throw new Error('write what happened');
    const W = await walletsAll(), BW = await bwalletsAll(), p = (c.presets || [])[c.preset || 0] || {};
    const ctx = { ver: VERS, os: osOf(), lang: (navigator.language || '').slice(0, 8), site: LHOST, wallets: W.length, bsc: BW.length > 0, preset: (c.preset || 0) + 1,
      slip: p.slip, prio: p.prio, tip: p.tip, smartFees: c.autoFee, hotkeys: c.hk ? c.hkMod : 'off', ownRpc: !!c.rpc, jupKey: !!c.jupKey, hKey: !!c.heliusKey, pz: c.pz,
      recentErrors: ERRS.slice(-10).map(e => ({ ago: Math.round((Date.now() - e.t) / 1000) + 's', kind: e.kind, msg: e.msg })) };
    const r = await apiPost('/v1/report', { id: await iid(), ver: VERS, host: 'popup', chain: BW.length && !W.length ? 'bsc' : 'sol', text, ctx });
    if (!r) throw new Error('could not reach the HAKI server: check the internet and try again');
    if (!r.ok) throw new Error(r.why || 'not sent'); return { ok: true, n: r.n };
  }
  if (m.op === 'openSettings') {   /* a small window of its own next to the page (not a tab; it stays open while you copy a key from your wallet) */
    if (a.report) await chrome.storage.session.set({ repText: String(a.report).slice(0, 300) });   /* 3.22.0: the toast's Report opens the report page with the error */
    if (SET_WIN != null) { try { await chrome.windows.update(SET_WIN, { focused: true }); if (a.report) chrome.runtime.sendMessage({ hkRep: 1 }).catch(() => {}); return { ok: true }; } catch (_) { SET_WIN = null; } }
    let W = 880, H = 680, left, top;   /* 3.21.0: the settings window (sections on the left) */
    try { const cur = await chrome.windows.getLastFocused(); W = Math.min(W, Math.max(400, cur.width - 48)); H = Math.min(H, Math.max(480, cur.height - 96)); left = Math.max(0, cur.left + cur.width - W - 24); top = Math.max(0, cur.top + 72); } catch (_) {}
    const w = await chrome.windows.create({ url: chrome.runtime.getURL('popup.html?win=' + (a.add ? 'add' : a.report ? 'rep' : '1')), type: 'popup', width: W, height: H, left, top, focused: true });
    SET_WIN = w.id; return { ok: true };
  }
  if (m.op === 'import') {   /* popup only (see the sender check). A second wallet needs the same password as the first. */
    if (!a.pass || String(a.pass).length < 8) throw new Error('password: at least 8 characters');
    const W = await walletsAll();
    if (W.length) { try { await SOLX.unseal(W[0].box, a.pass); } catch (_) { throw new Error('type the password you use for your other wallets'); } }
    else { const BW = await bwalletsAll(); if (BW.length) { try { await SOLX.unseal(BW[0].box, a.pass, bscChk(BW[0].box)); } catch (_) { throw new Error('type the password of your BSC wallet'); } } }   /* 3.21.5 */
    if (W.length >= 20) throw new Error('20 wallets at most');
    const { seed, pub } = await SOLX.readSecret(a.secret, a.expect || '');
    if (W.some(w => w.pub === pub)) throw new Error('this wallet is already added');
    const label = String(a.label || '').trim().slice(0, 24) || 'Wallet ' + (W.length + 1);
    W.push({ pub, label, box: await SOLX.seal(seed, pub, a.pass) });
    const set = { wallets: W }; if (W.length === 1) { set.sel = [pub]; set.box = W[0].box; }
    await chrome.storage.local.set(set);
    const K = await seedsAll(); K[pub] = SOLX.b64(seed); await chrome.storage.session.set({ seeds: K });
    if (a.keep || (W.length > 1 && await keepOn())) await keepSave(K);
    return { ok: true, wallet: pub, label };
  }
  if (m.op === 'unlock') {   /* one password opens every wallet */
    const W = await walletsAll(), BW = await bwalletsAll(); if (!W.length && !BW.length) throw new Error('no wallet yet');
    const K = {}; for (const w of W) { try { K[w.pub] = SOLX.b64(await SOLX.unseal(w.box, a.pass)); } catch (_) { if (w === W[0]) throw new Error('wrong password'); } }
    const BK = {}; for (const w of BW) { try { BK[w.addr] = SOLX.b64(await SOLX.unseal(w.box, a.pass, bscChk(w.box))); } catch (_) { if (!W.length && w === BW[0]) throw new Error('wrong password'); } }   /* 3.14.0 BSC */
    await chrome.storage.session.set({ seeds: K, bseeds: BK }); await chrome.storage.session.remove('seed');
    if (a.keep) { await keepSave(K); await bkeepSave(BK); } else { await keepClear(); await chrome.storage.local.remove('bkeep'); }
    licHello(true).catch(() => {});   /* 3.28.0: the wallets are proven now (the free week can start) */
    return { ok: true, wallet: W[0].pub, n: Object.keys(K).length, keep: !!a.keep };
  }
  if (m.op === 'lock') { LOCKGEN++; await keepClear(); await chrome.storage.local.remove('bkeep'); await chrome.storage.session.remove(['seed', 'seeds', 'bseeds']); return { ok: true }; }
  /* ---- BSC (3.14.0) ---- */
  if (m.op === 'bscImport') {   /* popup only: a BSC wallet (3.43.0: up to 20), sealed with the password of the other wallets (or a new one when there are none) */
    const hex = String(a.secret || '').trim().replace(/^0x/i, ''); if (!/^[0-9a-fA-F]{64}$/.test(hex)) throw new Error('a BSC private key is 64 hex characters (0x...)');
    if (!a.pass || String(a.pass).length < 8) throw new Error('password: at least 8 characters');
    const W = await walletsAll(), BW = await bwalletsAll();
    if (W.length) { try { await SOLX.unseal(W[0].box, a.pass); } catch (_) { throw new Error('type the password you use for your other wallets'); } }
    else if (BW.length) { try { await SOLX.unseal(BW[0].box, a.pass, bscChk(BW[0].box)); } catch (_) { throw new Error('type the password of your BSC wallet'); } }
    const key = EVM.hexToBytes(hex), addr = EVM.addressOf(key);
    if (BW.some(w => lowA(w.addr) === lowA(addr))) throw new Error('this wallet is already added');   /* 3.21.5: never replaced silently */
    if (BW.length >= 20) throw new Error('20 BSC wallets at most');
    const label = String(a.label || '').trim().slice(0, 24) || (BW.length ? 'BSC wallet ' + (BW.length + 1) : 'BSC wallet');
    BW.push({ addr, label, box: await SOLX.seal(key, addr, a.pass) });
    const set = { bwallets: BW }; if (BW.length === 1) set.bsel = [addr];
    await chrome.storage.local.set(set);
    const BK = Object.assign({}, await bseedsAll(), { [addr]: SOLX.b64(key) }); await chrome.storage.session.set({ bseeds: BK }); if (await keepOn()) await bkeepSave(BK);
    return { ok: true, addr, label, n: BW.length };
  }
  if (m.op === 'bscExport') {   /* 3.29.32 (owner 1126: to add this wallet on pump.fun): popup only, your password every time; the key goes to the popup and nowhere else */
    const w = await bscOne(a.addr); if (!w) throw new Error('no BSC wallet here');   /* 3.43.0: a.addr = which one */
    let key; try { key = await SOLX.unseal(w.box, String(a.pass || ''), bscChk(w.box)); } catch (_) { throw new Error('wrong password'); }
    return { addr: w.addr, key: EVM.bytesToHex(key) };
  }
  if (m.op === 'bscDustList') {   /* 3.29.34 Sell dust: the BNB wallet's coins. 3.29.36 (owner 1126: "no API keys, one button like on SOL"): from
       your own pump.fun portfolio (its user-portfolio list, read with your pump.fun login the way callouts are; BNB Chain = chainId 56); the
       Moralis key is only a fallback */
    const w = (await bselected())[0]; if (!w) throw new Error('add your BSC wallet first');   /* 3.43.0: the main (first ticked) wallet */
    const sol = ((await walletsAll())[0] || {}).pub, list = [], seen = new Set(); let pfErr = '';
    if (sol) { try { for (let p = 1; p <= 12; p++) {
      const r = await fetch(PF + '/user-portfolio/' + sol + '?filter=open&page=' + p + '&pageSize=100&sortBy=POSITION_SIZE', { credentials: 'include' }); if (!r.ok) { pfErr = 'pump.fun answered ' + r.status; break; }
      const L = ((await r.json()) || {}).positions || [];
      for (const x of L) { const t = String(x.coinMint || '').toLowerCase(); if (+x.chainId !== 56 || !(+x.amountHeld > 0) || !/^0x[0-9a-f]{40}$/.test(t) || seen.has(t)) continue; seen.add(t);
        list.push({ token: t, sym: String(((x.coin || {}).symbol) || '').slice(0, 16), dec: 18, raw: '0', usd: 0, spam: !!x.potentialSpam && !x.userMarkedNonSpam }); }
      if (L.length < 100) break; } } catch (e) { pfErr = String((e && e.message) || e).slice(0, 80); } }
    if (list.length) return { addr: w.addr, list, src: 'pump.fun' };
    const { moralisKey = '' } = await chrome.storage.local.get({ moralisKey: '' });
    if (String(moralisKey).trim()) return { addr: w.addr, list: await BSC.holdings(w.addr, String(moralisKey).trim()), src: 'Moralis' };
    throw new Error('log in to pump.fun in this Chrome: the coin list comes from your pump.fun portfolio' + (pfErr ? ' (' + pfErr + ')' : ''));
  }
  if (m.op === 'bscDustOne') {   /* one coin of the dust list -> BNB through ParaSwap (bsc.js dustSell) */
    const { addr, key } = await bscKey();
    return BSC.dustSell(a.token, addr, key, Math.round((+c.bscSlip || 15) * 100), +a.maxBnb > 0 ? +a.maxBnb : 0);
  }
  if (m.op === 'bscForget') {   /* 3.43.0: one wallet (a.addr) or all of them; the coins stay on the wallets */
    if (!a.addr) { await chrome.storage.local.set({ bwallets: [], bsel: [] }); await chrome.storage.local.remove('bkeep'); await chrome.storage.session.remove('bseeds'); return { ok: true }; }
    const W = await bwalletsAll(), left = W.filter(w => lowA(w.addr) !== lowA(a.addr)); if (left.length === W.length) throw new Error('no such wallet');
    const { bsel = [] } = await chrome.storage.local.get({ bsel: [] }), K = await bseedsAll(), BK = {}; for (const w of left) if (K[w.addr]) BK[w.addr] = K[w.addr];
    await chrome.storage.local.set({ bwallets: left, bsel: (Array.isArray(bsel) ? bsel : []).filter(x => lowA(x) !== lowA(a.addr)) }); await chrome.storage.session.set({ bseeds: BK });
    if (!left.length) await chrome.storage.local.remove('bkeep'); else if ((await chrome.storage.local.get({ bkeep: null })).bkeep) await bkeepSave(BK);
    for (const p of LIVE.ports) p.say({ bscW: 1 }); return { ok: true, n: left.length };
  }
  if (m.op === 'bscSel') {   /* 3.43.0: the BSC wallets that trade (the panel's wallet menu), as selWallets on Solana */
    const W = await bwalletsAll(), want = (Array.isArray(a.addrs) ? a.addrs : []).map(lowA), S = W.filter(w => want.includes(lowA(w.addr))).map(w => w.addr);
    if (!S.length) throw new Error('keep at least one wallet on');
    await chrome.storage.local.set({ bsel: S }); return { ok: true, n: S.length };
  }
  if (m.op === 'bscConsolidate' || m.op === 'bscSplit') {   /* 3.43.0: BNB between your own BSC wallets only (as Consolidate / Split on Solana) */
    const W = await bwalletsAll(), K = await bseedsAll(), lab = w => w.label || 'BSC wallet', gp = await BSC.gasNow(), FEE = 21000n * gp;
    const send1 = (f, t, o) => BSC.xfer(Object.assign({ to: t.addr }, o), SOLX.unb64(K[f.addr]), f.addr).then(x => ({ label: m.op === 'bscSplit' ? lab(t) : lab(f), sig: x.st === 'confirmed' ? x.hash : undefined, err: x.st === 'confirmed' ? undefined : x.st === 'failed' ? 'failed on chain' : 'sent, not in a block after 25 s', sol: x.st === 'confirmed' ? Number(BigInt(x.wei || 0)) / 1e18 : 0 }),
      e => ({ label: m.op === 'bscSplit' ? lab(t) : lab(f), err: String((e && e.message) || e).slice(0, 80) }));
    let list;
    if (m.op === 'bscConsolidate') {   /* every other unlocked wallet sends all its BNB (less the fee) to a.to */
      const t = W.find(w => lowA(w.addr) === lowA(a.to) && K[w.addr]); if (!t) throw new Error('choose one of your unlocked wallets');
      const src = W.filter(w => w !== t && K[w.addr]), bal = await BSC.bnbMany(src.map(w => w.addr)), go = src.filter((w, i) => bal[i] != null && bal[i] > FEE + 10n ** 13n);
      if (!go.length) throw new Error('no other unlocked wallet holds BNB');
      list = await Promise.all(go.map(w => send1(w, t, { all: true })));
    } else {   /* a.from shares its BNB evenly with the wallets in a.to (it keeps one share) */
      const f = W.find(w => lowA(w.addr) === lowA(a.from)), to = (Array.isArray(a.to) ? a.to : []).map(x => W.find(w => lowA(w.addr) === lowA(x))).filter(w => w && w !== f && K[w.addr]);
      if (!f || !to.length) throw new Error('pick a wallet and tick the wallets to split into');
      if (!K[f.addr]) throw new Error(lab(f) + ' is locked');
      const have = await BSC.bnb(f.addr), share = (have - FEE * BigInt(to.length)) / BigInt(to.length + 1);
      if (!(share >= 10n ** 14n)) throw new Error(lab(f) + ' has ' + (Number(have) / 1e18).toFixed(4) + ' BNB: too little to split ' + (to.length + 1) + ' ways');
      list = []; for (const t of to) list.push(await send1(f, t, { wei: share.toString() }));
    }
    return { ok: true, list, sol: list.filter(x => x.sig).reduce((x, y) => x + y.sol, 0) };
  }
  if (m.op === 'bscTokConsolidate' || m.op === 'bscTokSplit') {   /* 3.43.0: the coin on the page between your own unlocked, ticked BSC wallets */
    const tok = lowA(a.token); if (!/^0x[0-9a-f]{40}$/.test(tok)) throw new Error('open a BNB coin first');
    const W = await bwalletsAll(), K = await bseedsAll(), S = new Set((await bselected()).map(w => w.addr)), lab = w => w.label || 'BSC wallet';
    const act = W.filter(w => (m.op === 'bscTokConsolidate' || S.has(w.addr)) && K[w.addr]), raws = (await BSC.balMany(   /* 3.43.5: Consolidate from every unlocked wallet */tok, act.map(w => w.addr))).map(v => v == null ? 0n : v);
    const mv = (f, t, raw) => BSC.xfer({ token: tok, to: t.addr, raw: raw.toString() }, SOLX.unb64(K[f.addr]), f.addr)
      .then(x => ({ label: lab(f) + ' → ' + lab(t), sig: x.st === 'confirmed' ? x.hash : undefined, err: x.st === 'confirmed' ? undefined : x.st === 'failed' ? 'failed on chain' : 'sent, not in a block after 25 s' }), e => ({ label: lab(f) + ' → ' + lab(t), err: String((e && e.message) || e).slice(0, 120) }));
    let list = [];
    if (m.op === 'bscTokConsolidate') {   /* every other unlocked wallet that holds the coin sends all of it to a.to */
      const t = W.find(w => lowA(w.addr) === lowA(a.to) && K[w.addr]); if (!t) throw new Error('choose one of your unlocked wallets');
      const go = act.map((w, i) => [w, raws[i]]).filter(([w, r]) => w !== t && r > 0n);
      if (!go.length) throw new Error('no other wallet holds this coin');
      list = await Promise.all(go.map(([w, r]) => mv(w, t, r)));
    } else {   /* the coin of the ticked wallets shared evenly between them, each share +-20 % so the wallets do not look alike */
      if (act.length < 2) throw new Error('tick at least two unlocked wallets');
      const T = raws.reduce((x, r) => x + r, 0n); if (T <= 0n) throw new Error('the ticked wallets hold none of this coin');
      const wt = act.map(() => BigInt(800 + Math.floor(Math.random() * 401))), ws = wt.reduce((x, v) => x + v, 0n);
      const tgt = wt.map(v => T * v / ws); tgt[0] += T - tgt.reduce((x, v) => x + v, 0n);
      const give = act.map((w, i) => [w, raws[i] - tgt[i]]).filter(x => x[1] > 0n), take = act.map((w, i) => [w, tgt[i] - raws[i]]).filter(x => x[1] > 0n);
      const min = T / 1000n, pairs = [];
      for (const g of give) for (const k of take) { if (g[1] <= 0n) break; const n = g[1] < k[1] ? g[1] : k[1]; if (n <= 0n) continue; g[1] -= n; k[1] -= n; if (n > min) pairs.push([g[0], k[0], n]); }
      if (!pairs.length) throw new Error('already split');
      list = await Promise.all(pairs.map(([f, t, n]) => mv(f, t, n)));
    }
    return { ok: true, list };
  }
  if (m.op === 'bscWallet') {   /* 3.43.0: every BSC wallet {addr, label, sel, open, bnb, stb, tok}; addr / label of the main one; the ticked
       ones' BNB (and USDT / USD1) added up; a.token: how much of that coin each holds */
    const W = await bwalletsAll(); if (!W.length) return { none: true };
    const S = await bselected(), sel = new Set(S.map(w => w.addr)), K = await bseedsAll(), M = W.map(w => w.addr);
    const sb = BSC.BST[lowA(a.base)] ? lowA(a.base) : null, tk = /^0x[0-9a-fA-F]{40}$/.test(String(a.token || '')) ? lowA(a.token) : null;
    const [bn, st, tb, mt] = await Promise.all([BSC.bnbMany(M), sb ? BSC.balMany(sb, M) : null, tk ? BSC.balMany(tk, M) : null, tk ? BSC.meta(tk).catch(() => ({ dec: 18, sym: '' })) : null]);
    const f = (v, d) => v == null ? null : Number(v) / 10 ** d;
    const sum = A => { const L = W.map((w, i) => sel.has(w.addr) ? A[i] : undefined).filter(v => v !== undefined); return L.some(v => v != null) ? L.reduce((x, v) => x + (v == null ? 0 : f(v, 18)), 0) : null; };
    const list = W.map((w, i) => ({ addr: w.addr, label: w.label || 'BSC wallet', sel: sel.has(w.addr), open: !!K[w.addr], bnb: f(bn[i], 18), stb: st ? f(st[i], 18) : null, tok: tb ? f(tb[i], mt.dec) : null }));
    return { addr: S[0].addr, label: S[0].label || 'BSC wallet', open: S.some(w => K[w.addr]), n: S.length, locked: S.filter(w => !K[w.addr]).length, bnb: sum(bn), stb: st ? sum(st) : null, sym: mt ? mt.sym : '', list };
  }
  if (m.op === 'usdRate') return { usd: a.bsc ? await BSC.bnbUsd().catch(() => null) : await SOLX.solUsd().catch(() => null) };   /* 3.30.0 buying in dollars: $ per BNB / SOL (each kept 60 s) */
  if (m.op === 'coinPic') { const x = String(a.a || ''); if (!/^0x[0-9a-fA-F]{40}$/.test(x) && !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(x)) return { none: true };   /* 3.37.0 */
    const r = await coinPic(/^0x/.test(x) ? x.toLowerCase() : x, rpcUrl(c)); return r.png ? { png: r.png } : { none: true }; }
  if (m.op === 'bscPos') {   /* the coin on the page: venue, tokens held, value, market cap, BNB */
    const S = await bselected(), w = S[0], mes = S.map(x => x.addr), me = w ? w.addr : '0x0000000000000000000000000000000000000001';   /* 3.43.0: every ticked wallet, added up */
    const sb = w && BSC.BST[String(a.base || '').toLowerCase()] ? String(a.base).toLowerCase() : null;
    const sumE = A => A && A.some(v => v != null) ? A.reduce((x, v) => x + (v == null ? 0 : Number(v) / 1e18), 0) : null;
    const [p, bnb, stb] = await Promise.all([w ? BSC.positionMany(a.token, mes) : BSC.position(a.token, me), w ? BSC.bnbMany(mes).then(sumE) : null, sb ? BSC.balMany(sb, mes).then(sumE) : null]);
    const tk = String(p.token || a.token).toLowerCase(); pxSample(tk, +p.price);   /* 3.24.0 */
    if (w && !sb && +p.raw >= 0) { const bk = [...(Array.isArray(c.bscBuys) ? c.bscBuys : []), ...(Array.isArray(c.bscBuys2) ? c.bscBuys2 : [])].map(Number).filter(v => v > 0); BSC.pswWatch(tk, bk.length ? bk : [0.05], (p.raws ? p.raws[0] : p.raw) || '0', me).catch(() => {}); }   /* 3.37.1: does ParaSwap give more here? */
    const aslip = false ? { b: autoSlip(tk, 'buy', +c.bscSlip || 15), s: autoSlip(tk, 'sell', +c.bscSlip || 15) } : null;
    return Object.assign(p, { bnb, stb, wallet: !!w, aslip, n: S.length });
  }
  if (m.op === 'bscTrade') {   /* {side, token, bnb | pct} with the BSC settings (slippage, gas) */
    if (a.side !== 'sell') await licGate();
    bwsHold(a.token);   /* 3.42.1: the coin's logs on, to see this trade land at once */
    const KS = await bscKeys(), WS = KS.list;   /* 3.43.0: every ticked, unlocked BSC wallet; 3.43.2: the buy amount shared, each sells its own % */
    const maxB = Math.min(100, Math.max(0.001, +c.maxBnb || 2));   /* 3.21.5 security: a cap per BNB buy, as Max per trade on Solana */
    if (a.side === 'buy' && !(+a.bnb > 0 && +a.bnb <= maxB)) throw new Error('above your BNB cap per trade (' + maxB + ' BNB, Settings → Buy and sell)');
    const s0 = +c.bscSlip || 15, as = false ? autoSlip(String(a.token).toLowerCase(), a.side, s0) : null;   /* 3.24.0 anti-sandwich */
    /* 3.34.0: paid in / paid out in USDT or USD1 (a.base); the same cap per buy, in $ at the BNB price */
    if (a.base) { const px = await BSC.bnbUsd().catch(() => null);
      if (a.side === 'buy' && !(+a.usd > 0 && px > 0 && +a.usd <= maxB * px)) throw new Error(px > 0 ? 'above your BNB cap per trade (' + maxB + ' BNB = $' + Math.floor(maxB * px) + ', Settings → Buy and sell)' : 'no BNB price right now: press once more');
    }
    const one = (w, x) => a.base ? BSC.tradeS({ side: a.side, token: a.token, usd: x != null ? x : a.usd, pct: a.pct, base: a.base, slip: as != null ? as : s0, gwei: bscGw(c), pg: bscPg(c), live: a.live !== false }, w.key, w.addr)
      : BSC.trade({ side: a.side, token: a.token, bnb: x != null ? x : a.bnb, pct: a.pct, slip: as != null ? as : s0, gwei: bscGw(c), pg: bscPg(c), live: a.live !== false }, w.key, w.addr);
    const tag = (r, w, x) => { if (r && r.hash) bwsMine(r.hash); return r ? Object.assign(r, { addr: w.addr, label: w.label }, x != null ? { amt: x } : {}) : r; };
    const skp = KS.locked.map(w => ({ addr: w.addr, label: w.label || 'BSC wallet', skip: true, err: 'locked' }));
    if (WS.length === 1) {   /* one wallet: as before */
      const r = tag(await one(WS[0]), WS[0]); if (r && skp.length) r.skp = skp.map(x => x.label);
      if (a.base) return r;
      if (r && as != null) r.aslip = as;
      r.px = await BSC.bnbUsd().catch(() => null);   /* 3.34.0: the trade's $ for the dollar ledger */
      return r;
    }
    const SH = a.side === 'buy' ? await bscShares(WS, a.base ? +a.usd : +a.bnb, a.base ? lowA(a.base) : null, c) : null, AM = SH && SH.amt;
    const L = await Promise.all(WS.map((w, i) => AM && !(AM[i] > 0) ? { addr: w.addr, label: w.label, err: 'not enough ' + (a.base ? '$' : 'BNB') + (SH.bal[i] != null ? ': ' + SH.bal[i].toFixed(4) : '') + ', left out' }
      : one(w, AM ? AM[i] : null).then(r => tag(r, w, AM ? AM[i] : null), e => ({ addr: w.addr, label: w.label, err: String((e && e.message) || e).slice(0, 200) }))));
    if (!L.some(x => x.hash || x.sent === false)) throw new Error(L.every(x => /hold none|none held/.test(x.err || '')) ? 'none of the ticked wallets holds this coin' : L.map(x => x.label + ': ' + x.err).join(' · '));
    return { multi: true, px: await BSC.bnbUsd().catch(() => null), list: [...L, ...skp] };
  }
  if (m.op === 'bscStatus') return BSC.receipt(a.hash);
  if (m.op === 'bscGot') { const w = await bscOne(a.addr); if (!w) return { none: true }; return (await BSC.stMoved(a.hash, w.addr, a.base)) || { err: 'no receipt' }; }   /* 3.34.0: USDT / USD1 a trade really moved */
  if (m.op === 'bscMoved') { const w = await bscOne(a.addr); if (!w) return { none: true }; return (await BSC.bnbMoved(a.hash, w.addr)) || { err: 'no receipt' }; }   /* 3.31.3 */
  if (m.op === 'bscPrepAll') { const ms = await bscReady(); if (!ms.length) return { none: true }; const n = await bscNOn();   /* 3.43.2: buys made ready at each wallet's share */
    return BSC.prepAll({ token: a.token, buys: (a.buys || []).map(v => bscEq(+v, n, 8)), sells: a.sells, gwei: bscGw(c), pg: bscPg(c) }, ms); }   /* 3.31.1: hotkeys */
  if (m.op === 'bscPrep') { const ms = await bscReady(); if (!ms.length) return { none: true }; const n = a.side === 'buy' ? await bscNOn() : 1;
    return BSC.prep({ side: a.side, token: a.token, bnb: a.bnb != null ? bscEq(+a.bnb, n, 8) : a.bnb, pct: a.pct, gwei: bscGw(c), pg: bscPg(c) }, ms); }   /* 3.30.1: made ready on hover */
  if (m.op === 'bscOut') {   /* 3.43.10: this coin's trades made from the ticked wallets outside the panel (bsc.js outsideOf) */
    const S = await bselected(); if (!S.length) return { none: true };
    const head = parseInt(await BSC.rpc('eth_blockNumber', [], ['https://bsc-rpc.publicnode.com']), 16), to = head - 70;   /* ~30 s back: the panel's own trades are booked by then */
    const from = +a.from > 0 ? Math.max(+a.from + 1, to - 36000) : to - 36000; if (from > to) return { to: +a.from, items: [] };   /* first look: ~4.5 h back */
    return BSC.outsideOf(a.token, S.map(w => w.addr), from, to, Array.isArray(a.skip) ? a.skip : [], (await bwalletsAll()).map(w => w.addr), !!a.mine);
  }
  if (m.op === 'bscSync') {   /* 3.43.0: the ticked wallets' earlier buys added up (any of them sold = not filled in) */
    const S = await bselected(); if (!S.length) return { none: true }; const R = await Promise.all(S.map(w => BSC.buysOf(a.token, w.addr)));
    if (R.some(x => x.sells)) return { sells: R.reduce((x, y) => x + (y.sells || 0), 0), nb: 0, in: 0 };
    return { in: R.reduce((x, y) => x + (+y.in || 0), 0), nb: R.reduce((x, y) => x + (+y.nb || 0), 0), sells: 0 }; }   /* 3.29.31 */
  if (m.op === 'bscBought') {   /* 3.14.3: auto callout after a BSC buy (your texts, once per coin per 6 h) */
    if (!c.cAuto || CALLING.has(a.token)) return { ok: true };
    const { pfCalled = {} } = await chrome.storage.local.get({ pfCalled: {} }); if (pfCalled[a.token] && Date.now() - pfCalled[a.token] < 6 * 3600000) return { ok: true };
    const L = c.cTexts, text = L.length ? L[Math.floor(Math.random() * L.length)] : ''; CALLING.add(a.token);
    pfCallout(a.token, text, 45000).then(() => { for (const p of LIVE.ports) p.say({ callout: { ok: true, text: 'posted: ' + text } }); }, e => { for (const p of LIVE.ports) p.say({ callout: { ok: false, text: String(e.message || e) } }); }).finally(() => CALLING.delete(a.token));
    return { ok: true };
  }
  if (m.op === 'forget') {   /* one wallet (a.pub) or all of them */
    const W = await walletsAll(), K = await seedsAll(), left = a.pub ? W.filter(w => w.pub !== a.pub) : [];
    for (const w of W) if (!left.includes(w)) delete K[w.pub];
    const { sel = [] } = await chrome.storage.local.get({ sel: [] });
    await chrome.storage.local.set({ wallets: left, sel: (sel || []).filter(p => left.some(w => w.pub === p)) });
    if (!left.length || (W[0] && !left.includes(W[0]))) await chrome.storage.local.remove('box');
    await chrome.storage.session.set({ seeds: K }); await chrome.storage.session.remove('seed');
    if (await keepOn()) { if (left.length) await keepSave(K); else await keepClear(); }
    return { ok: true };
  }
  /* ---- wallet housekeeping (settings window only) ---- */
  if (m.op === 'reclaimScan') {   /* empty token accounts of every unlocked wallet and the SOL they hold */
    const W = await walletsAll(), K = await seedsAll(), url = rpcUrl(c);
    const per = await Promise.all(W.filter(w => K[w.pub]).map(async w => { const L = await SOLX.emptyAccounts(w.pub, url).catch(() => null); return { pub: w.pub, label: w.label, n: L ? L.length : null, sol: L ? L.reduce((s, x) => s + x.lamports, 0) / 1e9 : 0 }; }));
    return { list: per, n: per.reduce((s, x) => s + (x.n || 0), 0), sol: per.reduce((s, x) => s + x.sol, 0) };
  }
  if (m.op === 'reclaim') {   /* close them: the rent goes back to each wallet */
    const W = await walletsAll(), K = await seedsAll(), url = rpcUrl(c), out = { closed: 0, sol: 0, errs: [] };
    for (const w of W.filter(x => K[x.pub])) {
      const L = await SOLX.emptyAccounts(w.pub, url).catch(() => []); if (!L.length) continue;
      const r = await SOLX.closeEmpty(L, SOLX.unb64(K[w.pub]), w.pub, url);
      out.closed += r.closed; out.sol += r.lamports / 1e9; out.errs.push(...r.errs.map(e => w.label + ': ' + e));
    }
    return out;
  }
  if (m.op === 'cashbackScan') {   /* 3.17.0 trader cashback waiting for each wallet (pump.fun cashback coins, curve + PumpSwap) */
    const W = await walletsAll(), K = await seedsAll();
    const list = await Promise.all(W.map(w => SOLX.cashbackOf(w.pub, rpcUrl(c)).then(x => ({ label: w.label, pub: w.pub, sol: (x.curve + x.pool) / 1e9, locked: !K[w.pub] }), () => ({ label: w.label, pub: w.pub, sol: 0, locked: !K[w.pub] }))));
    return { list, sol: list.reduce((s, x) => s + x.sol, 0) };
  }
  if (m.op === 'cashbackClaim') {
    const W = await walletsAll(), K = await seedsAll(); let n = 0, sol = 0; const errs = [];
    for (const w of W) { if (!K[w.pub]) continue; try { const r = await SOLX.claimCashback(SOLX.unb64(K[w.pub]), w.pub, rpcUrl(c)); if (r.sol > 0) { n++; sol += r.sol; } } catch (e) { errs.push(w.label + ': ' + String(e.message || e).slice(0, 80)); } }
    return { n, sol, errs };
  }
  if (m.op === 'creatorScan') {   /* 3.10.0 pump.fun creator fees waiting for each wallet (curve vault SOL + PumpSwap vault WSOL) */
    const W = await walletsAll(), K = await seedsAll(), url = rpcUrl(c);
    const list = await Promise.all(W.map(async w => { const f = await SOLX.creatorFees(w.pub, url).catch(() => null); return { pub: w.pub, label: w.label, locked: !K[w.pub], sol: f ? (f.curve + f.pool) / 1e9 : 0, err: !f }; }));
    return { list, sol: list.reduce((s, x) => s + x.sol, 0) };
  }
  if (m.op === 'creatorClaim') {   /* claim them into each unlocked wallet (the fees always go to the creator wallet itself) */
    const W = await walletsAll(), K = await seedsAll(), url = rpcUrl(c), out = { sol: 0, n: 0, errs: [] };
    for (const w of W) {
      const f = await SOLX.creatorFees(w.pub, url).catch(() => null); if (!f || f.curve + f.pool < 10000) continue;
      if (!K[w.pub]) { out.errs.push(w.label + ' is locked'); continue; }
      try { const r = await SOLX.claimCreator(SOLX.unb64(K[w.pub]), w.pub, url); out.sol += r.lamports / 1e9; out.n++; } catch (e) { out.errs.push(w.label + ': ' + String((e && e.message) || e).slice(0, 120)); }
    }
    return out;
  }
  if (m.op === 'og') {   /* 3.9.4 OG button: the first coin made with this name. 3.12.9: one lookup per coin for 3 min, started as the page
     opens (the button's own ask then gets the same answer); a failed lookup is not kept */
    const mint = await SOLX.mintOf(a.a, rpcUrl(c), !!a.isMint); let h = OGR.get(mint);
    if (!h || Date.now() - h.t > 180000 || a.fresh) {   /* 3.12.11: a quick answer (~1 s, same picture file) and the full one (similar pictures, ~1 s more) */
      const q = SOLX.ogFind(mint, rpcUrl(c), true), f = q.then(() => SOLX.ogFind(mint, rpcUrl(c), false));
      h = { t: Date.now(), q, f, done: null }; f.then(r => { h.done = r; }, () => OGR.delete(mint)); q.catch(() => OGR.delete(mint));
      OGR.set(mint, h); if (OGR.size > 200) OGR.delete(OGR.keys().next().value);
    }
    if (h.done) return h.done;
    if (a.full) return h.f;
    return h.q.then(r => Object.assign({}, r, { refining: true }));
  }
  if (m.op === 'lwInfo') { const L = await lwLoad().catch(() => []), { lwGot = 0 } = await chrome.storage.local.get({ lwGot: 0 }); return { n: L.length, got: lwGot / 1e9 }; }
  if (m.op === 'lwClaimNow') { await lwClaim(); const { lwGot = 0 } = await chrome.storage.local.get({ lwGot: 0 }); return { ok: true, got: lwGot / 1e9 }; }
  if (m.op === 'launch') {   /* 3.9.0 Multi launch: n new pump.fun coins with the metadata of the coin on the page, from the launch wallet */
    await licGate();
    const c = await cfg(), W = await walletsAll(), K = await seedsAll(), w = W.find(x => x.pub === c.spamW);
    if (!w) throw new Error('choose a launch wallet in Settings > Wallets first');
    if (!K[w.pub]) throw new Error((w.label || 'the launch wallet') + ' is locked: unlock it in Settings');
    const url = rpcUrl(c), mint = await SOLX.mintOf(a.a, url, !!a.isMint), n = Math.max(1, Math.min(10, Math.floor(+c.spamN) || 5)), o = feeOf(c, 'buy');
    const fresh = c.spamFresh !== false;   /* 3.12.3: a new wallet for every coin (funded, used once, emptied back, forgotten) */
    const per = fresh ? (await SOLX.freshNeed(true)) / 1e9 + 0.00002 : 0.0072 + (+o.tip || 0) + (+o.prio || 0), have = await SOLX.balance(w.pub, url);   /* rent of the new accounts: ~0.0058 SOL, ~0.0072 paired with a coin (measured 1118) */
    if (have / 1e9 < n * per + 0.001) throw new Error((w.label || 'the launch wallet') + ' has ' + (have / 1e9).toFixed(4) + ' SOL, ' + n + ' coins need about ' + (n * per).toFixed(4));
    const r = fresh ? await SOLX.launchFresh(mint, n, SOLX.unb64(K[w.pub]), w.pub, url, o, (F, meta) => lwAdd(F, meta)) : await SOLX.launchMany(mint, n, SOLX.unb64(K[w.pub]), w.pub, url, o);
    return Object.assign(r, { wallet: w.label, cost: +(n * (fresh ? 0.0063 : per)).toFixed(4) });   /* fresh: ~0.0063 SOL a coin stays (rent + fees), the rest comes back */
  }
  if (m.op === 'bridgeQuote' || m.op === 'bridge') {   /* 3.29.30 Bridge: SOL from one of your Solana wallets -> BNB on BNB Chain (Relay, core.js) */
    const W = await walletsAll(), f = W.find(w => w.pub === a.from); if (!f) throw new Error('choose one of your Solana wallets');
    const have = await SOLX.balance(f.pub, rpcUrl(c)), KEEP = 1000000;   /* 0.001 SOL stays on the wallet: the network fee and its rent */
    let lam = a.max ? have - KEEP : Math.round(+String(a.sol || '').replace(',', '.') * 1e9);
    if (!(lam > 0)) throw new Error(a.max ? f.label + ' has ' + (have / 1e9).toFixed(4) + ' SOL' : 'type how much SOL');
    if (lam > have - KEEP) throw new Error(f.label + ' has ' + (have / 1e9).toFixed(4) + ' SOL; 0.001 stays for the fee');
    const q = await SOLX.bridgeQuote(f.pub, a.to, lam);
    if (m.op === 'bridgeQuote') return { sol: q.sol, bnb: q.bnb, usd: q.usd, impact: q.impact, secs: q.secs, fee: q.fee };
    if (q.impact < -5) throw new Error('Relay would keep ' + (-q.impact).toFixed(1) + ' % of it (fees on a small amount): not sent');
    const K = await seedsAll(); if (!K[f.pub]) throw new Error(f.label + ' is locked');
    const sig = await SOLX.bridgeSend(SOLX.unb64(K[f.pub]), f.pub, q, rpcUrl(c));
    const e = { t: Date.now(), id: q.id, sig, sol: q.sol, bnb: q.bnb, to: q.to, from: f.label, st: 'sent', out: null };
    await bridgeSet(e); bridgeWatch(e.id).catch(() => {});
    return Object.assign({ ok: true }, e);
  }
  if (m.op === 'bridgeBnbQuote' || m.op === 'bridgeBnb') {   /* 3.29.39 Bridge back: BNB from your BSC wallet -> SOL on Solana (Relay, bsc.js) */
    const w = (await bselected())[0]; if (!w) throw new Error('add your BSC wallet first: Wallets, BSC');   /* 3.43.0: the main (first ticked) wallet */
    const to = String(a.to || '').trim(); if (!SOLX.isAddr(to)) throw new Error('type a Solana address');
    const have = await BSC.bnb(w.addr), KEEP = 50000000000000n, bal = (Number(have) / 1e18).toFixed(5);   /* 0.00005 BNB stays: the fee of this and the next transactions */
    let wei = 0n;
    if (a.max) wei = have - KEEP;
    else { const s = String(a.bnb || '').replace(',', '.').trim(); if (!/^\d*\.?\d+$/.test(s)) throw new Error('type how much BNB');
      const [i, f = ''] = s.split('.'); wei = BigInt(i || '0') * 10n ** 18n + BigInt((f + '0'.repeat(18)).slice(0, 18)); }
    if (!(wei > 0n)) throw new Error(a.max ? 'the BSC wallet has ' + bal + ' BNB' : 'type how much BNB');
    if (wei > have - KEEP) throw new Error('the BSC wallet has ' + bal + ' BNB; 0.00005 stays for the fee');
    const q = await BSC.bridgeQuote(w.addr, to, wei);
    if (m.op === 'bridgeBnbQuote') return { bnb: q.bnb, sol: q.sol, usd: q.usd, impact: q.impact, secs: q.secs, fee: q.fee };
    if (q.impact < -5) throw new Error('Relay would keep ' + (-q.impact).toFixed(1) + ' % of it (fees on a small amount): not sent');
    const { addr, key } = await bscKeyOf(w.addr);
    const s = await BSC.bridgeSend(q, key, addr);
    const e = { t: Date.now(), id: q.id, dir: 'b2s', sig: s.hash, bnb: q.bnb, sol: q.sol, to: q.to, from: w.label || 'BSC wallet', st: s.st === 'failed' ? 'failure' : 'sent', out: null };
    await bridgeSet(e);
    if (s.st === 'failed') throw new Error('the deposit failed on BNB Chain: only the network fee was spent');
    bridgeWatch(e.id).catch(() => {});
    return Object.assign({ ok: true }, e);
  }
  if (m.op === 'bridgeList') { const { bridges = [] } = await chrome.storage.local.get({ bridges: [] }); for (const e of bridges) if (/^(sent|waiting|pending|submitted|delayed)$/.test(e.st) && Date.now() - e.t < 600000) bridgeWatch(e.id).catch(() => {}); return { list: bridges.slice(-4).reverse() }; }
  if (m.op === 'move') {   /* SOL from one of your wallets to another of yours (never anywhere else) */
    const W = await walletsAll(), K = await seedsAll(), f = W.find(w => w.pub === a.from), t = W.find(w => w.pub === a.to);
    if (!f || !t || f === t) throw new Error('choose two different wallets of yours');
    if (!K[f.pub]) throw new Error(f.label + ' is locked');
    const RENT = 890880, FEE = 5100, have = await SOLX.balance(f.pub, rpcUrl(c)), dst = await SOLX.balance(t.pub, rpcUrl(c));
    let lam = a.max ? have - FEE : Math.round(+String(a.sol).replace(',', '.') * 1e9);
    if (!(lam > 0)) throw new Error('nothing to send: ' + f.label + ' has ' + (have / 1e9).toFixed(4) + ' SOL');
    if (lam > have - FEE) throw new Error(f.label + ' has ' + (have / 1e9).toFixed(4) + ' SOL (fee ' + (FEE / 1e9) + ')');
    const rest = have - FEE - lam; if (rest > 0 && rest < RENT) { if (a.max) lam = have - FEE; else throw new Error('leave 0 or at least 0.0009 SOL on ' + f.label); }
    if (dst + lam < RENT) throw new Error('an empty wallet needs at least 0.0009 SOL');
    const sig = await SOLX.moveSol(SOLX.unb64(K[f.pub]), f.pub, t.pub, lam, rpcUrl(c));
    return { ok: true, sig, sol: lam / 1e9, from: f.label, to: t.label };
  }
  if (m.op === 'savings') {   /* Axiom takes 1 % of each trade made with its buttons; trades through this panel do not pay it */
    const { led = {} } = await chrome.storage.local.get({ led: {} }), d0 = new Date(); d0.setHours(0, 0, 0, 0);
    const day = d0.getTime(), wk = Date.now() - 7 * 86400e3; let today = 0, week = 0, all = 0, n = 0;
    let vT = 0, vW = 0, vA = 0;   /* 3.12.10: the volume itself (owner: 'to see how much volume I make') */
    /* 3.45.0: what the panel's trades paid (network base fee, priority fee, bribe) and what the site took on trades made with its own buttons */
    const z = () => ({ base: 0, prio: 0, tip: 0, n: 0, plat: 0, pn: 0 }), F = { today: z(), week: z(), all: z() }; let pS = 0, pV = 0, pN = 0;
    for (const L of Object.values(led)) for (const e of L) {
      const ps = [F.all].concat(e.t >= wk ? [F.week] : [], e.t >= day ? [F.today] : []);
      if (e.ext) { if (+e.plat > 0) { for (const q of ps) { q.plat += +e.plat; q.pn++; } if (+e.sol > 0) { pS += +e.plat; pV += +e.sol; pN++; } } continue; }
      if (!(e.sol > 0)) continue; const f = e.sol * 0.01; all += f; vA += e.sol; n++; if (e.t >= wk) { week += f; vW += e.sol; } if (e.t >= day) { today += f; vT += e.sol; }
      if (e.fee != null) for (const q of ps) { q.base += +e.base || 0; q.prio += Math.max(0, (+e.fee || 0) - (+e.base || 0)); q.tip += +e.tip || 0; q.n++; } }
    return { today, week, all, n, vol: { today: vT, week: vW, all: vA }, fees: F, siteRate: pN >= 3 && pV > 0 ? pS / pV : null, siteN: pN, usd: await SOLX.solUsd().catch(() => null) };
  }
  if (m.op === 'domAge') return domAge(a.d);   /* 3.46.0 */
  if (m.op === 'pageEdit') {   /* 3.47.0: the page editor on the open Axiom / GMGN / Terminal tab */
    const w = await chrome.windows.getLastFocused({ windowTypes: ['normal'] }).catch(() => null), [t] = w ? await chrome.tabs.query({ active: true, windowId: w.id }) : [];
    if (!t || !/^https:\/\/([a-z0-9-]+\.)*(axiom\.trade|gmgn\.ai|padre\.gg)\//.test(t.url || '')) throw new Error('Open Axiom, GMGN or Terminal in Chrome first');
    const r = await chrome.tabs.sendMessage(t.id, { pageEdit: true }, { frameId: 0 }).catch(() => null); if (!r || !r.ok) throw new Error('Reload that page once, then try again');
    await chrome.windows.update(w.id, { focused: true }).catch(() => {}); await chrome.tabs.update(t.id, { active: true }).catch(() => {}); return { ok: true, key: r.key };
  }
  /* 3.45.0: the BNB panel's trades, one line each (the BNB ledger keeps totals only): the popup's list of recent trades */
  if (m.op === 'btlAdd') { const e = { t: Date.now(), a: String(a.a || '').toLowerCase(), side: a.side === 'sell' ? 'sell' : 'buy', amt: +a.amt || 0, unit: a.unit === '$' ? '$' : 'BNB', gas: +a.gas || 0, hash: String(a.hash || '') };
    if (!/^0x[0-9a-f]{40}$/.test(e.a)) return { ok: false };
    await MUT(async () => { const { btl = [] } = await chrome.storage.local.get({ btl: [] }); if (!btl.some(x => x.hash && x.hash === e.hash)) btl.push(e); if (btl.length > 200) btl.splice(0, btl.length - 200); await chrome.storage.local.set({ btl }); });
    return { ok: true }; }
  /* 3.45.0: the last trades of both chains with what each paid; the coin's ticker looked up once and kept */
  if (m.op === 'trades') {
    const { led = {}, btl = [], ticks = {} } = await chrome.storage.local.get({ led: {}, btl: [], ticks: {} }), R = [];
    for (const [mint, L] of Object.entries(led)) for (const e of L || []) if (e && e.t && (e.side === 'buy' || e.side === 'sell'))
      R.push({ ch: 'sol', mint, t: e.t, side: e.side, amt: +e.sol || 0, unit: 'SOL', gas: +e.gas || 0, split: e.fee != null, base: +e.base || 0, prio: Math.max(0, (+e.fee || 0) - (+e.base || 0)), tip: +e.tip || 0, plat: +e.plat || 0, ext: !!e.ext, sig: e.sig });
    for (const e of btl) R.push({ ch: 'bnb', mint: e.a, t: e.t, side: e.side, amt: e.amt, unit: e.unit, gas: e.gas, sig: e.hash });
    R.sort((x, y) => y.t - x.t); const top = R.slice(0, Math.min(60, +a.n || 30)), need = [...new Set(top.filter(x => !ticks[x.mint]).map(x => x.mint))].slice(0, 10);
    if (need.length) { const got = await Promise.all(need.map(k => Promise.race([(/^0x/.test(k) ? BSC.meta(k).then(x => x && x.sym) : SOLX.coinMeta(k, rpcUrl(c)).then(x => x && x.symbol)).catch(() => null), new Promise(z => setTimeout(() => z(null), 2500))])));
      let ch = false; need.forEach((k, i) => { if (got[i] == null) return; ticks[k] = String(got[i] || '').trim().slice(0, 16) || '-'; ch = true; });   /* none = '-' (not asked again); a timeout is asked next time */
      if (ch) { const ks = Object.keys(ticks); for (const k of ks.slice(0, Math.max(0, ks.length - 800))) delete ticks[k]; await chrome.storage.local.set({ ticks }); } }
    return { rows: top.map(x => Object.assign(x, { sym: ticks[x.mint] && ticks[x.mint] !== '-' ? ticks[x.mint] : '' })), usd: await SOLX.solUsd().catch(() => null) };
  }
  if (m.op === 'pnlP') { const r = await pnlPeriods(); return { today: r.today.pnl, week: r.week.pnl, all: r.all.pnl, n: r.all.sells, usd: await SOLX.solUsd().catch(() => null) }; }
  if (m.op === 'sharePeriod') { const d = await periodCard(a.k); await chrome.storage.session.set({ share: d }); if (!(await shareOnPage())) await openShare(d); return { ok: true }; }
  if (m.op === 'rename') { const W = await walletsAll(), w = W.find(x => x.pub === a.pub); if (!w) throw new Error('no such wallet'); w.label = String(a.label || '').trim().slice(0, 24) || w.label; await chrome.storage.local.set({ wallets: W }); return { ok: true }; }
  const b = await box();
  if (!b) throw new Error('Open HAKI Strike (toolbar icon) and add your wallet');
  const SW = await selected(), pubs = SW.map(w => w.pub);
  if (m.op === 'state') {   /* the trading wallets: SOL added up; locked when any of them is */
    const sb = a.base && SOLX.SUSD[a.base] ? a.base : null;   /* 3.33.0: the panel trades in USDC / USD1: that balance too */
    const K = await seedsAll(), [lams, raws] = await Promise.all([Promise.all(pubs.map(p => SOLX.balance(p, rpcUrl(c)))),
      sb ? Promise.all(pubs.map(p => SOLX.tokBal(p, sb, rpcUrl(c)).then(r => { SBALS.set(p + '|' + sb, { v: BigInt(r.raw), t: Date.now() }); return BigInt(r.raw); }, () => null))) : null]);
    lams.forEach((v, i) => { BALS.set(pubs[i], { v, t: Date.now() }); }); BAL.v = lams[0]; BAL.t = Date.now();
    const stb = raws && raws.some(v => v != null) ? Number(raws.reduce((s, v) => s + (v || 0n), 0n)) / 10 ** SOLX.SUSD[sb].dec : null;
    return { ok: true, wallet: b.pub, n: pubs.length, locked: pubs.some(p => !K[p]), sol: lams.reduce((s, v) => s + v, 0) / 1e9, stb, tip: c.tip, send: true };
  }
  if (m.op === 'prep') {   /* the mouse is on a buy button: route + transaction built now (for each trading wallet), the click only signs and sends */
    const K = await seedsAll(), nOn = pubs.filter(p => K[p]).length;   /* 3.43.3: a buy is made ready at each wallet's share */
    const sh = (v, d) => v == null || a.side === 'sell' || nOn < 2 ? v : Math.floor(+v / nOn * 10 ** d) / 10 ** d;
    const rs = await Promise.all(pubs.filter(p => K[p]).map(pub => {
      const x = BALS.get(pub); if (!x || Date.now() - x.t > 30000) SOLX.balance(pub, rpcUrl(c)).then(v => BALS.set(pub, { v, t: Date.now() })).catch(() => {});
      return SOLX.prep(Object.assign({ a: a.a, side: a.side, sol: sh(a.sol, 9), usd: sh(a.usd, 6), base: a.base, pct: a.pct, isMint: !!a.isMint }, feeT(c, a.side)), pub, rpcUrl(c)).catch(() => null);
    })); return { ok: true, native: rs.some(r => r && r.native) };   /* 3.24.0: native = built locally at the click (~1 ms), nothing to keep ready */
  }
  if (m.op === 'sharePrep') {   /* the mouse is on the share icon: name, picture and price line fetched now, the click shows them at once */
    shareData(c, pubs, a.a, !!a.isMint, a.title, { p: a.p }).catch(() => {}); return { ok: true };
  }
  if (m.op === 'share') {   /* the card window opens on the page right away (quick data), then fills in */
    const d = await shareData(c, pubs, a.a, !!a.isMint, a.title, { p: a.p, quick: true });
    await chrome.storage.session.set({ share: d });
    if (!d.done) shareData(c, pubs, a.a, !!a.isMint, a.title, { p: a.p }).then(d2 => chrome.storage.session.set({ share: d2 })).catch(() => {});
    return { ok: true };
  }
  if (m.op === 'shareBnb') { const d = a.d; if (!d || typeof d !== 'object' || !/^0x[0-9a-fA-F]{40}$/.test(String(d.a))) return { err: 'no data' };   /* 3.31.5 */
    await chrome.storage.session.set({ share: Object.assign({}, d, { chain: 'BNB' }) }); return { ok: true }; }
  if (m.op === 'shareWin') { const { share } = await chrome.storage.session.get({ share: null }); if (share) await openShare(share); return { ok: true }; }
  if (m.op === 'applyUpdate') { UPD_GO = true; buildCheck(); return { ok: true }; }
  if (m.op === 'pos') {
    await book(c, b.pub).catch(() => {});
    const [p, usd] = await Promise.all([posAll(c, a.a, !!a.isMint, pubs), SOLX.solUsd()]);
    const L = await ledOf(p.mint, pubs);
    return Object.assign(p, { usd, pnl: pnlFly(L, p.mint, pubs, p.raw, p.value_sol) });
  }
  if (m.op === 'mevHeld') return SOLX.mevHeld(a.sig) || {};
  if (m.op === 'tx') {
    const hit = SIGS.get(a.sig); let r;
    if (hit && hit.err && hit.err.send) { RB.delete(a.sig); return { st: 'failed', why: 'no node took it: ' + hit.err.send.replace(/^no node took it: /, '') }; }
    if (hit) r = hit.err ? { st: 'failed', err: hit.err } : { st: 'processed' };
    else { if (Date.now() - (SIGQ.get(a.sig) || 0) < 450) return { st: 'pending' }; SIGQ.set(a.sig, Date.now()); r = await SOLX.txStatus(a.sig, rpcUrl(c)); }   /* the panel asks often; the node at most every 0.45 s */
    const x = RB.get(a.sig);
    if (r.st === 'pending') { if (x && Date.now() - x.t < 25000 && Date.now() - x.last > (Date.now() - x.t < 3000 ? 400 : 1500)) { x.last = Date.now(); SOLX.sendFast(x.tx64, rpcUrl(c), x.sender, true).catch(() => {}); } return r; }
    if (r.st === 'failed') {
      r.why = SOLX.whyFailed(r.err);
      if (x && /^failed on chain/.test(r.why) && (x.retried || !x.o) && await SOLX.failKind(a.sig, rpcUrl(c)).catch(() => null) === 'nosol') r.why = 'a wallet of this trade has no SOL for it: fund it or turn it off';   /* 3.42.2 */
      teleErr('tx_fail', r.why);
      /* one automatic second try: price moved past the slippage -> again with 1.5x the slippage (max 50 %); the curve migrated on the
         way -> again through its pool. Only after the chain says the first one FAILED, so it can never fill twice. */
      if (x && x.o && !x.retried) {
        x.retried = true;
        const kind0 = await SOLX.failKind(a.sig, rpcUrl(c)).catch(() => null), kind = kind0 === 'nosol' || (x.o.exact && kind0 === 'slip') ? null : kind0, slip = kind === 'slip' ? (x.o.auto ? Math.max(x.o.slip, x.o.slipCap) : Math.max(x.o.slip, Math.min(50, Math.round(x.o.slip * 1.5)))) : x.o.slip;   /* 3.21.5: at most 50 %; 3.24.0: a missed anti-sandwich slippage is retried at your preset */
        if (kind && !(kind === 'slip' && x.o.slip >= 100)) {
          if (kind === 'budget') x.o = Object.assign({}, x.o, { safe: true });
          const u = await unlockedOf(x.w || b.pub);
          if (u) {
            try {
              if (kind === 'moved') SOLX.ST.delete(x.mint + '|' + u.pub);
              const o2 = Object.assign({}, x.o, { slip }), r2 = await SOLX.trade(o2, u.seed, u.pub, rpcUrl(c));
              if (r2.sending) { const sp = r2.sending, sg = r2.sig; delete r2.sending; sp.then(() => {}, e => { SIGS.set(sg, { err: { send: String((e && e.message) || e).slice(0, 140) } }); RB.delete(sg); }); }
              if (r2.tx64) { RB.set(r2.sig, { tx64: r2.tx64, t: Date.now(), last: Date.now(), sender: r2.tip >= 0.000005 ? Math.round(r2.tip * 1e9) : 0, o: o2, mint: r2.mint, retried: true, w: u.pub }); delete r2.tx64; }
              flyAdd(r2, u.pub, r2.base ? solEq(r2.usd) : o2.sol); sigWatch(c, r2.sig).catch(() => {}); await pend(r2.sig, r2.mint, r2.side, Math.round(r2.tip * 1e9), u.pub, undefined, r2.base); if (r2.sig1) await pend(r2.sig1, r2.mint, r2.side, Math.round((r2.tip1 || 0) * 1e9), u.pub, r2.sig, r2.base);
              RB.delete(a.sig); book(c, b.pub, a.sig).catch(() => {});   /* 3.29.19: not waited for */
              return { st: 'retry', sig: r2.sig, why: kind === 'slip' ? 'price moved past your ' + x.o.slip + '% slippage' : kind === 'budget' ? 'it needed more compute' : 'the coin migrated on the way', slip, ms: r2.ms };
            } catch (e) { r.why += '; second try not sent: ' + String(e.message || e).slice(0, 120); }
          }
        } else if (kind0 === 'nosol') r.why = 'the wallet has not enough SOL for this trade (rent, fees)';   /* 3.42.2 */
        else if (kind0 === 'slip' && x.o.exact) r.why = 'the price moved more than ' + x.o.slip + '% before it landed: not ' + (x.o.side === 'buy' ? 'bought' : 'sold') + ' (Exact is on, click again at the new price)';
        else if (kind === 'slip') r.why = 'price moved past your ' + x.o.slip + '% slippage (already 100 %)';
      }
    }
    RB.delete(a.sig);
    flyLand(a.sig, r.st === 'failed'); if (r.st !== 'failed') for (const p of LIVE.ports) p.fresh();   /* landed: the panel shows the new balance now, not at the next tick */
    /* 3.29.19 (owner 1124: "sold on the chart, no sound, the panel still says selling"): the panel used to hear "landed" only after the
       ledger had booked the trade, and booking waited behind the sandwich checks' history reads in the node gate. Now "landed" goes back at
       once and the ledger books it right after. */
    book(c, b.pub, a.sig).then(ok => { if (!ok) bookSoon(c, b.pub, a.sig); }, () => bookSoon(c, b.pub, a.sig));
    return r;
  }
  if (m.op === 'fill') {   /* what a landed trade really got: SOL and tokens from the chain (the PnL ledger) */
    await book(c, b.pub, a.sig).catch(() => {});
    const { led = {} } = await chrome.storage.local.get({ led: {} });
    for (const L of Object.values(led)) { const e = L.find(y => y.sig === a.sig); if (e) return { ok: true, sol: e.sol, tok: e.tok, gas: e.gas, fee: e.fee, base: e.base, tip: e.tip }; }   /* 3.45.0: the fees of the trade too */
    return { ok: false };
  }
  if (m.op === 'resetPnl') { await MUT(async () => { const { led = {} } = await chrome.storage.local.get({ led: {} }); delete led[a.mint]; await chrome.storage.local.set({ led }); }); return { ok: true }; }
  if (m.op === 'trade') {   /* every trading wallet at once: the buy amount shared (3.43.3) / each sells its own %; one wallet failing does not stop the others */
    if (a.side !== 'sell') await licGate();   /* 3.28.0: buying needs the subscription (or the free week); selling never does */
    const K = await seedsAll(); let ready = SW.filter(w => K[w.pub]);
    if (!ready.length) throw new Error('Locked: click the HAKI icon in Chrome’s toolbar, type your password once and keep “Stay unlocked” on');
    const ck = String(a.key || ''); if (ck.length < 8) throw new Error('missing click key');
    for (const [k, v] of done) if (Date.now() - v.t > 120000) done.delete(k);
    if (done.has(ck)) return Object.assign({ dup: true }, done.get(ck).r);   /* one click = one trade */
    /* buys stack: two clicks = two buys (owner 1116). A sell waits for the one in flight: its % is of what you hold */
    const lk = a.side === 'sell' ? (a.a || '') + '|sell' : 'buy|' + ck; if (busy.has(lk)) throw new Error('a sell of this token is already in flight');
    busy.add(lk);
    try {
      const fz = feeT(c, a.side, /^auto-/.test(ck)), t0 = Date.now(); if (fz.exact && +a.mc > 0) fz.mcClick = +a.mc;
      /* 3.42.2 (owner 1207: buys "failed on volatility"): a buy from several wallets is ONE transaction, and a wallet on the list with no SOL
         (9Rf3A.., 0 SOL) could not pay its token account's rent, so the whole transaction failed on chain, the funded wallet's buy too.
         A wallet without the buy amount + 0.003 SOL (rent, fees) now sits the buy out and the panel says so; balances come from the live
         cache (no round trip), only an unknown one is read; all short = a clear error, nothing sent */
      /* 3.43.3 (owner 1208, after BNB: "да сделай на солане тоже"): a buy's amount is SHARED by the trading wallets (1 SOL on 2 = 0.5 each).
         Equal shares; a wallet short of its share (+ 0.003 SOL rent and fees + the tip) puts in what it has and the others make up the rest;
         a wallet under 0.001 SOL sits it out (named, 3.42.2); not enough in all of them = a clear error, nothing sent. Sells: each its own % */
      const skp = [], SHR = new Map();
      if (a.side === 'buy' && ready.length >= 2) {
        const tot = a.base ? +a.usd : +a.sol, d = a.base ? 6 : 9, fl = x => Math.floor(x * 10 ** d) / 10 ** d, eq = fl(tot / ready.length), u0 = rpcUrl(c);
        let bal, cap;
        if (!a.base) {
          const raw = await Promise.all(ready.map(w => { const x = BALS.get(w.pub); return x && Date.now() - x.t < 60000 ? x.v : SOLX.balance(w.pub, u0).then(v => { BALS.set(w.pub, { v, t: Date.now() }); return v; }, () => null); }));
          const res = 0.003 + Math.max(0, +fz.tip || 0); bal = raw.map(v => v == null ? null : +v / 1e9); cap = bal.map(v => v == null ? Infinity : v - res);
        } else {
          const dec = (SOLX.SUSD[a.base] || {}).dec || 6; bal = ready.map(w => { const h = SBALS.get(w.pub + '|' + a.base); return h && Date.now() - h.t < 60000 ? Number(h.v) / 10 ** dec : null; }); cap = bal.map(v => v == null ? Infinity : v);
        }
        const MIN = a.base ? 0.5 : 0.001, amt = ready.map(() => 0);
        if (cap.every(x => x >= eq)) amt.fill(eq);
        else { let left = tot, act = ready.map((_, i) => i).filter(i => cap[i] >= MIN);
          while (act.length) { const sh = left / act.length, und = act.filter(i => cap[i] < sh);
            if (!und.length) { act.forEach(i => { amt[i] = fl(sh); }); left = 0; break; }
            und.forEach(i => { amt[i] = fl(cap[i]); left -= amt[i]; }); act = act.filter(i => !und.includes(i)); }
          if (left > tot * 0.002) throw new Error('not enough ' + (a.base ? '$' : 'SOL') + ' in the trading wallets: ' + bal.reduce((s, v) => s + (v || 0), 0).toFixed(4) + ' together, this buy is ' + tot + (a.base ? '' : ' SOL + fees')); }
        const out = ready.filter((w, i) => !(amt[i] > 0)), U = x => bal[ready.indexOf(x)];
        for (const w of out) skp.push({ w: w.pub, label: w.label, skip: true, err: 'no ' + (a.base ? '$' : 'SOL') + ' (' + (U(w) != null ? U(w).toFixed(4) : '?') + '), skipped' });
        ready.forEach((w, i) => { if (amt[i] > 0) SHR.set(w.pub, amt[i]); }); if (out.length) ready = ready.filter(w => !out.includes(w));
      }
      const solW = w => !a.base && SHR.has(w.pub) ? SHR.get(w.pub) : a.sol, usdW = w => a.base && SHR.has(w.pub) ? SHR.get(w.pub) : a.usd;
      if (false && !/^auto-/.test(ck)) { const s0 = fz.slip, as = autoSlip(AMAP.get(a.a) || a.a, a.side, s0); if (as != null && as < s0) { fz.slip = as; fz.slipCap = s0; fz.auto = true; } }   /* 3.24.0 */   /* the coin's MC (in SOL) the panel showed at the click */   /* auto sell (take profit / stop): the preset slippage, it must fill */
      const one = async w => {
        const u = { seed: SOLX.unb64(K[w.pub]), pub: w.pub }, hb = BALS.get(w.pub), have = hb && Date.now() - hb.t < 60000 ? hb.v : null;
        const sk = a.base ? w.pub + '|' + a.base : null, hs = sk ? SBALS.get(sk) : null, haveB = hs && Date.now() - hs.t < 60000 ? hs.v.toString() : null;   /* 3.33.0 */
        try {
          const r = await SOLX.trade(Object.assign({ side: a.side, a: a.a, sol: solW(w), usd: usdW(w), base: a.base, pct: a.pct, maxSol: c.maxSol, isMint: !!a.isMint, have, haveB }, fz), u.seed, u.pub, rpcUrl(c));
          /* 3.11.11 (owner: "118 ms, precious milliseconds"): the trade is on the wire when SOLX.trade returns; the nodes' answers (~100 ms
             round trip) come later. Every lane refusing it = the trade failed, the panel hears it from the watch at once */
          if (r.sending) { const sp = r.sending, sg = r.sig; delete r.sending; sp.then(() => {}, e => { SIGS.set(sg, { err: { send: String((e && e.message) || e).slice(0, 140) } }); RB.delete(sg); }); }
          if (r.tx64) { if (r.sent) RB.set(r.sig, { tx64: r.tx64, t: Date.now(), last: Date.now(), sender: r.tip >= 0.000005 ? Math.round(r.tip * 1e9) : 0, mint: r.mint, w: u.pub,
            o: Object.assign({ side: a.side, a: a.a, sol: solW(w), usd: usdW(w), base: a.base, pct: a.pct, isMint: !!a.isMint, maxSol: c.maxSol }, fz) }); delete r.tx64; }
          if (r.side === 'buy' && hb) hb.v -= Math.round(((r.base ? 0 : +solW(w)) + r.tip) * 1e9);   /* until the next read */
          if (r.topup) { if (hb) hb.v += Math.round(r.topup.sol * 1e9); if (hs) { hs.v -= BigInt(Math.round(r.topup.usd * 10 ** SOLX.SUSD[a.base].dec)); if (hs.v < 0n) hs.v = 0n; } }   /* 3.40.1 */
          if (sk && r.sent) { if (r.side === 'buy' && hs) { hs.v -= BigInt(Math.round(+usdW(w) * 10 ** SOLX.SUSD[a.base].dec)); if (hs.v < 0n) hs.v = 0n; } else SBALS.delete(sk); }   /* a sell's dollars: read again */
          if (r.sent) { flyAdd(r, u.pub, r.base ? solEq(r.usd) : solW(w)); sigWatch(c, r.sig).catch(() => {}); pend(r.sig, r.mint, r.side, Math.round(r.tip * 1e9), u.pub, undefined, r.base).catch(() => {}); landNote(r.sig, Object.assign({ cap: fz.cap, so: !!fz.soru, pd: a.pd }, r), c); }   /* the ledger note is not on the click's path */
          if (r.sent && r.sig1) await pend(r.sig1, r.mint, r.side, Math.round((r.tip1 || 0) * 1e9), u.pub, r.sig, r.base);   /* 3.8.6 two steps: both count for PnL (SOL in one, tokens in the other) */
          return Object.assign(r, { w: w.pub, label: w.label }, SHR.has(w.pub) ? { amt: SHR.get(w.pub) } : {});
        } catch (e) { return { w: w.pub, label: w.label, err: String((e && e.message) || e).slice(0, 160) }; }
      };
      if (ready.length >= 2 && c.oneTx !== false && !/^auto-/.test(ck) && !a.base) {   /* 3.33.0: dollar trades go wallet by wallet (Jupiter) */   /* 3.26.0: one transaction for all the wallets (pump.fun curve) */
        const url = rpcUrl(c), mint = await SOLX.mintOf(a.a, url, !!a.isMint).catch(() => null);
        const sts = mint ? await Promise.all(ready.map(w => SOLX.pumpState(mint, w.pub, url, 2500).catch(() => null))) : [];
        const fine = mint && sts.length === ready.length && sts.every(s => s && s.native) && (a.side !== 'buy' || (+a.sol > 0 && +a.sol <= (+c.maxSol || 5)));
        const L = fine ? ready.map((w, i) => ({ seed: SOLX.unb64(K[w.pub]), pub: w.pub, st: sts[i], sol: SHR.has(w.pub) ? SHR.get(w.pub) : undefined })).filter(x => a.side === 'buy' || x.st.raw > 0n) : [];   /* 3.43.3: each its share */
        if (L.length >= 2) {
          const M = await SOLX.multiTrade(Object.assign({ side: a.side, a: a.a, sol: a.sol, pct: a.pct, maxSol: c.maxSol, isMint: !!a.isMint }, fz), L, url), list = [], lab = p => (ready.find(x => x.pub === p) || {}).label || 'Wallet';
          for (const g of M.groups) {
            if (g.sending) { const sp = g.sending, sg = g.sig; delete g.sending; sp.then(() => {}, e => { SIGS.set(sg, { err: { send: String((e && e.message) || e).slice(0, 140) } }); RB.delete(sg); }); }
            if (g.sent) { RB.set(g.sig, { tx64: g.tx64, t: Date.now(), last: Date.now(), sender: g.tip >= 0.000005 ? Math.round(g.tip * 1e9) : 0, mint, w: g.payer, retried: true }); sigWatch(c, g.sig).catch(() => {}); landNote(g.sig, { ms: M.ms, tip: g.tip, prio: g.prio, cap: fz.cap, so: !!fz.soru, pd: a.pd }, c);
              for (const p of g.pubs) pend(g.sig, mint, a.side, p === g.payer ? Math.round(g.tip * 1e9) : 0, p).catch(() => {}); }
            for (const p of g.pubs) list.push(Object.assign({ ok: true, side: a.side, mint, sig: g.sig, tip: p === g.payer ? g.tip : 0, prio: g.prio, sent: g.sent, sim_err: g.sim_err, w: p, label: lab(p), native: true, route: ['pump.fun'], batch: g.pubs.length }, SHR.has(p) ? { amt: SHR.get(p) } : {}));
          }
          for (const e of M.errs) list.push({ w: e.pub, label: lab(e.pub), err: e.err });
          list.push(...skp);
          const ok2 = list.filter(x => !x.err); if (!ok2.length) throw new Error(list.map(x => x.label + ': ' + x.err).join(' · '));
          const r = Object.assign({}, ok2[0], { list, ms: Date.now() - t0, locked: SW.length - ready.length - skp.length, txs: M.groups.length });
          done.set(ck, { t: Date.now(), r }); return r;
        }
      }
      const list = await Promise.all(ready.map(one)), ok = list.filter(x => !x.err); list.push(...skp);
      if (!ok.length && ready.length === 1 && SW.length === 1) throw new Error(list[0].err);   /* one wallet: as before */
      if (!ok.length) throw new Error(list.map(x => x.label + ': ' + x.err).join(' · '));
      const r = Object.assign({}, ok[0], { list, ms: Date.now() - t0, locked: SW.length - ready.length - skp.length });
      done.set(ck, { t: Date.now(), r }); return r;
    }
    finally { busy.delete(lk); }
  }
  throw new Error('unknown op');
}

/* live position: one WebSocket to the node, subscribed to the coin's pump.fun curve and to your token account; every change (each block,
   ~0.4 s) is pushed to the panel through its port. Coins off the curve (migrated) are re-read every 3 s instead. */
const LIVE = { ws: null, ready: null, id: 0, subs: new Map(), wait: new Map(), ports: new Set(), sigs: new Map() };
const SIGS = new Map(), SIGQ = new Map();   /* sig -> {err} as soon as the node saw it land; sig -> last time we asked the node ourselves */
async function sigWatch(c, sig) {
  if (SIGS.size > 500) SIGS.clear(); if (SIGQ.size > 500) SIGQ.clear();
  const r = await wsCall(c, 'signatureSubscribe', [sig, { commitment: 'processed' }]); if (r.result != null) LIVE.sigs.set(r.result, sig);
}
/* while a coin is open in the panel: keep the TLS connection to Helius Sender warm, so a click does not pay the handshake */
setInterval(() => { if (LIVE.ports.size) { SOLX.warmSender(); SOLX.feeRefresh(null).catch(() => {}); cfg().then(c => SOLX.mevLeaders(rpcUrl(c))).catch(() => {}); } }, 15000);
/* 3.29.18 sandwich validators: the list kept in storage ('mevBad'), the seed is in core.js.
   3.29.25 (owner 1125, buys sent slowly and not landing): one catch put a validator on the list for ever, and a bot that bought before and
   sold after a trade on a busy coin reads as a sandwich, so honest validators piled up and trades waited out their slots or skipped
   resends. Now a validator is blocked only when it was caught twice in 24 h, and for 6 h after its last catch; ALp2Gd... (core.js)
   stays blocked; the newest 50 kept. An old entry = one catch. */
const MEV_DAY = 86400000, MEV_HOLD = 6 * 3600000;
const mevHits = e => (Array.isArray(e && e.hits) ? e.hits : e && e.t ? [e.t] : []).filter(t => Date.now() - t < MEV_DAY);
const mevOn = e => { const h = mevHits(e); return h.length >= 2 && Date.now() - Math.max(...h) < MEV_HOLD; };
/* 3.43.4 (owner 1208: "на солане на волатильных монетах транзакции проходят медленно ... у Axiom и GMGN всегда проходят"): a validator
   caught twice in 24 h still held every trade in its slots for 6 h (up to 4 s each, resends skipped), against what Settings promise ("a
   sandwich is shown to you, it never holds your next trades"). On a busy coin a bot buying before you and selling after reads as a
   sandwich, so exactly on volatile coins big honest validators (4 % of the slots = ~7 % of the time held) got on the list. Now only the
   known sandwich validator (core.js seed, 0.1 % of the slots) is waited out; a caught one is recorded and shown, as Settings say */
async function mevApply() { SOLX.mevSet([]); }
mevApply().catch(() => {}); setInterval(() => { mevApply().catch(() => {}); }, 600000);
/* 3.29.19: the checks run one at a time (each reads ~14 transactions from the history), the newest 12 kept: a run of fast sells can not
   fill the node gate's history lane that the ledger booking also uses */
const MEVQ = []; let mevRun = false;
function mevQueue(c, sig, mint, side) { MEVQ.push([c, sig, mint, side]); if (MEVQ.length > 12) MEVQ.shift(); if (!mevRun) mevNext(); }
async function mevNext() { mevRun = true; try { while (MEVQ.length) { const [c, sig, mint, side] = MEVQ.shift(); await mevCheck(c, sig, mint, side).catch(() => {}); await new Promise(z => setTimeout(z, 400)); } } finally { mevRun = false; } }
async function mevCheck(c, sig, mint, side) {
  if (c.mevGuard === false || !mint || /^0x/i.test(mint)) return;
  const own = new Set((await walletsAll()).map(w => w.pub));
  const r = await SOLX.sandwichOf(sig, mint, side, own, rpcUrl(c)).catch(() => null); if (!r) return;
  const was = SOLX.MEV.bad.has(r.leader); let on = false;
  await MUT(async () => { const { mevBad = {} } = await chrome.storage.local.get({ mevBad: {} });
    const hits = mevHits(mevBad[r.leader]).concat(Date.now()).slice(-10); mevBad[r.leader] = { t: Date.now(), hits, by: r.attacker, sig, mint };
    for (const k of Object.keys(mevBad).sort((x, y) => (mevBad[y].t || 0) - (mevBad[x].t || 0)).slice(50)) delete mevBad[k];
    await chrome.storage.local.set({ mevBad }); on = mevOn(mevBad[r.leader]); });
  await mevApply().catch(() => {});
  const msg = 'Sandwiched: ' + r.attacker.slice(0, 6) + '… traded this coin right before you and the other way right after it'   /* 3.43.9 */
    + (r.listed ? ' (sandwich validator ' + r.listed.slice(0, 6) + '… was near; your trades wait out its slots)' : '. Validator ' + r.leader.slice(0, 6) + '… made the slot; noted');
  for (const p of LIVE.ports) p.say({ mev: msg });
}
const wsUrl = c => { const u = rpcUrl(c); return u ? u.replace(/^https:/, 'wss:') : 'wss://solana-rpc.publicnode.com'; };
function wsOpen(c) {
  if (LIVE.ws && LIVE.ws.readyState <= 1) return LIVE.ready;
  const ws = new WebSocket(wsUrl(c)); LIVE.ws = ws; LIVE.subs.clear();
  /* a quiet coin sends nothing for minutes: a small request every 20 s keeps the socket (and this worker) alive */
  /* 3.8.3 (owner 1117: PnL froze): a socket can die without closing. Nothing heard for 50 s (not even the getHealth answers) = dead:
     dropped and every panel subscribes again on a new one */
  LIVE.at = Date.now();
  const ka = setInterval(() => { if (LIVE.ws !== ws || ws.readyState > 1) { clearInterval(ka); return; }
    if (ws.readyState === 1 && Date.now() - LIVE.at > 50000) { clearInterval(ka); wsDrop(ws); return; }
    if (ws.readyState === 1) try { ws.send(JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'getHealth' })); } catch (_) {} }, 20000);
  LIVE.ready = new Promise((res, rej) => { ws.onopen = () => { try { ws.send(JSON.stringify({ jsonrpc: '2.0', id: ++LIVE.id, method: 'slotSubscribe' })); } catch (_) {} res(ws); }; ws.onerror = () => rej(new Error('live feed unavailable')); });
  ws.onmessage = e => {
    LIVE.at = Date.now(); let j; try { j = JSON.parse(e.data); } catch (_) { return; }
    if (j.id != null && LIVE.wait.has(j.id)) { LIVE.wait.get(j.id)(j); LIVE.wait.delete(j.id); return; }
    if (j.method === 'accountNotification') { const f = LIVE.subs.get(j.params.subscription); if (f) f(j.params.result.value, ((j.params.result || {}).context || {}).slot || 0); }   /* 3.29.4: + the slot it is from */
    if (j.method === 'slotNotification') { SLOT.v = (j.params.result || {}).slot || SLOT.v; SLOT.t = Date.now(); SOLX.mevSlot(SLOT.v); return; }
    if (j.method === 'signatureNotification') { const s = LIVE.sigs.get(j.params.subscription); if (s) { landSeen(s, ((j.params.result || {}).context || {}).slot, ((j.params.result || {}).value || {}).err); flyLand(s, ((j.params.result || {}).value || {}).err); LIVE.sigs.delete(j.params.subscription); SIGS.set(s, { err: ((j.params.result || {}).value || {}).err || null });
      for (const p of LIVE.ports) try { p.postMessage({ sigDone: s }); } catch (_) {} } }   /* 3.20.5: the panel hears it at once (was: its next 120 ms ask) */
  };
  ws.onclose = () => { if (LIVE.ws !== ws) return; LIVE.ws = null; setTimeout(() => { for (const p of LIVE.ports) p.resub(); }, 800); };
  return LIVE.ready;
}
async function wsCall(c, method, params) {
  const ws = await wsOpen(c), id = ++LIVE.id; ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
  return new Promise((res, rej) => { LIVE.wait.set(id, res); setTimeout(() => { if (LIVE.wait.delete(id)) rej(new Error('live feed timeout')); }, 6000); });
}
function wsDrop(ws) { if (LIVE.ws !== ws) return; LIVE.ws = null; try { ws.close(); } catch (_) {} setTimeout(() => { for (const p of LIVE.ports) p.resub(); }, 300); }
async function wsSub(c, addr, fn) { const r = await wsCall(c, 'accountSubscribe', [addr, { encoding: 'base64', commitment: 'processed' }]); if (r.result == null) throw new Error('subscribe refused'); LIVE.subs.set(r.result, fn); return r.result; }
function wsUnsub(c, id) { if (!LIVE.subs.delete(id) || !LIVE.ws || LIVE.ws.readyState !== 1) return; LIVE.ws.send(JSON.stringify({ jsonrpc: '2.0', id: ++LIVE.id, method: 'accountUnsubscribe', params: [id] })); }
function liveLedger() { for (const p of LIVE.ports) p.ledger(); }
/* 3.42.0 (owner 1207: "pnl долго обновляется сделай чтоб было в лайве"): the BNB panel read its position every 1 s whatever happened.
   Now every trade of the coin (its Transfer log) comes over BNB Chain's public WebSocket as soon as its block is out (about 0.45 s), and
   the panel reads its position right then (and once more 0.45 s later, for a read node a moment behind the stream). The 1 s read stays
   as the fallback. One socket for every tab, one subscription per coin, closed when no tab shows a BNB coin. Read only: nothing signed.
   Socket measured 1207 on WBNB, 20 s: 48 Club's logs come 2 ms after the block's head (p50; max 16), drpc's 7 ms (but its free tier
   refuses after a few sockets), publicnode's 11 s late (its HTTP reads are at the head; only its log stream lags): 48 Club first. */
const BWSU = ['wss://rpc-bsc.48.club/ws/', 'wss://bsc.drpc.org', 'wss://bsc-rpc.publicnode.com'];
const BWS = { ws: null, ok: false, id: 0, at: 0, want: new Map(), sub: new Map(), pend: new Map(), last: new Map(), off: 0, u: 0, got: false };
/* 3.42.1: this PC's BNB trades waiting to land (hash -> {t, at}) and every tx hash the watched coins' logs showed in the last 15 s: a trade's
   own log = it landed (a reverted tx has no logs), told to the panel at once ({bland}) instead of at its next receipt poll */
const BMINE = new Map(), BSEEN = new Map();
function bwsMine(h) { h = String(h || '').toLowerCase(); if (!/^0x[0-9a-f]{64}$/.test(h)) return; const n = Date.now(); for (const [k, v] of BMINE) if (n - v.t > 120000) BMINE.delete(k);
  const s = BSEEN.get(h); BMINE.set(h, { t: n, at: s ? s.at : 0 }); if (s) for (const p of LIVE.ports) p.say({ bland: h, at: s.at }); }
function bwsHold(t) { const tp = { say() {} }; bwsWatch(tp, t); setTimeout(() => bwsWatch(tp, null), 60000); }   /* a trade on a coin no tab watches (a list row): its logs for 60 s */
function bwsSend(method, params) { if (!BWS.ws || BWS.ws.readyState !== 1) return 0; const id = ++BWS.id; try { BWS.ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params })); } catch (_) { return 0; } return id; }
function bwsSub(t) { if (BWS.sub.has(t) || [...BWS.pend.values()].includes(t)) return; const id = bwsSend('eth_subscribe', ['logs', { address: t }]); if (id) BWS.pend.set(id, t); }
function bwsOpen() {
  if ((BWS.ws && BWS.ws.readyState <= 1) || !BWS.want.size || Date.now() < BWS.off) return;
  let ws; try { ws = new WebSocket(BWSU[BWS.u % BWSU.length]); } catch (_) { BWS.u++; BWS.off = Date.now() + 5000; return; }
  BWS.ws = ws; BWS.ok = false; BWS.got = false; BWS.sub.clear(); BWS.pend.clear(); BWS.at = Date.now();
  setTimeout(() => { if (BWS.ws !== ws || BWS.ok) return; BWS.u++; BWS.ws = null; try { ws.close(); } catch (_) {} setTimeout(bwsOpen, 300); }, 5000);   /* not open in 5 s: the next node */
  ws.onopen = () => { if (BWS.ws !== ws) return; BWS.ok = true; BWS.at = Date.now(); for (const t of BWS.want.keys()) bwsSub(t); };
  ws.onmessage = e => { if (BWS.ws !== ws) return; BWS.at = Date.now(); let j; try { j = JSON.parse(e.data); } catch (_) { return; }
    if (j.id != null && BWS.pend.has(j.id)) { const t = BWS.pend.get(j.id); BWS.pend.delete(j.id); if (j.result && BWS.want.has(t)) { BWS.sub.set(t, j.result); BWS.got = true; } else if (j.result) bwsSend('eth_unsubscribe', [j.result]);
      else if (j.error) { BWS.got = false; try { ws.close(); } catch (_) {} }   /* refused (a free tier's limit): the next node (onclose) */
      return; }
    const r = j.params && j.params.result; if (j.method !== 'eth_subscription' || !r || !r.address || r.removed) return;
    { const th = String(r.transactionHash || '').toLowerCase(), n0 = Date.now(); if (th) { if (!BSEEN.has(th)) { BSEEN.set(th, { at: n0 }); if (BSEEN.size > 3000) for (const [k, v] of BSEEN) { if (n0 - v.at > 15000) BSEEN.delete(k); else break; } }
        const mn = BMINE.get(th); if (mn && !mn.at) { mn.at = n0; for (const p of LIVE.ports) p.say({ bland: th, at: n0 }); } } }
    const t = String(r.address).toLowerCase(), ps = BWS.want.get(t), n = Date.now(); if (!ps || n - (BWS.last.get(t) || 0) < 200) return;   /* a busy coin: at most every 200 ms */
    BWS.last.set(t, n); for (const p of ps) p.say({ btick: t }); };
  ws.onclose = ws.onerror = () => { if (BWS.ws !== ws) return; if (!BWS.got) BWS.u++;   /* never subscribed there: the next node */
    BWS.ws = null; BWS.ok = false; BWS.sub.clear(); BWS.pend.clear(); if (BWS.want.size) setTimeout(bwsOpen, 3000); };
  const ka = setInterval(() => { if (BWS.ws !== ws) { clearInterval(ka); return; }   /* a reply every 20 s; silent 50 s = dead, reopened */
    if (Date.now() - BWS.at > 50000) { clearInterval(ka); try { ws.close(); } catch (_) {} BWS.ws = null; BWS.ok = false; BWS.sub.clear(); BWS.pend.clear(); setTimeout(bwsOpen, 300); } else bwsSend('net_version', []); }, 20000);
}
function bwsWatch(p, t) {   /* the BNB coin this tab shows (null: none) */
  for (const [k, ps] of BWS.want) if (ps.delete(p) && !ps.size) { BWS.want.delete(k); BWS.last.delete(k); const s = BWS.sub.get(k); BWS.sub.delete(k); if (s) bwsSend('eth_unsubscribe', [s]); }
  t = /^0x[0-9a-fA-F]{40}$/.test(t || '') ? t.toLowerCase() : null;
  if (t) { if (!BWS.want.has(t)) BWS.want.set(t, new Set()); BWS.want.get(t).add(p); if (BWS.ok) bwsSub(t); else bwsOpen(); }
  if (!BWS.want.size && BWS.ws) { const ws = BWS.ws; BWS.ws = null; BWS.ok = false; BWS.sub.clear(); BWS.pend.clear(); try { ws.close(); } catch (_) {} }
}
chrome.runtime.onConnect.addListener(port => {
  if (port.name !== 'live' || !port.sender || port.sender.id !== chrome.runtime.id) return;
  const S = { a: null, mint: null, isMint: false, ids: [], st: null, L: [], usd: null, poll: 0, rate: 0, chk: 0, lastN: 0, tm: 0, last: 0, gen: 0, c: null, pubs: [], raws: new Map(), atas: [], rsl: new Map(), ar: 0 };
  const total = () => { let t = 0n; for (const v of S.raws.values()) t += v; return t; };   /* tokens of all trading wallets */
  /* 3.29.4 (owner 1123: "after a buy the sell panel sometimes does not see it"): a token balance from an older slot (a lagging node behind
     the load balancer) never overwrites a newer one; that read showed 0 right after the buy and the Sell row stayed off */
  const setRaw = (pub, raw, sl) => { const k = S.rsl.get(pub) || 0; if (sl && sl < k) return false; if (sl) S.rsl.set(pub, sl); S.raws.set(pub, raw); return true; };
  const post = p => { try { port.postMessage(p); } catch (_) {} };
  const paint = () => {   /* at most every 120 ms: a busy coin changes every block */
    if (S.tm) return; const d = Math.max(0, 120 - (Date.now() - S.last));
    S.tm = setTimeout(async () => {
      S.tm = 0; S.last = Date.now(); if (!S.st) return;
      const st = S.st, raw = total(), v = SOLX.valueNow(Object.assign({}, st, { raw })); if (v == null) return;
      if (S.a && S.mint) AMAP.set(S.a, S.mint);
      const ac = false ? { b: autoSlip(S.mint, 'buy', feeT(S.c, 'buy').slip), s: autoSlip(S.mint, 'sell', feeT(S.c, 'sell').slip) } : null;
      post({ sym: S.sym, mint: S.mint, raw: raw.toString(), dec: st.dec, ui: Number(raw) / 10 ** st.dec, value_sol: v, usd: S.usd, pnl: pnlFly(S.L, S.mint, S.pubs, raw, v), live: true, n: S.pubs.length, aslip: ac });
    }, d);
  };
  const stop = () => { for (const id of S.ids) wsUnsub(S.c, id); S.ids = []; clearInterval(S.poll); clearInterval(S.rate); clearInterval(S.chk); clearInterval(S.ar); S.poll = S.rate = S.chk = S.ar = 0; S.rsl.clear(); if (S.st) S.st.live = false; S.st = null; };
  const readAtas = async () => {   /* 3.29.4: the token accounts read directly, kept only when not older than what the feed gave */
    const st = S.st; if (!st || !S.atas.length) return;
    const r = await SOLX.rpc('getMultipleAccounts', [S.atas.map(q => q.ata), { encoding: 'base64', commitment: 'processed' }], rpcUrl(S.c || {}), true); if (S.st !== st) return;
    const sl = ((r || {}).context || {}).slot || 0, V = (r || {}).value || []; let ch = false;
    S.atas.forEach((q, i) => { const v = V[i], d = v && SOLX.unb64(v.data[0]), raw = d && d.length >= 72 ? SOLX.u64(d, 64) : 0n; if (raw === S.raws.get(q.pub)) return;
      if (setRaw(q.pub, raw, sl)) { ch = true; if (q.pub === S.pubs[0]) { st.raw = raw; st.t = Date.now(); } } });
    if (ch) paint();
  };
  async function start(gen) {
    const c = S.c = await cfg(), SW = await selected(), b = SW[0]; if (!b || !S.a) return;
    SOLX.mevLeaders(rpcUrl(c)).catch(() => {});   /* 3.29.18 */
    const pubs = SW.map(w => w.pub); S.pubs = pubs;
    await book(c, b.pub).catch(() => {});
    const bals = new Map(pubs.filter(p => BALS.has(p)).map(p => [p, BALS.get(p).v]));   /* SOL of the trading wallets, added up (last reads to start) */
    for (const pub of pubs) wsSub(c, pub, v => { if (!v) return; bals.set(pub, v.lamports); BALS.set(pub, { v: v.lamports, t: Date.now() }); if (pub === b.pub) { BAL.v = v.lamports; BAL.t = Date.now(); }
      if (bals.size === pubs.length) post({ bal: [...bals.values()].reduce((s, x) => s + x, 0) / 1e9 }); }).then(id => { if (gen === S.gen) S.ids.push(id); else wsUnsub(c, id); }).catch(() => {});
    const p = await posAll(c, S.a, S.isMint, pubs); if (gen !== S.gen) return;
    S.mint = p.mint; S.sym = null; symOf(p.mint, rpcUrl(c)).then(x => { if (S.mint === p.mint) S.sym = x; }).catch(() => {}); S.usd = await SOLX.solUsd(); S.L = await ledOf(p.mint, pubs); coinFull(p.mint).catch(() => {});   /* for Share PnL */
    if (gen !== S.gen) return;
    post(Object.assign({}, p, { usd: S.usd, pnl: pnlFly(S.L, S.mint, pubs, p.raw, p.value_sol) }));
    S.raws = new Map(p.parts.map(q => [q.pub, BigInt(q.raw || 0)]));
    S.atas = p.parts.map(q => ({ pub: q.pub, ata: q.ata || (SOLX.ST.get(p.mint + '|' + q.pub) || {}).ata })).filter(q => q.ata);
    for (const q of S.atas) syncChain(c, q.pub, p.mint, q.ata).catch(() => {});   /* trades made outside the panel count too */
    const sT = new Map(), syncSoon = q => { clearTimeout(sT.get(q.pub)); sT.set(q.pub, setTimeout(() => { if (gen === S.gen) syncChain(c, q.pub, p.mint, q.ata).catch(() => {}); }, 1500)); };
    if (p.live) {
      const st = SOLX.ST.get(p.mint + '|' + b.pub);
      if (st) {
        S.st = st;
        try {
          if (p.live === 'curve') S.ids.push(await wsSub(c, p.bc, v => { if (!S.st || !v) return; const cv = SOLX.curveOf(SOLX.unb64(v.data[0])); S.st.curve = cv; S.lastN = Date.now(); S.st.t = Date.now(); if (cv.complete) { port.resub(); return; } if (cv.vT > 0n) pxSample(S.mint, Number(cv.vQ) / Number(cv.vT)); paint(); }));
          else {   /* migrated: the PumpSwap pool's two vaults */
            /* 3.8.4 (owner 1117: PnL stuck at the price of the last trade): always the coin's CURRENT pool object. A trade or a position read
               puts a fresh one on the shared state; the old one captured here kept getting the updates while the panel read the new one */
            const PP = () => S.st && S.st.pool, amt = v => { const d = v && SOLX.unb64(v.data[0]); return d && d.length >= 72 ? SOLX.u64(d, 64) : null; };
            const pxP = P => { if (P && P.B > 0n && P.Q > 0n) pxSample(S.mint, Number(P.Q) / Number(P.B)); };   /* 3.24.0 */
            S.ids.push(await wsSub(c, p.vb, v => { const x = amt(v), P = PP(); if (P && x != null) { P.B = x; S.lastN = Date.now(); pxP(P); paint(); } }));
            S.ids.push(await wsSub(c, p.vq, v => { const x = amt(v), P = PP(); if (P && x != null) { P.Qv = x; P.Q = x + (P.virt || 0n); S.lastN = Date.now(); pxP(P); paint(); } }));
            if (p.pool) S.ids.push(await wsSub(c, p.pool, v => { const d = v && SOLX.unb64(v.data[0]), P = PP(); if (!P || !d || d.length < 245) return; Object.assign(P, SOLX.poolFlags(d)); P.Q = P.Qv + P.virt; paint(); }));
          }
          if (p.quote && p.quote !== SOLX.WSOL) S.rate = setInterval(() => { SOLX.quoteRate(p.quote).then(paint).catch(() => {}); }, 15000);   /* the quote token's SOL price */
          for (const q of S.atas) S.ids.push(await wsSub(c, q.ata, (v, sl) => {   /* each wallet's token account */
            if (!S.st) return; const d = v && SOLX.unb64(v.data[0]), raw = d && d.length >= 72 ? SOLX.u64(d, 64) : 0n;
            if (!setRaw(q.pub, raw, sl)) return; if (q.pub === b.pub) { S.st.raw = raw; S.st.t = Date.now(); } paint(); syncSoon(q); }));
          if (gen !== S.gen) { stop(); return; }
          st.live = true; S.lastN = Date.now();
          let arN = 0; S.ar = setInterval(() => { if (gen !== S.gen) return; arN++; if (Date.now() - (S.ft || 0) < 60000 || arN % 5 === 0) readAtas().catch(() => {}); }, 3000);   /* 3.29.4: a missed token-account update can not leave the panel blind; 3.29.11: every 3 s only in the minute after a trade, else every 15 s (the free node answered 403) */
          /* watchdog (3.8.3): the feed quiet for 15 s while a direct read shows the coin moved = it stopped delivering: a new socket */
          S.chk = setInterval(async () => {
            if (gen !== S.gen || !S.st || Date.now() - S.lastN < 15000) return;
            const T = await SOLX.accs(p.live === 'curve' ? [p.bc] : [p.vb, p.vq], rpcUrl(c)).catch(() => null); if (!T || gen !== S.gen || !S.st) return;
            const amt = x => x && x.data.length >= 72 ? SOLX.u64(x.data, 64) : null;
            let moved = false;
            if (p.live === 'curve') { const cv = T[0] && T[0].data.length >= 81 ? SOLX.curveOf(T[0].data) : null; moved = !!cv && (cv.vT !== S.st.curve.vT || cv.vQ !== S.st.curve.vQ); }
            else { const B = amt(T[0]), Q = amt(T[1]), P = S.st.pool; moved = B != null && Q != null && P && (B !== P.B || Q !== P.Qv); }
            if (moved) { S.lastN = Date.now(); if (LIVE.ws) wsDrop(LIVE.ws); else port.resub(); }
          }, 8000);
          return;
        } catch (_) { S.st = null; /* no live feed: fall back to reading */ }
      }
    }
    if (gen !== S.gen) return;
    /* 3.29.23 (owner 1125, Dog on letsbonk: Holding 1.730 SOL here, 1.293 on Axiom; Jupiter's price of such coins lags): a coin on a Raydium
       LaunchLab curve is valued from the curve itself, its pool account on the live feed (like pump.fun), the quote coin's SOL rate every 15 s */
    if (p.kind === 'launchlab' && p.ll) {
      try {
        let L = null, rate = p.llq === SOLX.WSOL ? 1 : await SOLX.quoteRate(p.llq), lt = 0, ll = 0;
        const lpaint = () => { if (lt) return; lt = setTimeout(() => { lt = 0; ll = Date.now(); if (gen !== S.gen || !L || !(rate > 0)) return;
          const raw = total(), v = Number(raw) * (Number(L.Q) / Number(L.B) * rate) / 1e9;
          post({ mint: S.mint, raw: raw.toString(), dec: p.dec, ui: Number(raw) / 10 ** p.dec, value_sol: v, usd: S.usd, pnl: pnlFly(S.L, S.mint, S.pubs, raw, v), live: true, n: S.pubs.length });
        }, Math.max(0, 120 - (Date.now() - ll))); };
        const take = d => { const x = SOLX.llOf(d); if (!x) return; if (x.status !== 0) { port.resub(); return; } if (x.B > 0n && x.Q > 0n) { L = x; lpaint(); } };
        const [pa] = await SOLX.accs([p.ll], rpcUrl(c)); take(pa && pa.data);
        S.ids.push(await wsSub(c, p.ll, v => { if (v) take(SOLX.unb64(v.data[0])); }));
        for (const q of S.atas) S.ids.push(await wsSub(c, q.ata, (v, sl) => { const x = v && SOLX.unb64(v.data[0]), raw = x && x.length >= 72 ? SOLX.u64(x, 64) : 0n; if (setRaw(q.pub, raw, sl)) { lpaint(); syncSoon(q); } }));
        if (p.llq !== SOLX.WSOL) S.rate = setInterval(() => { SOLX.quoteRate(p.llq).then(v => { if (v > 0) { rate = v; lpaint(); } }).catch(() => {}); }, 15000);
        S.poll = setInterval(async () => { if (gen !== S.gen) return; const [x] = await SOLX.accs([p.ll], rpcUrl(c)).catch(() => [null]); take(x && x.data); }, 10000);   /* safety net */
        if (gen !== S.gen) { stop(); return; }
        return;
      } catch (_) { /* polling below */ }
    }
    /* 3.12.27 (owner 1120: float launchpad coin on Raydium CPMM, the PnL still not live): the coin's Raydium CPMM pool with SOL (its biggest
       on DexScreener), both vaults on the live feed: the price from the reserves on every change, like the PumpSwap pools. Else: polling. */
    try {
      const CPMM = 'CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C';
      /* 3.29.24: the pool position() found (SOL, USD1, BONK, USDC or USDT; Dog: LaunchLab -> CPMM with BONK), valued at the quote coin's
         SOL rate (every 15 s); a SOL pool found on DexScreener here as before when position() valued the coin another way */
      let pool = p.cp || null;
      if (!pool) { const J = await (await fetch('https://api.dexscreener.com/tokens/v1/solana/' + p.mint)).json();
        const pr0 = (Array.isArray(J) ? J : []).filter(x => x.dexId === 'raydium' && (x.labels || []).includes('CPMM') && [x.baseToken && x.baseToken.address, x.quoteToken && x.quoteToken.address].includes(SOLX.WSOL))
          .sort((x, y) => ((y.liquidity || {}).usd || 0) - ((x.liquidity || {}).usd || 0))[0]; pool = pr0 && pr0.pairAddress; }
      if (!pool || gen !== S.gen) throw new Error('no cpmm');
      const pr = { pairAddress: pool };
      const [pa] = await SOLX.accs([pr.pairAddress], rpcUrl(c)); if (!pa || pa.owner !== CPMM || pa.data.length < 373) throw new Error('not cpmm');
      const K = SOLX.cpmmOf(pa.data, p.mint); if (!K) throw new Error('not this coin');
      const v0 = K.v0, v1 = K.v1, tokSide = K.side, fees = K.kept;   /* protocol + fund + creator fees sit in the vaults too */
      let rate = K.quote === SOLX.WSOL ? 1 : await SOLX.quoteRate(K.quote);
      const R = [null, null], amt = v => { const x = v && SOLX.unb64(v.data[0]); return x && x.length >= 72 ? SOLX.u64(x, 64) : null; };
      const T0 = await SOLX.accs([v0, v1], rpcUrl(c)); R[0] = T0[0] ? SOLX.u64(T0[0].data, 64) : null; R[1] = T0[1] ? SOLX.u64(T0[1].data, 64) : null;
      let gt = 0, gl = 0;
      const gpaint = () => { if (gt) return; gt = setTimeout(() => { gt = 0; gl = Date.now(); if (gen !== S.gen || R[0] == null || R[1] == null || !(rate > 0)) return;
        const tokRaw = Number(R[tokSide] - fees[tokSide]), qRaw = Number(R[1 - tokSide] - fees[1 - tokSide]); if (!(tokRaw > 0 && qRaw > 0)) return;
        const raw = total(), v = Number(raw) * (qRaw * rate / tokRaw) / 1e9;
        post({ mint: S.mint, raw: raw.toString(), dec: p.dec, ui: Number(raw) / 10 ** p.dec, value_sol: v, usd: S.usd, pnl: pnlFly(S.L, S.mint, S.pubs, raw, v), live: true, n: S.pubs.length });
      }, Math.max(0, 120 - (Date.now() - gl))); };
      S.ids.push(await wsSub(c, v0, v => { const x = amt(v); if (x != null) { R[0] = x; gpaint(); } }));
      S.ids.push(await wsSub(c, v1, v => { const x = amt(v); if (x != null) { R[1] = x; gpaint(); } }));
      for (const q of S.atas) S.ids.push(await wsSub(c, q.ata, v => {   /* each wallet's token account */
        const x = v && SOLX.unb64(v.data[0]), raw = x && x.length >= 72 ? SOLX.u64(x, 64) : 0n; S.raws.set(q.pub, raw); gpaint(); syncSoon(q); }));
      if (gen !== S.gen) { stop(); return; }
      if (K.quote !== SOLX.WSOL) S.rate = setInterval(() => { SOLX.quoteRate(K.quote).then(v => { if (v > 0) { rate = v; gpaint(); } }).catch(() => {}); }, 15000);
      gpaint();
      /* safety net: a direct read every 10 s (fees, a dead socket) */
      S.poll = setInterval(async () => { if (gen !== S.gen) return; const T = await SOLX.accs([pr.pairAddress, v0, v1], rpcUrl(c)).catch(() => null); if (!T || !T[0]) return;
        { const K2 = SOLX.cpmmOf(T[0].data, p.mint); if (K2) { fees[0] = K2.kept[0]; fees[1] = K2.kept[1]; } }
        if (T[1]) R[0] = SOLX.u64(T[1].data, 64); if (T[2]) R[1] = SOLX.u64(T[2].data, 64); gpaint(); }, 10000);
      return;
    } catch (_) { /* not a Raydium CPMM coin with SOL: polling below */ }
    let lastRaw = p.raw;
    S.poll = setInterval(async () => { const q = await posAll(c, S.a, S.isMint, pubs).catch(() => null); if (q && gen === S.gen) { if (q.raw !== lastRaw) { lastRaw = q.raw; for (const a of S.atas) syncSoon(a); } post(Object.assign(q, { usd: S.usd, pnl: pnlFly(S.L, S.mint, S.pubs, q.raw, q.value_sol) })); } }, 1500);   /* 3.12.26: was 3 s (float / Raydium coins: PnL lagged) */
  }
  port.say = post;
  port.fresh = async () => { S.ft = Date.now();   /* re-read the token account (and the wallet) right after a trade lands; again 1 s later for a lagging node */
    for (const wait of [0, 600, 900, 1500, 3000]) {   /* 3.29.4: more reads, each kept only if not older than the feed's */
      if (wait) await new Promise(r => setTimeout(r, wait));
      if (!S.st || !S.atas.length) { if (!S.st && S.a) port.resub(); return; }
      try { await readAtas(); } catch (_) {}
    }
  };
  port.resub = () => { if (!S.a) return; stop(); const g = ++S.gen; start(g).catch(e => { if (g === S.gen) post({ err: String((e && e.message) || e) }); }); };
  port.ledger = async () => { if (!S.mint) return; S.L = await ledOf(S.mint, S.pubs); if (S.st) paint(); else port.resub(); };
  port.onMessage.addListener(m => { if (m && m.op === 'bwatch') { bwsWatch(port, m.a); return; } if (!m || m.op !== 'watch') return; S.a = m.a || null; S.isMint = !!m.isMint;
    if (S.a) { const h = hostOf((port.sender && port.sender.url) || ''); LHOST = h; telePing(h, /^0x/i.test(S.a) ? 'bsc' : 'sol').catch(() => {}); } if (S.a) port.resub(); else { S.gen++; stop(); } });
  LIVE.ports.add(port);
  port.onDisconnect.addListener(() => { LIVE.ports.delete(port); bwsWatch(port, null); S.gen++; stop(); if (!LIVE.ports.size && LIVE.ws && !(typeof SNIPE !== 'undefined' && SNIPE.busy())) { try { LIVE.ws.close(); } catch (_) {} LIVE.ws = null; } });
});

const SYM = new Map();
async function symOf(mint, url) {   /* 3.15.0: the coin's ticker for the wallet menu ("1.98M WIF"), cached */
  if (SYM.has(mint)) return SYM.get(mint);
  const v = await SOLX.coinMeta(mint, url).then(x => String((x && x.symbol) || '').replace(/[^\x20-\x7E]/g, '').trim().slice(0, 12) || null).catch(() => null);
  SYM.set(mint, v); return v;
}
/* 3.37.0 (owner 1206: "аватар монеты оставь, хорошая фича"): the coin's own picture beside the tokens held in the Sell header. Read here
   once per coin and sent as a 64 px PNG the panel draws into a canvas (the panel loads nothing from outside: a site's CSP could block it).
   SOL: the share card's lookup (GeckoTerminal, else the Jupiter icon), else the coin's metadata file. BNB: the token's own metadata (Flap
   metaURI(), tokenURI()), else four.meme's token page, else GeckoTerminal. IPFS: the launchpad's own gateway (Flap / pump.fun, fast, sends
   the picture already small) raced with the public ones (the public Pinata one takes ~7 s); 8 s and 3 MB at most per file. */
const PICS = new Map(), PGW = ['https://gateway.pinata.cloud/ipfs/', 'https://ipfs.io/ipfs/', 'https://dweb.link/ipfs/'];
const PGW_BSC = ['https://flap.mypinata.cloud/ipfs/', ...PGW], PGW_SOL = ['https://pump.mypinata.cloud/ipfs/', ...PGW];
const cidPath = u => { const t = String(u || '').trim(); return (t.match(/\/ipfs\/([A-Za-z0-9]{40,}[^?#\s]*)/) || t.match(/^ipfs:\/\/(?:ipfs\/)?([A-Za-z0-9]{40,}\S*)$/) || t.match(/^(Qm[1-9A-HJ-NP-Za-km-z]{44}|baf[a-z2-7]{50,})$/) || [])[1] || null; };
async function readCap(r, max, ac) {   /* the body, never more than max bytes read */
  if (+r.headers.get('content-length') > max) throw new Error('too big');
  const rd = r.body.getReader(), parts = []; let n = 0;
  for (;;) { const { done, value } = await rd.read(); if (done) break; n += value.length; if (n > max) { ac.abort(); throw new Error('too big'); } parts.push(value); }
  const b = new Uint8Array(n); let o = 0; for (const p of parts) { b.set(p, o); o += p.length; } return b;
}
async function picGet(u, json, gw) {   /* a link (https or IPFS) -> its JSON or picture bytes, from the first gateway that answers */
  const cid = cidPath(u), sm = json || !cid || cid.includes('?') ? '' : '?img-width=128&img-height=128';   /* a launchpad gateway sends it small */
  const L = cid ? (gw || PGW).map(g => g + cid + (/mypinata\.cloud/.test(g) ? sm : '')) : /^https:\/\//i.test(String(u || '')) ? [String(u)] : [];
  if (!L.length) throw new Error('no link');
  const ac = new AbortController(), tm = setTimeout(() => ac.abort(), 8000);
  try {
    return await Promise.any(L.map(x => fetch(x, { signal: ac.signal }).then(async r => {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const t = (r.headers.get('content-type') || '').split(';')[0].trim();
      if (json) { if (/html/.test(t)) throw new Error('not JSON'); return JSON.parse(new TextDecoder().decode(await readCap(r, 2e5, ac))); }
      if (/html|json|text/.test(t)) throw new Error('not a picture');
      return new Blob([await readCap(r, 3e6, ac)]);
    })));
  } finally { clearTimeout(tm); ac.abort(); }
}
const abiStr = h => { try { const s = String(h || '').replace(/^0x/, ''); if (s.length < 128) return ''; const o = parseInt(s.slice(0, 64), 16) * 2, n = parseInt(s.slice(o, o + 64), 16);
  if (!(n > 0 && n < 4096)) return ''; return new TextDecoder().decode(EVM.hexToBytes(s.slice(o + 64, o + 64 + n * 2))).trim(); } catch (_) { return ''; } };
async function picLinkBsc(a) {
  const call = sig => BSC.rpc('eth_call', [{ to: a, data: EVM.call(sig) }, 'latest']).then(abiStr).catch(() => '');
  for (const s of await Promise.all([call('metaURI()'), call('tokenURI()')])) {
    if (!s) continue; let j = null;
    if (/^data:application\/json/i.test(s)) { try { const d = s.slice(s.indexOf(',') + 1); j = JSON.parse(/;base64,/i.test(s) ? new TextDecoder().decode(Uint8Array.from(atob(d), c => c.charCodeAt(0))) : decodeURIComponent(d)); } catch (_) {} }
    else j = await picGet(s, true, PGW_BSC).catch(() => null);
    if (j && typeof j.image === 'string' && j.image) return j.image;
  }
  try { const r = await fetch('https://four.meme/meme-api/v1/private/token/get/v2?address=' + a, { signal: AbortSignal.timeout(5000) }), j = await r.json();
    if (j && j.data && typeof j.data.image === 'string' && j.data.image) return j.data.image; } catch (_) {}
  try { const j = await (await fetch('https://api.geckoterminal.com/api/v2/networks/bsc/tokens/' + a, { signal: AbortSignal.timeout(5000) })).json(), u = ((j.data || {}).attributes || {}).image_url;
    if (u && !/missing/.test(u)) return u; } catch (_) {}
  return null;
}
async function picSmall(blob) {   /* the middle square, 64 px, as PNG (base64) */
  const b0 = await createImageBitmap(blob), s = Math.min(b0.width, b0.height); if (!s) throw new Error('empty');
  const bm = await createImageBitmap(b0, (b0.width - s) >> 1, (b0.height - s) >> 1, s, s, { resizeWidth: 64, resizeHeight: 64, resizeQuality: 'high' }); b0.close();
  const cv = new OffscreenCanvas(64, 64); cv.getContext('2d').drawImage(bm, 0, 0); bm.close();
  const out = new Uint8Array(await (await cv.convertToBlob({ type: 'image/png' })).arrayBuffer());
  let t = ''; for (let i = 0; i < out.length; i += 0x8000) t += String.fromCharCode.apply(null, out.subarray(i, i + 0x8000)); return btoa(t);
}
function coinPic(a, url) {   /* coin -> {png} | {none}; a miss is asked again after 3 min */
  const h = PICS.get(a); if (h && (h.p || h.png || Date.now() - h.t < 180e3)) return h.p || h;
  const p = (async () => {
    let blob = null;
    if (/^0x[0-9a-f]{40}$/i.test(a)) { const u = await picLinkBsc(a); if (u) blob = await picGet(u, false, PGW_BSC).catch(() => null); }
    else {
      const i = await coinFull(a).catch(() => null);
      if (i && i.logo) blob = await fetch(i.logo).then(r => r.blob()).catch(() => null);
      if (!blob && i && i.image) blob = await picGet(i.image, false, PGW_SOL).catch(() => null);
      if (!blob) { const m = await SOLX.coinMeta(a, url).catch(() => null), j = m && m.uri ? await picGet(m.uri, true, PGW_SOL).catch(() => null) : null;
        if (j && typeof j.image === 'string') blob = await picGet(j.image, false, PGW_SOL).catch(() => null); }
    }
    const png = blob ? await picSmall(blob).catch(() => null) : null, r = png ? { png } : { none: true, t: Date.now() };
    PICS.set(a, r); if (PICS.size > 300) PICS.delete(PICS.keys().next().value); return r;
  })().catch(() => { const r = { none: true, t: Date.now() }; PICS.set(a, r); return r; });
  PICS.set(a, { p }); return p;
}
chrome.runtime.onMessage.addListener((m, sender, reply) => {
  if (!m || typeof m.op !== 'string') return false;
  if (m.op === 'hkey') {   /* a hotkey pressed in the site's chart frame -> the panel in the top frame of the same tab (3.20.5: side + key number) */
    const x = m.arg || {}, sd = x.s, i = +x.i; if (sender.id === chrome.runtime.id && sender.tab && (sd === 'b' || sd === 's') && i >= 0 && i < 4) chrome.tabs.sendMessage(sender.tab.id, { hkey2: { s: sd, i } }, { frameId: 0 }).catch(() => {});
    return false;
  }
  const fromPopup = sender.id === chrome.runtime.id && String(sender.url || '').startsWith(chrome.runtime.getURL('popup.html'));   /* key handling only from our own popup page, never from a page script */
  if (['import', 'unlock', 'lock', 'forget', 'rename', 'reclaim', 'move', 'bridge', 'bridgeBnb', 'bscImport', 'bscForget', 'bscExport', 'bscDustList', 'bscDustOne', 'licPay', 'snipeCfg'].includes(m.op) && !fromPopup) { reply({ err: 'not allowed here' }); return false; }
  /* 3.29.40: HAKI's own site (hkbridge.js) may only ask for a pump.fun callout check / post, nothing else */
  if ((m.site || /^https:\/\/hakitrade\.com\//.test(String(sender.url || ''))) && !['calloutCheck', 'callout'].includes(m.op)) { reply({ err: 'not allowed here' }); return false; }
  if (sender.tab && sender.tab.url) LHOST = hostOf(sender.tab.url);
  /* 3.29.31: a BigInt can not travel back to the page (Chrome passes replies as JSON): such a reply was lost and the page waited for nothing */
  const safe = v => { try { JSON.stringify(v); return v; } catch (_) { try { return JSON.parse(JSON.stringify(v, (k, x) => typeof x === 'bigint' ? x.toString() : x)); } catch (__) { return v; } } };
  handle(m).then(v => reply(safe(v)), e => { const t = String((e && e.message) || e).slice(0, 220); if (!['tx', 'wallets', 'cfg', 'pos', 'coin'].includes(m.op)) teleErr(m.op, t); reply({ err: t }); });
  return true;
});
/* 3.25.0: an optional add-on of the owner's own build (absent elsewhere: nothing happens) */
setTimeout(() => licHello(false).catch(() => {}), 3000);   /* 3.28.0: the subscription token, refreshed at most every 20 min */
/* 3.29.13 (owner 1123: "I switched snipe off, it still tries and eats money, turn it off"): the snipe add-on is not loaded at all any more.
   No migration feed, no auto snipe, no Snipe button or settings tab. */
/* try { importScripts('snipe.js'); } catch (_) {} */
