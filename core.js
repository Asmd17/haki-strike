/* HAKI Strike, standalone (owner 1116: "no server, just the extension"). Everything a trade needs, in the extension itself:
   base58, the Solana transaction layout, Ed25519 signing (WebCrypto), the wallet sealed with your password (PBKDF2-SHA256 + AES-GCM),
   Jupiter (route + swap with a Jito tip), sending to Jito's block engine and a public node. Loaded by bg.js (importScripts) and by the tests (node). */
'use strict';
const SOLX = (() => {
  const WSOL = 'So11111111111111111111111111111111111111112';
  const TOKEN_PROGS = ['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'];
  /* 3.33.0 (owner 1205: "trade in stablecoins, for BNB and for SOL", Axiom's switch SOL / USDC / USD1 next to Buy): a buy can spend USDC or
     USD1 and a sell can pay out in it, through Jupiter (one transaction, its route goes through SOL when it has to). Only these two;
     anything else asked as the currency is refused. USDS = the dollar coins a trade made elsewhere may be paid with (counted in PnL) */
  const SUSD = { EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: { sym: 'USDC', dec: 6 }, USD1ttGY1N17NEEHLmELoaybftRBUSErhqYiQzvEmuB: { sym: 'USD1', dec: 6 } };
  const USDS = Object.assign({ Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: { sym: 'USDT', dec: 6 } }, SUSD);
  const baseOf = o => { const b = o && o.base; if (!b || b === WSOL) return WSOL; if (!SUSD[b]) throw new Error('unknown currency for this trade'); return b; };
  const A = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  const CONF = { jupKey: '', soru: false, sndKey: '', rpc: '' };   /* a free key from portal.jup.ag lifts the shared per-IP limit of lite-api ("Too many requests") */
  const jbase = () => CONF.jupKey ? 'https://api.jup.ag' : 'https://lite-api.jup.ag';
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  /* Jupiter's free limits per IP (read from its x-ratelimit-* headers, 2026-11): /swap 5 per ~10 s, quotes 100. RL keeps what is left per
     kind; a trade that meets a 429 waits for the window to reset (max 10 s) and goes; a pre-build never waits and never spends the last 2. */
  const RL = {}, JW = { ms: 0 };   /* 3.12.18: time trades spent waiting for Jupiter's limit (shown in the status) */
  const kind = path => path.split('?')[0] === '/swap/v1/swap' ? 'swap' : path.startsWith('/swap/v1/swap-instructions') ? 'ix' : path.startsWith('/swap/v1/quote') ? 'quote' : 'other';   /* 3.12.18: quotes have their own counter */
  const rlLeft = k => { const x = RL[k]; return !x || Date.now() > x.reset ? Infinity : x.rem; };
  /* 3.32.1 (owner 1201, Groktimus paired to TSLAx: "big volume, I could not sell at the top"). Chain: 7 sells landed 18:33:23-36, then none
     for 11 s while the coin fell 40 %, and each later sell was quoted right before it landed (the click itself had waited). From 18:33:36
     the coin went through its quote token, where ONE pre-build costs ~7 quotes + up to 10 swap builds; the keep-ready loop (every key every
     6 s) and the hovered key (every 1.6 s) spent Jupiter's 100-per-10-s window by themselves, and the click's quote met a 429 and waited for
     the window to reset. Now every call is counted here (started in the last 10 s, and still in flight): a pre-build (soft) is refused
     before it would take the last JRES of a window (45 quotes, 60 swap builds), those are kept for your clicks; a soft call never waits. */
  const JU = {}, JFLY = {}, JRES = { quote: 45, ix: 60, swap: 2 }, JCAP = { quote: 100, ix: 100, swap: 5 };
  const jUsed = k => { const L = (JU[k] || []).filter(t => Date.now() - t < 10500); JU[k] = L; return L.length; };
  const jRoom = k => { const x = RL[k], hdr = x && Date.now() < x.reset ? x.rem - (JFLY[k] || 0) : Infinity; return JCAP[k] ? Math.min(hdr, JCAP[k] - jUsed(k)) : hdr; };
  const jSoftOk = (k, n) => !JRES[k] || jRoom(k) - (n || 1) >= JRES[k];
  const JLIM = () => Object.assign(new Error('Jupiter limit kept for your clicks'), { jlim: true });
  async function JF(path, opts, soft) {
    const k = kind(path);
    if (soft && !jSoftOk(k)) throw JLIM();
    for (let i = 0; ; i++) {
      const h = Object.assign({}, (opts || {}).headers || {}); if (CONF.jupKey) h['x-api-key'] = CONF.jupKey;
      (JU[k] = JU[k] || []).push(Date.now()); JFLY[k] = (JFLY[k] || 0) + 1;
      let r; try { r = await fetch(jbase() + path, Object.assign({}, opts || {}, { headers: h })); } finally { JFLY[k]--; }
      const rem = +r.headers.get('x-ratelimit-remaining'), rs = +r.headers.get('x-ratelimit-reset');
      if (rs > 0) RL[k] = { rem: isFinite(rem) ? rem : 0, reset: rs * 1000 };
      if (r.status !== 429 || i >= 2 || soft) return r;
      const wait = RL[k] && RL[k].reset > Date.now() ? Math.min(10000, RL[k].reset - Date.now() + 150) : [400, 1200][i];
      JW.ms += wait; await sleep(wait);
    }
  }
  const JITO = 'https://mainnet.block-engine.jito.wtf/api/v1/transactions';
  const RPC = 'https://solana-rpc.publicnode.com';   // the public mainnet-beta node answers 403 to browsers and extensions
  const TIP_MAX = 0.01, TIP_DEF = 0.0003, FEE_RESERVE = 0.004, MAX_IMPACT = 30;
  const subtle = globalThis.crypto.subtle;

  function b58e(b) {
    b = b instanceof Uint8Array ? b : new Uint8Array(b);
    let n = 0n; for (const x of b) n = n * 256n + BigInt(x);
    let s = ''; while (n > 0n) { s = A[Number(n % 58n)] + s; n /= 58n; }
    for (const x of b) { if (x) break; s = '1' + s; }
    return s;
  }
  function b58d(s) {
    let n = 0n;
    for (const ch of s) { const i = A.indexOf(ch); if (i < 0) throw new Error('not base58'); n = n * 58n + BigInt(i); }
    const out = []; while (n > 0n) { out.unshift(Number(n % 256n)); n /= 256n; }
    for (const ch of s) { if (ch !== '1') break; out.unshift(0); }
    return new Uint8Array(out);
  }
  const isAddr = s => { try { return typeof s === 'string' && s.length >= 32 && s.length <= 44 && b58d(s).length === 32; } catch (_) { return false; } };
  function cu16(b, i) { let v = 0, sh = 0; for (let k = 0; k < 3; k++) { const x = b[i + k]; v |= (x & 0x7f) << sh; sh += 7; if (!(x & 0x80)) return [v, i + k + 1]; } throw new Error('bad compact-u16'); }
  function parseTx(raw) {
    const [nsig, i] = cu16(raw, 0), sigAt = i, m = i + 64 * nsig;
    if (m >= raw.length) throw new Error('short transaction');
    if ((raw[m] & 0x80) && (raw[m] & 0x7f) !== 0) throw new Error('unsupported transaction version');
    const j = (raw[m] & 0x80) ? m + 1 : m, need = raw[j]; const [nk, k] = cu16(raw, j + 3);
    if (k + 32 * nk > raw.length) throw new Error('short transaction');
    const keys = []; for (let x = 0; x < nk; x++) keys.push(b58e(raw.slice(k + 32 * x, k + 32 * x + 32)));
    return { nsig, sigAt, msgAt: m, need, keys };
  }
  const fromB64u = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), c => c.charCodeAt(0));
  const b64 = b => { let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(s); };
  const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
  const PK8 = Uint8Array.from([0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20]);

  async function pubOf(seed) {   /* WebCrypto has no 'seed -> public key': import PKCS#8, export JWK, its x is the public key */
    const p = new Uint8Array(48); p.set(PK8); p.set(seed, 16);
    const k = await subtle.importKey('pkcs8', p, 'Ed25519', true, ['sign']);
    return b58e(fromB64u((await subtle.exportKey('jwk', k)).x));
  }
  async function sign(seed, msg) {
    const p = new Uint8Array(48); p.set(PK8); p.set(seed, 16);
    const k = await subtle.importKey('pkcs8', p, 'Ed25519', false, ['sign']);
    return new Uint8Array(await subtle.sign('Ed25519', k, msg));
  }
  /* sign a Jupiter-built transaction with OUR key only: our wallet pays and is the only signer asked for */
  async function signTx(raw, seed, pub) {
    const p = parseTx(raw);
    if (p.need !== 1 || p.nsig !== 1) throw new Error('the transaction asks for ' + p.need + ' signers');
    if (p.keys[0] !== pub) throw new Error('the transaction is not paid by your wallet');
    const sig = await sign(seed, raw.slice(p.msgAt)); const out = raw.slice(); out.set(sig, p.sigAt);
    return [out, b58e(sig)];
  }
  /* a secret key as Phantom / Solflare export it (base58, 64 bytes), a base58 seed (32) or a solana-keygen JSON array -> {seed, pub} */
  async function readSecret(s, expect) {
    s = String(s || '').trim(); let raw;
    try { raw = s.startsWith('[') ? Uint8Array.from(JSON.parse(s)) : b58d(s); } catch (_) { throw new Error('not a Solana private key'); }
    if (raw.length !== 64 && raw.length !== 32) throw new Error('a Solana private key is 32 or 64 bytes, this one is ' + raw.length);
    const seed = raw.slice(0, 32), pub = await pubOf(seed);
    if (raw.length === 64 && b58e(raw.slice(32)) !== pub) throw new Error('damaged key: its public half does not match');
    if (expect && expect !== pub) throw new Error('this key belongs to ' + pub + ', not ' + expect);
    return { seed, pub };
  }
  /* the seed sealed with the password: PBKDF2-SHA256 600k -> AES-256-GCM */
  async function kek(pass, salt) {
    const base = await subtle.importKey('raw', new TextEncoder().encode(pass), 'PBKDF2', false, ['deriveKey']);
    return subtle.deriveKey({ name: 'PBKDF2', salt, iterations: 600000, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }
  async function seal(seed, pub, pass) {
    const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(pub) }, await kek(pass, salt), seed));
    return { v: 1, pub, salt: b64(salt), iv: b64(iv), ct: b64(ct) };
  }
  async function unseal(box, pass, chk) {   /* 3.29.32: chk = how to check the opened key (BSC: its 0x address); default = the Solana public key */
    let seed;
    try { seed = new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: unb64(box.iv), additionalData: new TextEncoder().encode(box.pub) }, await kek(pass, unb64(box.salt)), unb64(box.ct))); }
    catch (_) { throw new Error('wrong password'); }
    if (chk ? !(await chk(seed)) : await pubOf(seed) !== box.pub) throw new Error('wallet data damaged');
    return seed;
  }
  function sellAmount(raw, pct) { raw = BigInt(raw); if (raw <= 0n || !(pct > 0 && pct <= 100)) return 0n; if (pct >= 100) return raw; return raw * BigInt(Math.round(pct * 100)) / 10000n; }

  /* ---- network ---- */
  /* 3.29.16 (owner 1123: "Solana node: too many requests" under the panel): right after a trade lands the panel reads the balance, the
     token accounts, the ledger history and the fill of every wallet at once; that burst passed the node's limit per second (Helius
     Developer: 50) and a read was refused. Every call to your node now goes through one gate of RG.cap calls a second: the history reads
     (getTransaction / getSignaturesForAddress, never on the click path) may fill half of it, the panel's other reads 80 %, and the reads of
     a trade being made all of it, so a click always has room. A "too many requests" answer = asked again 150 / 400 / 900 / 1500 ms later,
     and for a minute the gate holds to 70 % of the rate that was refused (a smaller plan finds its own pace). Below the limit it costs 0 ms. */
  const RW = [], RG = { cap: 40, until: 0, n429: 0, hot: 0 }, RM = [], LOWM = new Set(['getTransaction', 'getSignaturesForAddress']);
  const rwN = now => { while (RW.length && now - RW[0] >= 1000) RW.shift(); while (RM.length && now - RM[0][0] >= 1000) RM.shift(); return RW.length; };
  const rgCap = (low, now) => { const c = now < RG.until ? RG.slow : RG.cap; return Math.max(1, Math.floor(c * (low ? 0.5 : RG.hot > 0 ? 1 : 0.8))); };
  async function gate(method, low) {
    for (;;) {
      const now = Date.now(), n = rwN(now), cap = rgCap(low, now);
      if (n < cap) { RW.push(now); RM.push([now, method]); return; }
      await sleep(Math.max(10, RW[n - cap] + 1001 - now));
    }
  }
  const tooMany = (r, e) => r.status === 429 || /too many|rate.?limit/i.test(JSON.stringify(e || ''));
  function rgHit() {   /* once a second at most: a burst of refusals is one signal, not ten */
    const now = Date.now(); RG.n429++; if (now - (RG.hitT || 0) < 1000) return; RG.hitT = now;
    const seen = rwN(now), base = now < RG.until ? Math.min(RG.slow, seen) : seen; RG.slow = Math.max(4, Math.floor(base * 0.7)); RG.until = now + 60000;
  }
  const rgTop = () => { const c = {}; for (const [, m] of RM) c[m] = (c[m] || 0) + 1; return Object.entries(c).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([m, k]) => m.replace(/^get/, '') + ' ' + k).join(', '); };
  async function rpc(method, params, url, low) {
    low = low === false ? false : !!low || LOWM.has(method);   /* 3.29.26: false = the booking read of a trade you just made (not the history lane) */
    for (let i = 0; ; i++) {
      if (url) await gate(method, low);
      const r = await fetch(url || RPC, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
      const j = await r.json().catch(() => null);
      if (j && 'result' in j) return j.result;
      const e = (j && j.error) || r.status;
      if (tooMany(r, e)) { if (url) rgHit(); if (i < 4) { await sleep([150, 400, 900, 1500][i]); continue; }
        throw new Error('Solana node busy (too many requests' + (url ? ', last second: ' + rgTop() : '') + '): nothing sent, try again'); }
      throw new Error('Solana node: ' + JSON.stringify(e).slice(0, 120));
    }
  }
  async function balance(pub, url) { return ((await rpc('getBalance', [pub, { commitment: 'confirmed' }], url)) || {}).value || 0; }
  async function tokBal(owner, mint, url) {
    /* 3.29.12 (owner 1123: "Solana node: 403", the panel showed No position while he held 20.5M): "every token account of the wallet" is
       refused by the free nodes (and heavy with 3000+ accounts). The coin's own token account (its address is known) is read instead,
       with the mint for its program and decimals: one light call every node answers. The old ways stay as the fallback. */
    try {
      const [a0, a1] = await Promise.all(TOKEN_PROGS.map(p => ata(owner, p, mint)));
      const [mi, t0, t1] = await accs([mint, a0, a1], url);
      if (mi && TOKEN_PROGS.includes(mi.owner) && mi.data.length >= 45) { const ta = mi.owner === TOKEN_PROGS[0] ? t0 : t1; return { raw: ta && ta.data.length >= 72 ? u64(ta.data, 64) : 0n, dec: mi.data[44] }; }
    } catch (_) {}
    if (url) { try { return await tokBalAll(owner, mint, url); } catch (_) { return tokBalAll(owner, mint, undefined); } }
    return tokBalAll(owner, mint, url);
  }
  async function tokBalAll(owner, mint, url) {
    if (!url) {   /* the free public node refuses token-account lookups ("Request blocked"): Jupiter's holdings answer them */
      const r = await JF('/ultra/v1/holdings/' + owner); const j = await r.json().catch(() => null);
      if (!r.ok || !j) throw new Error('could not read your token balance (' + r.status + ')');
      let raw = 0n, dec = null;
      for (const x of ((j.tokens || {})[mint]) || []) { raw += BigInt(x.amount || 0); if (x.decimals != null) dec = x.decimals; }
      return { raw, dec };
    }
    let raw = 0n, dec = null;
    for (const prog of TOKEN_PROGS) {
      const r = await rpc('getTokenAccountsByOwner', [owner, { programId: prog }, { encoding: 'jsonParsed' }], url);
      for (const x of (r && r.value) || []) {
        const info = (((x.account || {}).data || {}).parsed || {}).info || {};
        if (info.mint !== mint) continue;
        const ta = info.tokenAmount || {}; raw += BigInt(ta.amount || 0); if (ta.decimals != null) dec = ta.decimals;
      }
    }
    return { raw, dec };
  }
  const MC = new Map();
  async function mintOf(a, url, known) {   /* /token/<mint> and Pulse rows hold the mint (known: no lookup); an old /meme/<pair> link holds the pair */
    if (!isAddr(a)) throw new Error('not a Solana address');
    if (a === WSOL) throw new Error('that is SOL itself');
    if (known) return a;
    if (MC.has(a)) return MC.get(a);
    let m = null;
    const acc = await rpc('getAccountInfo', [a, { encoding: 'base64', dataSlice: { offset: 0, length: 0 } }], url);
    if (TOKEN_PROGS.includes(((acc || {}).value || {}).owner)) m = a;
    else {
      try {
        const j = await (await fetch('https://api.dexscreener.com/latest/dex/pairs/solana/' + a)).json();
        for (const p of (j && j.pairs) || []) { const b = (p.baseToken || {}).address, q = (p.quoteToken || {}).address, x = b === WSOL ? q : b; if (isAddr(x) && x !== WSOL) { m = x; break; } }
      } catch (_) {}
    }
    if (!m) throw new Error('no token found for this address');
    if (MC.size > 2000) MC.clear(); MC.set(a, m); return m;
  }
  /* 3.29.28 (owner 1126 "P3 does not buy at all": three 1 SOL buys failed on chain, pump.fun error 6020 BuyZeroAmount): a 100 % slippage
     made the least-tokens-out exactly 0 and pump.fun refuses a buy that accepts 0 tokens. Slippage is used up to 99 % (the least out =
     1 % of the quote: still any price in practice); the panel keeps showing your 100 %. */
  const sbps = o => Math.min(9900, Math.round((+o.slip || 20) * 100));
  async function quote(inp, out, amount, slipBps, maxAcc, soft) {   /* soft: a pre-build (3.32.1: never waits, never takes the clicks' share) */
    const u = '/swap/v1/quote?inputMint=' + inp + '&outputMint=' + out + '&amount=' + amount + '&slippageBps=' + slipBps + '&restrictIntermediateTokens=true&maxAccounts=' + (maxAcc || 56);   /* room for our tip + priority fee in one transaction */
    const r = await JF(u, undefined, soft); const j = await r.json().catch(() => null);
    if (!r.ok || !j || !j.outAmount) throw new Error('no route: ' + String((j && (j.error || j.message)) || r.status).slice(0, 120));
    return j;
  }
  async function build(q, pub, tipLamports, soft) {
    const body = { quoteResponse: q, userPublicKey: pub, wrapAndUnwrapSol: true, dynamicComputeUnitLimit: true, dynamicSlippage: false };
    if (tipLamports > 0) body.prioritizationFeeLamports = { jitoTipLamports: tipLamports };
    const r = await JF('/swap/v1/swap', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, soft);
    const j = await r.json().catch(() => null);
    if (!j || !j.swapTransaction) throw new Error('could not build the swap: ' + String((j && (j.error || j.message)) || r.status).slice(0, 120));
    const raw = unb64(j.swapTransaction); await vetRoute(txIxs(raw), pub); return raw;   /* 3.21.5: the same check as our own routes */
  }
  /* 3.29.18 sandwich validators (owner 1124, sandwiched on 3pxmdM: validator ALp2Gd... put an 18.39 SOL buy of BphjAw...T85 at the end of
     its slot 473348380, his 1 SOL buy 5th in 473348381, the T85 sell 7th in 473348382 = all three slots its own; 10.47M tokens for 1 SOL
     where ~21M was the price): a validator sees every transaction sent to it while it makes its 4 slots (1.6 s). A trade is not sent
     while one on the block list makes this slot or the next two: it waits them out (100 ms steps, at most 2.4 s in practice, never over 4 s), then goes to the next
     validator. A resend is skipped in those slots. The list = ALp2Gd... + the validators caught sandwiching your trades (sandwichOf,
     checked after each trade lands; 3.29.25: caught twice in 24 h, blocked for 6 h after the last catch, bg.js mevApply).
     Off: Settings, Speed and fees, Skip sandwich validators. */
  /* 3.43.9 (owner 1209 "меня мевнуло": his 2 SOL buy of EPLiVM...BBBB was #97 in slot 479578216, between bot Hs7SmKV7...'s 19.34 SOL buy
     #96 and its sell #98; 100 % slippage -> ~33 % fewer tokens; that slot was Coinbase's). The bot made 538 sandwiches in 11 days and 90 %
     of them land within 24 slots of a slot of one of three tiny validators (1.3 % by chance), from 6 slots before their slot to 1 after:
     a trade sent while they make a slot or are next in line (Sender and the node hand it to the coming leaders) leaks to the bot. The
     three make ~0.1 % of the slots. A send waits while a listed validator makes a slot from 1 back to 7 ahead (~0.5 % of the time, 2.6 s
     on average, at most 5 s); the check after landing matches the coin's owner, not the fee payer (bots pay from a fresh wallet each time) */
  const MEV_SEEDS = ['ALp2GdA1eJV8vZHMHazCtTxNXe3BLUSco9LDASgjDs8R', 'HnwMGBAw5PxaX56eSYc969MorEy2NzEMPLkmBkdnJmeq', 'HLXxkmjb47spcmbbKi3UCfZ2qmFY29t8MN562AEmh2Qh', '4aRPyjsqqFsf5488a9QAaHJLQJMGwoL5P6wRtLmroe2d'];
  const MEV_BACK = 1, MEV_AHEAD = 7, MEV_CAP = 5000;
  const MEV = { on: true, seed: MEV_SEEDS[0], seeds: new Set(MEV_SEEDS), bad: new Set(MEV_SEEDS), lead: null, slot: 0, slotT: 0, slot2: 0, slot2T: 0, busy: false }, MEVH = new Map();
  const mevSlot = s => { if (s > 0) { MEV.slot = s; MEV.slotT = Date.now(); } };
  const slotEst = () => { const n = Date.now(); if (MEV.slot && n - MEV.slotT < 5000) return MEV.slot + Math.floor((n - MEV.slotT) / 400); if (MEV.slot2 && n - MEV.slot2T < 15000) return MEV.slot2 + Math.floor((n - MEV.slot2T) / 400); return 0; };
  const leaderAt = s => { const L = MEV.lead; return L && s >= L.start && s < L.start + L.list.length ? L.list[s - L.start] : null; };
  /* 3.35.0 (owner 1205: "every trade must go at once, whatever the volume"): a send waits only for the known sandwich validator (the seed,
     0.1 % of slots). The validators this extension caught itself stay on the list (shown, sandwich check) but never hold a trade: on busy
     coins honest validators get caught by bots that buy before and sell after, and each hold cost up to 2.4 s */
  const badIn = (s, n) => { if (!s) return null; for (let i = 0; i < n; i++) { const l = leaderAt(s + i); if (l && MEV.seeds.has(l)) return l; } return null; };
  const mevWin = () => { const e = slotEst(); return e ? badIn(e - MEV_BACK, MEV_BACK + MEV_AHEAD + 1) : null; };   /* 3.43.9: 1 slot back to 7 ahead (was the slot now + 2) */
  const mevBadNow = () => MEV.on ? mevWin() : null;
  async function mevLeaders(url) {   /* the validators of the next ~13 minutes, one call; asked again when it runs short */
    const s0 = slotEst(), L = MEV.lead;
    if (MEV.busy || (L && s0 && s0 + 300 < L.start + L.list.length)) return;
    MEV.busy = true;
    try { const s = await rpc('getSlot', [{ commitment: 'processed' }], url, true); MEV.slot2 = s; MEV.slot2T = Date.now();
      let list = null; for (const n of [2000, 400]) { list = await rpc('getSlotLeaders', [s, n], url, true).catch(() => null); if (Array.isArray(list) && list.length) break; }
      if (Array.isArray(list) && list.length) MEV.lead = { start: s, list, t: Date.now() }; }
    finally { MEV.busy = false; }
  }
  async function mevWait() {
    if (!MEV.on || !MEV.bad.size || !MEV.lead) return null;
    const t0 = Date.now(); let who = null;
    for (;;) { const b = mevWin(); if (!b) break; who = b; if (Date.now() - t0 > MEV_CAP) break; await sleep(100); }
    return who ? { ms: Date.now() - t0, who } : null;
  }
  const sigOf = tx64 => { try { const b = unb64(tx64); return b58e(b.slice(1, 65)); } catch (_) { return ''; } };
  async function mevGate(tx64) { const h = await mevWait(); if (h) { const g = sigOf(tx64); if (g) { MEVH.set(g, h); if (MEVH.size > 200) MEVH.delete(MEVH.keys().next().value); } } return h; }
  /* after a trade landed: one owner (not your wallets, not the pool of your trade) traded this coin your way right before you and the other
     way right after, both within a slot of yours, the second 80-125 % of the first = a sandwich. 3.43.9: matched by who owns the coin, not
     by the fee payer (bots pay each side from a fresh wallet: the old check never saw them); also says which listed validator was near */
  async function sandwichOf(sig, mint, side, own, url) {
    const st = (((await rpc('getSignatureStatuses', [[sig], { searchTransactionHistory: true }], url, true)) || {}).value || [])[0], slot = st && st.slot; if (!slot) return null;
    const near = s => !s.err && Math.abs(s.slot - slot) <= 1;
    const getT = g => rpc('getTransaction', [g, { encoding: 'jsonParsed', commitment: 'confirmed', maxSupportedTransactionVersion: 1 }], url).catch(() => null);
    const [B0, A0, T0] = await Promise.all([rpc('getSignaturesForAddress', [mint, { before: sig, limit: 6 }], url), rpc('getSignaturesForAddress', [mint, { until: sig, limit: 1000 }], url), getT(sig)]);
    const B = (B0 || []).filter(near).slice(0, 4), Af = (A0 || []).filter(near).slice(-6);
    if (!B.length || !Af.length) return null;
    const deltas = t => { const d = new Map();
      for (const b of t.meta.postTokenBalances || []) if (b.mint === mint && b.owner) d.set(b.owner, (d.get(b.owner) || 0n) + BigInt(b.uiTokenAmount.amount));
      for (const b of t.meta.preTokenBalances || []) if (b.mint === mint && b.owner) d.set(b.owner, (d.get(b.owner) || 0n) - BigInt(b.uiTokenAmount.amount));
      return d; };
    const skip = new Set([...own, ...(T0 && T0.meta ? deltas(T0).keys() : [])]);   /* the pool / curve moved the coin in your trade too */
    const who = async s => { const t = await getT(s.signature); if (!t || !t.meta) return []; const o = []; for (const [k, d] of deltas(t)) if (d !== 0n && !skip.has(k)) o.push({ k, d }); return o; };
    const ours = side === 'buy', ab = x => x < 0n ? -x : x;
    const pre = (await Promise.all(B.map(who))).flat().filter(x => (x.d > 0n) === ours); if (!pre.length) return null;
    const post = (await Promise.all(Af.map(who))).flat().filter(x => (x.d > 0n) !== ours);
    const hit = pre.find(p => post.some(q => q.k === p.k && ab(q.d) * 100n >= ab(p.d) * 80n && ab(q.d) * 100n <= ab(p.d) * 125n)); if (!hit) return null;
    const L = (await rpc('getSlotLeaders', [slot - MEV_BACK, MEV_BACK + MEV_AHEAD + 1], url, true).catch(() => null)) || [];
    const leader = L[MEV_BACK]; if (!leader) return null;
    return { leader, attacker: hit.k, slot, listed: L.find(v => MEV.seeds.has(v)) || null };
  }
  async function sendAll(tx64, url) {   /* the same signed transaction to Jito and to the node at once: ok when either took it */
    await mevGate(tx64);
    const one = async (u, params) => { try { const r = await fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'sendTransaction', params }) }); const j = await r.json(); return ['result' in j, u, JSON.stringify(j.error || '').slice(0, 100)]; } catch (e) { return [false, u, String(e).slice(0, 100)]; } };
    const rs = await Promise.all([one(JITO, [tx64, { encoding: 'base64' }]), one(url || RPC, [tx64, { encoding: 'base64', skipPreflight: true, maxRetries: 3 }])]);
    if (!rs.some(x => x[0])) throw new Error('no node took it: ' + rs.map(x => x[2]).join('; '));
    return rs.filter(x => x[0]).map(x => new URL(x[1]).host);
  }
  const NEWCOIN = /Missing token program/i, NOQ = new Map();   /* coins Jupiter has no direct SOL route for (last seen) */
  /* two clicks in the same block would make byte-identical transactions (same blockhash, amounts, accounts) and the second is dropped as a
     duplicate: each transaction gets its own compute-unit limit (+1..63 units, no cost change) so every click lands as its own trade */
  let UQ = 0; const uq = () => (UQ = UQ % 63 + 1);
  const USED = new WeakSet();
  const PMISS = new Map();   /* 3.11.4 wallet|mint|side -> why the last pre-build did not happen */
  const PREP = new Map(); const PREP_MS = 8000;   /* a pre-built trade is used for 8 s (price moves inside the slippage; the blockhash lives ~60 s).
     3.12.4: was 4 s with a rebuild every 2.5 s while hovering = ~50-75 Jupiter calls a minute, over the free limit: the hover build failed
     and the click built from scratch (owner 1119: 'sent in 288 ms, not ready'). Now rebuilt every 6 s = ~20 calls a minute. */
  const pkey = (m, side, x, o, pub) => [pub, m, side, String(x), +o.slip || 20, +o.tip, +o.prio, baseOf(o)].join('|');   /* 3.33.0: $10 of USDC and 0.01 SOL are both 10,000,000 units */   /* per wallet: it pays and signs */
  /* 3.8.0 (owner 1117, 99fes..pump "no route"): a pump.fun curve quoted in another meme coin (GTAVI). Jupiter has SOL -> GTAVI and GTAVI ->
     coin but will not chain them through a meme coin. We put both routes in one transaction: all or nothing. The second leg spends a fixed
     amount, 98 % of what the first is quoted to give (the first leg's output moves with other trades in the same block); the ~2 % rest stays
     in the wallet as the quote coin. A first leg that gives less than that fails the whole trade (nothing spent but the fee) and it is retried.
     3.29.14 (owner 1123, DnbQ..pump quoted in an xStock: "sometimes my sells do not go through"): on a fast coin the first leg often gave
     2-4 % less than its quote, the second leg asked for 98 % and the whole sell failed on chain (Jupiter 0x1788, InsufficientFunds), whatever
     the slippage was. The second leg is now Jupiter's token-ledger route: the quote coin balance is noted just before the first leg and
     the second leg spends exactly what the first one gave, more or less. The slippage you set is the only limit; no change is left over. */
  const LEG_KEEP = 0.98, LEG_ACC = 40,   /* two routes share one transaction's account room */ NOROUTE = /No routes found|NO_ROUTES_FOUND|COULD_NOT_FIND_ANY_ROUTE/i;
  /* the SOL <-> quote-coin leg: its best pool may need many accounts (a DLMM ~64) and both routes share 1232 bytes, so it is quoted at a few
     account caps at once, best output first; the coin leg (its pump.fun curve / pool) fits in 40 */
  const SOL_LEG = [64, 56, 48, 40, 32];   /* 3.9.9: 32 too, one more chance for both legs to fit one transaction */
  async function solLegs(inp, out, amt, slipBps, soft) {
    let lim = null;
    const rs = await Promise.all(SOL_LEG.map(n => quote(inp, out, amt, slipBps, n, soft).catch(e => { if (e && e.jlim) lim = e; return null; }))), seen = new Set(), L = [];
    for (const q of rs) { if (!q) continue; const k = (q.routePlan || []).map(r => (r.swapInfo || {}).ammKey).join(); if (!seen.has(k)) { seen.add(k); L.push(q); } }
    if (lim && soft) throw lim;   /* 3.32.1: a pre-build that could not ask every cap does not pick from a partial list */
    if (!L.length) throw new Error('no route: No routes found between SOL and the quote coin');
    return L.sort((a, b) => Number(b.outAmount) - Number(a.outAmount));
  }
  /* 3.12.23 (owner 1120: fills above the click on coins paired to another token): the 2 % of the first leg kept back as margin stayed in the
     wallet as quote-coin change on every trade (~2 % of a buy, ~2 % of a sell). The next trade's second leg now also spends the change already
     in the wallet (at most 5 % of the leg, so a bag of the quote coin you hold on purpose is never touched) */
  const QPG = new Map();
  async function quoteHeld(pub, qm, url) {
    let pg = QPG.get(qm); if (!pg) { const [mi] = await accs([qm], url); pg = mi && TOKEN_PROGS.includes(mi.owner) ? mi.owner : null; if (pg) QPG.set(qm, pg); }
    if (!pg) return 0n; const [a] = await accs([await ata(pub, pg, qm)], url); return a && a.data.length >= 72 ? u64(a.data, 64) : 0n;
  }
  async function viaQuote(side, m, x, slipBps, qm, o, pub, url, soft) {
    const B = baseOf(o);   /* 3.33.0: SOL, or the dollar coin the trade is in */
    const heldP = Promise.resolve(0n);   /* 3.29.14: the ledger route spends what the first leg gives, not a fixed amount: no change to add */
    let held = 0n;
    const keep = q => { const v = BigInt(q.outAmount); if (v <= 0n) throw new Error('no route: the quote coin leg gives nothing'); return v.toString(); };   /* 3.29.14: quoted for all of it */
    const pairs = [];   /* [q1, q2] in order of preference */
    let fullP = null;   /* 3.29.8: the second leg with no account limit (what two separate transactions get) */
    const fq = p => p.then(q => ({ q }), e => ({ e }));   /* 3.32.1: settled later; a pre-build refused it -> the build stops (the 95 % check below is never skipped) */
    if (side === 'buy') { const [L, h] = await Promise.all([solLegs(B, qm, String(x), slipBps, soft), heldP]); held = h; for (const q1 of L) pairs.push([q1, null]); fullP = fq(quote(qm, m, keep(L[0]), slipBps, undefined, soft)); }
    else { const [q1, h] = await Promise.all([quote(m, qm, String(x), slipBps, LEG_ACC, soft), heldP]); held = h; fullP = fq(quote(qm, B, keep(q1), slipBps, undefined, soft)); const L = await solLegs(qm, B, keep(q1), slipBps, soft); for (const q2 of L) pairs.push([q1, q2]); }
    /* 3.9.9 (owner 1118: "5 s to sell"): every candidate is built at the same time (was one after another, ~0.3 s per miss), the first
       that fits one transaction in order of output wins. 3.32.1: a pre-build tries them one after another until one fits (it is not waited for) */
    const SIZE = /too big|too many accounts/;
    const one = async ([q1, q2]) => { try { if (!q2) q2 = await quote(qm, m, keep(q1), slipBps, LEG_ACC, soft); return { q1, q2, b: await jupIx(q1, pub, o, url, soft, q2) }; } catch (e) { return { e }; } };
    let built = [];
    if (soft) { for (const p of pairs.slice(0, 5)) { const r = await one(p); built.push(r); if (r.b || (r.e && !SIZE.test(String(r.e.message)))) break; } }
    else built = await Promise.all(pairs.slice(0, 5).map(one));
    const ok = built.find(r => r.b);
    /* 3.29.8 (owner 1123 lost ~0.89 SOL: jackat -> JACKET -> SOL in one transaction, the 40-account second leg went through a tiny Meteora pool,
       0.038 SOL where the free route gave 0.926): the one-transaction route more than 5 % under the free one -> two transactions */
    const fr = await fullP; if (fr.e && fr.e.jlim) throw fr.e; const full = fr.q || null;
    if (ok && full && BigInt(ok.q2.outAmount) * 100n < BigInt(full.outAmount) * 95n) { const e = new Error('TWOTX'); e.two = true; e.q1 = null; e.qm = qm; throw e;   /* 3.29.9: step 1 quoted again with no account limit (the squeezed one gave ~52 % on a buy) */ }
    if (ok) {
      const { q1, q2, b } = ok;
      /* what trade() reads: in = SOL / tokens actually turned into the coin / SOL, out = what the second leg gives, impacts added up */
      const q = { inAmount: q1.inAmount, outAmount: q2.outAmount,
        priceImpactPct: String((+q1.priceImpactPct || 0) + (+q2.priceImpactPct || 0)), routePlan: [...(q1.routePlan || []), ...(q2.routePlan || [])], legs: 2 };
      return { q, msg: b.msg, tip: b.tip, t: Date.now() };
    }
    const hard = built.find(r => r.e && !SIZE.test(String(r.e.message))), last = (hard || built[0] || {}).e;
    if (!hard && last && !soft) { const e = new Error('TWOTX'); e.two = true; e.q1 = null; e.qm = qm; throw e; }   /* trade() goes in two steps, with this first leg */
    throw last || new Error('no route');
  }
  async function fitSmaller(side, B, m, x, slipBps, pub, o, url, soft) {
    const one = async cap => { const q = side === 'buy' ? await quote(B, m, String(x), slipBps, cap, soft) : await quote(m, B, String(x), slipBps, cap, soft);
      const b = await jupIx(q, pub, o, url, soft); return { q, msg: b.msg, tip: b.tip, t: Date.now() }; };
    const R = (await Promise.all([40, 30, 22].map(c => one(c).catch(() => null)))).filter(Boolean);
    return R.length ? R.reduce((a, b) => BigInt(b.q.outAmount) > BigInt(a.q.outAmount) ? b : a) : null;
  }
  const PTK = new Map();
  async function pairTok(m, soft) {   /* 3.39.3: the token a coin is paired with = the input of the last hop of Jupiter's SOL -> coin route */
    const c = PTK.get(m); if (c && Date.now() - c.t < 600000) return c.v;
    const q = await quote(WSOL, m, '20000000', 2000, 64, soft), L = (q.routePlan || []).map(r => r.swapInfo || {}).filter(z => z.outputMint === m);
    const v = L.length && L[L.length - 1].inputMint ? L[L.length - 1].inputMint : WSOL; PTK.set(m, { v, t: Date.now() }); if (PTK.size > 500) PTK.clear(); return v;
  }
  async function jupMake(side, m, x, o, pub, url, soft, qm) {   /* x = lamports in (buy) or tokens in (sell) -> {q, msg | raw, tip, t}; qm: the coin's quote token */
    const slipBps = sbps(o);
    /* 3.33.0: B = what the buy spends / the sell gives (SOL, USDC or USD1; x of a buy is then in its units). vq = the coin's quote token is a
       step of its own: never SOL in a dollar trade (Jupiter's direct route goes through SOL by itself), never the dollar coin itself */
    const B = baseOf(o), vq = !!qm && qm !== WSOL && qm !== B, nk = B === WSOL ? m : m + '|' + B;
    if (vq && NOQ.get(nk) > Date.now() - 60000) return viaQuote(side, m, x, slipBps, qm, o, pub, url, soft);   /* known: no direct route */
    /* 3.39.3 (owner 1206: "no USDC route for this coin yet" on a LaunchLab coin paired with FRONTIER): Jupiter routes SOL -> FRONTIER -> coin
       but not USDC -> SOL -> FRONTIER -> coin (3 steps). A dollar trade with no direct route takes the coin's own pair token as the step
       (read from the SOL route's last hop): USDC -> FRONTIER, then FRONTIER -> coin, in one transaction when it fits (the second leg spends
       exactly what the first gave), else two; the same 95 %-of-the-free-route check as every quote-coin route. A coin paired with SOL: SOL is the step */
    const viaSol = async () => { const pt = await pairTok(m, soft); if (pt === B) throw new Error('no ' + SUSD[B].sym + ' route for this coin yet: buy or sell it in SOL');
      return viaQuote(side, m, x, slipBps, pt, o, pub, url, soft).catch(e => { if (NOROUTE.test(String(e && e.message))) throw new Error('no ' + SUSD[B].sym + ' route for this coin yet: buy or sell it in SOL'); throw e; }); };
    if (!vq && B !== WSOL && NOQ.get(nk) > Date.now() - 60000) return viaSol();
    /* a brand-new coin (seen 1116: a pump.fun curve quoted in another token) is quoted by Jupiter a few seconds before its swap builder
       knows the coin's token program ("Missing token program for <mint>"): a trade asks again for up to ~4 s instead of failing */
    /* 3.29.10 (route gate 1123: a direct buy gave 6 % fewer tokens than going through the coin's quote token): for such coins the two-leg
       price is asked at the same time as the direct one; clearly better (2 %+) -> the quote-token route */
    const estP = vq ? (async () => { const a = await quote(side === 'buy' ? B : m, qm, String(x), slipBps, undefined, soft);
      return quote(qm, side === 'buy' ? m : B, String(BigInt(Math.floor(Number(a.outAmount) * 0.98))), slipBps, undefined, soft); })().catch(e => e && e.jlim ? { jlim: e } : null) : null;
    for (let i = 0; ; i++) {
      let q;
      try { q = side === 'buy' ? await quote(B, m, String(x), slipBps, undefined, soft) : await quote(m, B, String(x), slipBps, undefined, soft); }
      catch (e) { if (B !== WSOL && NOROUTE.test(String(e.message)) && !vq) { NOQ.set(nk, Date.now()); if (NOQ.size > 500) NOQ.clear(); return viaSol(); } if (!(vq && NOROUTE.test(String(e.message)))) throw e; NOQ.set(nk, Date.now()); if (NOQ.size > 500) NOQ.clear(); return viaQuote(side, m, x, slipBps, qm, o, pub, url, soft); }
      /* 3.29.6 (owner 1123, a USD-quoted pump.fun coin: "price impact 93 % is too high" on a $70 sell): the direct route went through a dead
         pool. Over 5 % impact: the route through the coin's quote token is tried too and the one that gives more wins; none in one
         transaction and the direct one is unusable -> two steps */
      const est = estP ? await estP : null; if (est && est.jlim) throw est.jlim;   /* 3.32.1: a pre-build that could not compare does not build */
      const imp0 = (+q.priceImpactPct || 0) * 100, better = k => !!est && BigInt(est.outAmount) * 100n > BigInt(q.outAmount) * BigInt(k);
      if (vq && (imp0 > 5 || better(102))) {
        try { const v = await viaQuote(side, m, x, slipBps, qm, o, pub, url, soft); if (BigInt(v.q.outAmount) > BigInt(q.outAmount)) { NOQ.set(nk, Date.now()); if (NOQ.size > 500) NOQ.clear(); return v; } }
        catch (e) { if (soft && e && e.jlim) throw e; if (imp0 > MAX_IMPACT || better(105)) { NOQ.set(nk, Date.now()); if (e.two || soft) throw e; } }   /* a hover never pre-builds the dead direct route */
      }
      let e1;
      try { const b = await jupIx(q, pub, o, url, soft); return { q, msg: b.msg, tip: b.tip, t: Date.now() }; }
      catch (e) {
        if (e.vet) throw e;
        /* 3.35.0 (owner 1205: "my trades must always go through"): a route over Solana's 1232 bytes is asked again with fewer accounts
           (40 / 30 / 22 at once) and the best one that fits is used; before, it fell to Jupiter's own transaction, as big, and nobody took it */
        if (/too big/.test(String(e.message))) { const f = await fitSmaller(side, B, m, x, slipBps, pub, o, url, soft); if (f) return f; }
        if (soft) throw e; e1 = e; }
      const fresh = NEWCOIN.test(String(e1 && e1.message));
      if (fresh && i < 4) { if (o._lap) o._lap.nc = i + 1; await sleep(900); continue; }
      const tip = Math.round(Math.min(TIP_MAX, Math.max(0, +o.tip >= 0 ? +o.tip : TIP_DEF)) * 1e9);
      try { return { q, raw: await build(q, pub, tip), tip, t: Date.now() }; }   /* the old way (Jupiter-built, Jito tip) only if ours could not be made */
      catch (e) { if (NEWCOIN.test(String(e.message))) throw new Error('Jupiter does not know this new coin yet: try again in a few seconds'); throw e; }
    }
  }
  async function prep(o, pub, url) {   /* the mouse is on a button: everything but the signature is done now */
    const side = o.side === 'sell' ? 'sell' : 'buy', m = await mintOf(o.a, url, o.isMint);
    let st = null; try { st = await pumpState(m, pub, url, 800); } catch (_) {}
    warmSender(); blockhash(url).catch(() => {}); feeRefresh(st ? ((PL.get(st.mint) || {}).pool || st.bc) : null, url).catch(() => {});
    const B = baseOf(o), stab = B !== WSOL;   /* 3.33.0: a USDC / USD1 trade always goes through Jupiter: built here, ahead */
    if (stab) { if (!(PX.v > 0)) solUsd().catch(() => {}); }
    else if (st && st.native) { await pumpConf(url); return { native: true }; }   /* a pump.fun curve: made here in ~1 ms at the click */
    else if (qcKnown(st, m)) { await pumpConf(url).catch(() => {}); return { native: true }; }   /* 3.29.21: built at the click (Jupiter + pump.fun in one transaction) */
    else if (poolOk(st)) { await ammConf(url).catch(() => {}); if (!st.live) { try { const P = await poolState(st, url); st.hpool = P; st.hpoolT = Date.now(); } catch (_) {} } return { native: true }; }   /* a PumpSwap pool: built at the click from its reserves (3.12.2: read during the hover, so the click does not wait for them) */
    let x;
    if (side === 'buy') { if (stab) { if (!(+o.usd > 0)) return null; x = BigInt(Math.round(+o.usd * 10 ** SUSD[B].dec)); } else { if (!(+o.sol > 0)) return null; x = BigInt(Math.round(+o.sol * 1e9)); } }
    else { let raw = st ? st.raw : null; if (raw == null) { try { raw = (await tokBal(pub, m, url)).raw; } catch (_) { PMISS.set(pub + '|' + m + '|sell', 'coin data did not come in time'); return null; } } x = sellAmount(raw, +o.pct); if (x <= 0n) return null; }   /* 3.12.18 */
    const k = pkey(m, side, x, o, pub), have = PREP.get(k);
    if (have && (have.p || Date.now() - have.t < PREP_MS - 2000)) return have.p || have;
    const mk = pub + '|' + m + '|' + side;
    if (!jSoftOk('quote', 3) || !jSoftOk('ix', 2)) { PMISS.set(mk, 'Jupiter limit kept for clicks'); return null; }   /* 3.12.18 / 3.32.1: quotes kept for the click */
    const p = jupMake(side, m, x, o, pub, url, true, st && st.curve && st.curve.quote);
    const hold = { p }; PREP.set(k, hold);
    try { const r = await p; if (PREP.get(k) === hold) PREP.set(k, r); PMISS.delete(mk); return r; } catch (e) { if (PREP.get(k) === hold) PREP.delete(k); if (!stab && qcOk(st) && NOJUP.test(String(e && e.message))) { QCN.set(m, Date.now()); return { native: true }; } PMISS.set(mk, 'pre-build failed: ' + String(e.message || e).slice(0, 50)); throw e; }
  }
  /* 3.29.14 (owner 1123: "sometimes my sells do not go through"; chain, 3 days: 7 sells were sent while the previous sell of the same coin
     was still landing, sized from the balance before it, and failed with nothing left to sell - 0x1788 / pump 6023).
     3.29.15 (owner: "it took 3-4 s", "I can not press"): no waiting any more. The sells of this coin sent in the last 10 s and not landed yet
     are taken off the balance (statuses read first, then the balance: a sell landing in between is counted twice = this sell is a bit
     smaller, never too big). Only when they already cover everything you hold, it waits for them (at most ~2 s). */
  const FLY = new Map();   /* wallet|mint -> [{sig, t, amt}] sells sent and not yet seen landed */
  async function sellRoom(pub, m, url) {
    const k = pub + '|' + m; let L = (FLY.get(k) || []).filter(e => Date.now() - e.t < 10000); if (!L.length) { FLY.delete(k); return null; }
    for (let i = 0; ; i++) {
      const v = L.length ? ((((await rpc('getSignatureStatuses', [L.map(e => e.sig)], url).catch(() => null)) || {}).value) || []) : [];
      const pend = L.filter((e, j) => !v[j]);   /* landed or failed ones drop out: the balance below already shows them */
      const raw = (await tokBal(pub, m, url)).raw, left = pend.reduce((a, e) => a - e.amt, raw);
      if (pend.length) FLY.set(k, pend); else FLY.delete(k);
      if (left > 0n || !pend.length || i >= 8) return { left: left > 0n ? left : 0n, pend: pend.length };
      L = pend; await sleep(250);
    }
  }
  async function trade(o, seed, pub, url) {
    RG.hot++; try { return await trade1(o, seed, pub, url); } finally { RG.hot--; }   /* 3.29.16: its node reads may use the whole gate */
  }
  async function trade1(o, seed, pub, url) {
    let oo = o;
    if (o.side === 'sell' && o.live !== false && [...FLY.keys()].some(k => k.startsWith(pub + '|'))) {   /* no sell on the wire: no extra step */
      const m = await mintOf(o.a, url, o.isMint);
      if (FLY.has(pub + '|' + m)) { const r = await sellRoom(pub, m, url).catch(() => null);
        if (r && r.left <= 0n && r.pend) throw new Error('everything you hold is already being sold (the sell sent just before is landing)');
        if (r) oo = Object.assign({}, o, { _avail: r.left }); }
    }
    const r = await trade0(oo, seed, pub, url);
    if (r && r.sent && r.sig && o.side === 'sell' && r.mint && r.amt) { const k = pub + '|' + r.mint, L = FLY.get(k) || []; L.push({ sig: r.sig, t: Date.now(), amt: BigInt(r.amt) }); FLY.set(k, L.slice(-6)); }
    return r;
  }
  async function trade0(o, seed, pub, url) {
    const t0 = Date.now(), jw0 = JW.ms, lap = {}, slip = Math.min(99, +o.slip || 20), tip = Math.min(TIP_MAX, Math.max(0, +o.tip >= 0 ? +o.tip : TIP_DEF)), prio = Math.min(PRIO_MAX, Math.max(0, +o.prio >= 0 ? +o.prio : PRIO_DEF));
    if (!(slip >= 0.1 && slip <= 100)) throw new Error('slippage must be 0.1-100 %');
    /* 3.33.0: B = the currency of this trade. USDC / USD1: Jupiter only (the pump.fun / PumpSwap / quote-coin builds trade SOL), the buy
       amount is o.usd dollars, the SOL balance only has to pay the fees, the dollar coin balance is checked (o.haveB, kept by bg.js), and
       every guard below (price impact, a sell's loss, Exact) measures in SOL at the current SOL price like a SOL trade */
    const B = baseOf(o), stab = B !== WSOL, bdec = stab ? SUSD[B].dec : 9, bsym = stab ? SUSD[B].sym : 'SOL';
    if (stab && !(PX.v > 0)) await solUsd().catch(() => {});
    const toSol = r => !stab ? r / 1e9 : PX.v > 0 ? r / 10 ** bdec / PX.v : null;
    const m = await mintOf(o.a, url, o.isMint);
    if (stab && USDS[m]) throw new Error('this coin is a dollar coin itself: trade it in SOL');
    const hov = [...PREP.keys()].some(q => q.startsWith(pub + '|' + m + '|' + (o.side === 'sell' ? 'sell' : 'buy') + '|'));   /* 3.12.2: the button was hovered */
    let st = null; try { st = await pumpState(m, pub, url, hov ? (o.side === 'buy' ? 10000 : 3000) : (o.side === 'buy' ? 2500 : 0)); } catch (_) {}
    if (o._avail != null && st) st = Object.assign({}, st, { raw: o._avail, flying: true });   /* 3.29.15: what is left after the sells still landing (the token account is not closed: they may land after this one) */
    lap.st = Date.now() - t0;
    if (!stab && o.native !== false && st && st.native) return nativeTrade(o, st, seed, pub, url, t0, tip);
    if (!stab && o.native !== false && o.pool !== false && poolOk(st)) { try { return await poolTrade(o, st, seed, pub, url, t0, tip); } catch (e) { if (!/^POOLSKIP/.test(String(e.message))) throw e; } }
    let x, sol = 0;
    if (o.side === 'buy' && stab) {   /* 3.33.0: your Max buy (SOL) holds for dollar buys too, at the current SOL price */
      const usd = +o.usd, cap = (+o.maxSol || 5) * (PX.v || 0); if (!(usd > 0)) throw new Error('amount must be above $0');
      if (cap > 0 && usd > cap) throw new Error('amount must be at most $' + Math.floor(cap) + ' (your max buy, ' + (+o.maxSol || 5) + ' SOL)');
      x = BigInt(Math.round(usd * 10 ** bdec)); sol = PX.v > 0 ? usd / PX.v : 0;
      if (o.haveB != null && BigInt(o.haveB) < x) throw new Error('not enough ' + bsym + ': the wallet has $' + (Number(o.haveB) / 10 ** bdec).toFixed(2) + ', this needs $' + usd.toFixed(2));
    }
    else if (o.side === 'buy') { sol = +o.sol; if (!(sol > 0 && sol <= (+o.maxSol || 5))) throw new Error('amount must be above 0 and at most ' + (+o.maxSol || 5) + ' SOL'); x = BigInt(Math.round(sol * 1e9)); }
    else if (o.side === 'sell') {
      const pct = +o.pct; if (!(pct > 0 && pct <= 100)) throw new Error('sell percent must be 1-100');
      x = sellAmount(st ? st.raw : o._avail != null ? o._avail : (await tokBal(pub, m, url)).raw, pct); if (x <= 0n) throw new Error('you hold none of this token');
    } else throw new Error('side must be buy or sell');
    lap.st = Date.now() - t0;
    const oo = Object.assign({}, o, { slip, tip, prio, _lap: lap, _spot: o.side === 'sell' ? spotSol(st, x) : null }), k = pkey(m, o.side, x, oo, pub), P = PREP.get(k);
    const qc = !stab && o.native !== false && qcOk(st);
    if (qc && (o.qc === true || qcKnown(st, m))) { PREP.delete(k); return qcTrade(oo, st, x, seed, pub, url, t0); }   /* 3.29.21: Jupiter has no route for it (o.qc: tests) */
    const miss = P ? '' : PMISS.get(pub + '|' + m + '|' + o.side) || ([...PREP.keys()].some(q => q.startsWith(pub + '|' + m + '|' + o.side + '|')) ? 'amount or fee changed' : 'not hovered long enough');   /* 3.12.4: the real reason (a failed hover build) first */
    PREP.delete(k);   /* taken at once: a second click right after builds its own transaction */
    let ready = P && (P.msg || P.raw) && Date.now() - P.t < PREP_MS ? P : null;
    if (!ready && P && P.p) { try { const r = await P.p; if (Date.now() - r.t < PREP_MS) ready = r; } catch (_) {} }   /* still being built: wait for it */
    if (ready && USED.has(ready)) ready = null; if (ready) USED.add(ready);
    const [b, have] = await Promise.all([ready || jupMake(o.side, m, x, oo, pub, url, false, st && st.curve && st.curve.quote).catch(e => { if (e && e.two) return { two: true, q1: e.q1, qm: e.qm }; if (qc && NOJUP.test(String(e && e.message))) return { qc: true }; throw e; }),
      o.side === 'buy' && o.live !== false ? (o.have != null ? o.have : (balance(pub, url).catch(() => {}), null)) : null]);   /* 3.12.2: no balance round trip on the click (an unknown balance skips the pre-check; the chain refuses a short wallet anyway) */
    let topped = null;
    { const ns = stab ? 0 : sol;   /* 3.33.0: a dollar buy needs SOL only for its fees */
      /* 3.40.1 (owner 1206: "not enough SOL for the fees" on a USDC buy; chose: Strike swaps a little USDC into SOL first) */
      if (stab && o.live !== false && have != null && have / 1e9 < ns + tip + prio + FEE_RESERVE) topped = await topUp(o, B, ns + (b.two ? 2 : 1) * (tip + prio) + FEE_RESERVE, have, o.side === 'buy' ? x : 0n, seed, pub, url);
      else if (have != null && have / 1e9 < ns + tip + prio + FEE_RESERVE) throw new Error('not enough SOL' + (stab ? ' for the fees' : '') + ': the wallet has ' + (have / 1e9).toFixed(4) + ', this needs about ' + (ns + tip + prio + FEE_RESERVE).toFixed(4)); }
    lap.route = Date.now() - t0 - lap.st;
    if (b.qc) { QCN.set(m, Date.now()); if (QCN.size > 500) QCN.clear(); return qcTrade(oo, st, x, seed, pub, url, t0); }
    if (b.two) return twoStep(o.side, m, x, Math.round(slip * 100), b.qm || st.curve.quote, oo, seed, pub, url, t0, b.q1).then(r => topped ? Object.assign(r, { topup: topped }) : r);
    let imp = (+b.q.priceImpactPct || 0) * 100;
    { const out = +b.q.outAmount, v = o.side === 'sell' ? oo._spot : (out > 0 ? spotSol(st, BigInt(b.q.outAmount)) : null);   /* 3.29.6: ours when we know the price */
      const so = out > 0 ? toSol(out) : null, own = o.side === 'sell' ? (v > 0 && so > 0 ? (1 - so / v) * 100 : null) : (v > 0 && sol > 0 ? (1 - v / sol) * 100 : null);
      if (own != null && isFinite(own)) imp = Math.max(0, own); else if (o.side === 'sell') imp = 0; }   /* 3.29.8: a sell is refused only on a loss we measured ourselves */
    if (imp > MAX_IMPACT) throw new Error(o.side === 'sell' ? 'this route would lose ' + imp.toFixed(0) + ' % of the position (only ' + (stab ? '$' + (+b.q.outAmount / 10 ** bdec).toFixed(2) + ' ' + bsym : (+b.q.outAmount / 1e9).toFixed(4) + ' SOL') + ' back): not sold' : 'price impact ' + imp.toFixed(0) + ' % is too high');
    /* 3.12.22 Exact: a route quoted after the click (Jupiter, a coin paired to USDC / another coin) is checked against the MC the panel showed at
       the click; allowed = the Exact % + the route's own price impact + 1.5 % for pool fees. Further = not sent (owner 1120: 170K -> 182K) */
    const bDiv = stab ? (PX.v > 0 ? 10 ** bdec * PX.v : 0) : 1e9;   /* 3.33.0: a price in the dollar coin's units -> SOL */
    if (o.exact && +o.mcClick > 0 && st && st.supply > 0n && +b.q.inAmount > 0 && +b.q.outAmount > 0 && bDiv > 0) {
      const qi = +b.q.inAmount, qo = +b.q.outAmount, mcq = (o.side === 'sell' ? qo / qi : qi / qo) * Number(st.supply) / bDiv;
      const mv = o.side === 'buy' ? mcq / o.mcClick - 1 : 1 - mcq / o.mcClick, allow = slip / 100 + Math.abs(imp) / 100 + 0.015;
      if (mv > allow) { const u = PX.v > 0 ? PX.v : 0, f = v => u ? '$' + (v * u >= 1e6 ? (v * u / 1e6).toFixed(2) + 'M' : (v * u / 1e3).toFixed(1) + 'K') : v.toFixed(0) + ' SOL';
        throw new Error('Exact: the price moved ' + (mv * 100).toFixed(1) + '% since your click (MC ' + f(+o.mcClick) + ' → ' + f(mcq) + '), not ' + (o.side === 'buy' ? 'bought' : 'sold') + '. Click again at the new price or turn Exact off'); }
    }
    let tx64, sig;
    if (b.msg) { const sg = await sign(seed, b.msg); tx64 = b64(cat(Uint8Array.of(1), sg, b.msg)); sig = b58e(sg); }
    else { const [signed, s2] = await signTx(b.raw, seed, pub); tx64 = b64(signed); sig = s2; }
    lap.sign = Date.now() - t0 - lap.st - lap.route; lap.wait = JW.ms - jw0; lap.legs = (b.q && b.q.legs) || 1; lap.raw = !b.msg;
    const res = { ok: true, side: o.side, mint: m, sig, amt: o.side === 'sell' ? String(x) : undefined, impact: +imp.toFixed(2), tip: b.tip / 1e9, prio, pre: !!ready, miss: ready ? '' : miss, lap, fast: !!b.msg, route: (b.q.routePlan || []).map(r => (r.swapInfo || {}).label), tx64 };
    if (st && st.supply > 0n && bDiv > 0) { const qi = +b.q.inAmount, qo = +b.q.outAmount; const px = o.side === 'sell' ? qo / qi : qi / qo; if (px > 0 && isFinite(px)) { res.mc0 = px * Number(st.supply) / bDiv; res.sup = st.supply.toString(); res.mcq = true; } }
    if (stab) { res.base = B; res.sym = bsym; if (o.side === 'buy') res.usd = +o.usd; }
    if (topped) res.topup = topped;
    if (o.live === false) {
      const v = ((await rpc('simulateTransaction', [tx64, { encoding: 'base64', sigVerify: true, commitment: 'processed' }], url)) || {}).value || {};
      Object.assign(res, { sent: false, sim_err: v.err || null, cu: v.unitsConsumed });
    } else { res.sending = b.msg ? sendFast(tx64, url, b.tip >= 5000 ? b.tip : 0) : sendAll(tx64, url); res.via = []; res.sent = true; }   /* 3.11.11: on the wire now; the nodes' answers are not waited for */
    if (st && !st.live) ST.delete(m + '|' + pub);
    res.ms = Date.now() - t0; return res;
  }
  /* 3.40.1: the wallet has too little SOL for a dollar trade's fees and the new accounts' rent -> $1-3 of the dollar coin (never what this
     buy spends) is swapped into SOL in a small transaction of its own (low fee, no tip race), the trade goes when it has landed. A wallet
     that cannot pay even that transaction (a fee + a wSOL account for a moment + staying rent-exempt) or has no spare dollars: told plainly */
  const TOPUP_MIN = 0.0033;
  async function topUp(o, B, needSol, have, keepRaw, seed, pub, url) {
    const sym = SUSD[B].sym, dec = SUSD[B].dec, hs = (have / 1e9).toFixed(4), head = 'not enough SOL for the fees: the wallet has ' + hs + ', this needs about ' + needSol.toFixed(4);
    if (have / 1e9 < TOPUP_MIN) throw new Error('not enough SOL for the fees: the wallet has ' + hs + ' SOL, too little even to swap ' + sym + ' into SOL. Send 0.01 SOL to it');
    if (!(PX.v > 0)) await solUsd().catch(() => {}); if (!(PX.v > 0)) throw new Error(head + ' (no SOL price to swap ' + sym + ' for it)');
    const usd = Math.min(3, Math.max(1, (needSol - have / 1e9) * PX.v * 1.5 + 0.25)), raw = BigInt(Math.ceil(usd * 10 ** dec)), hb = o.haveB != null ? BigInt(o.haveB) : await quoteHeld(pub, B, url).catch(() => null);   /* not known in the last minute: read it */
    if (hb == null || hb - keepRaw < raw) throw new Error(head + '; no spare ' + sym + ' to swap ($' + usd.toFixed(2) + ' besides this buy): send 0.01 SOL');
    const q = await quote(B, WSOL, raw.toString(), 100), b = await jupIx(q, pub, { tip: 0.0002, prio: 0.00005 }, url, false);
    const sg = await sign(seed, b.msg), sig = b58e(sg); await sendFast(b64(cat(Uint8Array.of(1), sg, b.msg)), url, b.tip >= 5000 ? b.tip : 0);
    for (let i = 0; i < 80; i++) {   /* up to ~16 s */
      await sleep(200); const s = await txStatus(sig, url).catch(() => ({ st: 'pending' }));
      if (s.st === 'failed') throw new Error('the ' + sym + ' -> SOL swap for the fees failed (' + JSON.stringify(s.err).slice(0, 50) + '): nothing bought');
      if (s.st === 'confirmed' || s.st === 'finalized') return { usd: +(Number(raw) / 10 ** dec).toFixed(2), sym, sol: +(Number(q.outAmount) / 1e9).toFixed(4), sig };
    }
    throw new Error('the ' + sym + ' -> SOL swap for the fees did not land in 16 s: nothing bought, try again');
  }
  async function nativeTrade(o, st, seed, pub, url, t0, tip) {
    const pre = Date.now() - st.t > 30;   /* the coin's state was already here when you clicked */
    if (o.side === 'buy') {
      const sol = +o.sol; if (!(sol > 0 && sol <= (+o.maxSol || 5))) throw new Error('amount must be above 0 and at most ' + (+o.maxSol || 5) + ' SOL');
      const have = o.live === false || o.have == null ? Infinity : o.have;   /* 3.12.2: no balance round trip on the click */
      const need = sol + tip + (+o.prio >= 0 ? +o.prio : PRIO_DEF) + FEE_RESERVE;
      if (have / 1e9 < need) throw new Error('not enough SOL: the wallet has ' + (have / 1e9).toFixed(4) + ', this needs about ' + need.toFixed(4));
    } else if (o.side === 'sell') { if (!(+o.pct > 0 && +o.pct <= 100)) throw new Error('sell percent must be 1-100'); if (st.raw <= 0n) throw new Error('you hold none of this token'); }
    else throw new Error('side must be buy or sell');
    const b = await pumpBuild(Object.assign({}, o, { tip }), st, pub, url);
    if (b.impact > MAX_IMPACT) throw new Error('price impact ' + b.impact.toFixed(0) + ' % is too high');
    const sg = await sign(seed, b.msg), tx64 = b64(cat(Uint8Array.of(1), sg, b.msg));
    const res = { ok: true, side: o.side, mint: st.mint, sig: b58e(sg), amt: o.side === 'sell' ? String(sellAmount(st.raw, +o.pct)) : undefined, impact: +b.impact.toFixed(2), tip: b.tip / 1e9, prio: b.prio, pre, route: ['pump.fun'], native: true, tx64,
      mc0: Number(st.curve.vQ) * Number(st.supply) / Number(st.curve.vT) / 1e9, sup: st.supply.toString() };
    if (o.live === false) {
      const v = ((await rpc('simulateTransaction', [tx64, { encoding: 'base64', sigVerify: true, commitment: 'processed' }], url)) || {}).value || {};
      Object.assign(res, { sent: false, sim_err: v.err || null, cu: v.unitsConsumed });
    } else { res.sending = sendFast(tx64, url, b.tip >= 5000 ? b.tip : 0); res.via = []; res.sent = true; }   /* 3.11.11: not waiting for the nodes' answers */
    if (!st.live) ST.delete(st.mint + '|' + pub);
    res.ms = Date.now() - t0; return res;
  }
  /* 3.29.21 (owner 1124: "no route: No routes found" on coins paired with goldcoin, a pump.fun coin that is itself paired with an xStock):
     Jupiter does not trade a pump.fun curve paired with such a coin ("not tradable"). Those curves are traded here, in ONE transaction:
     buy = Jupiter SOL -> quote coin, then pump.fun buy_exact_quote_in_v3 with it; sell = pump.fun sell_v3 into the quote coin, then Jupiter
     quote coin -> SOL spending exactly what the sell gave (Jupiter's token ledger). A buy spends 98 % of what the first leg is quoted to give
     plus up to 5 % of that coin already in the wallet; if the first leg gives less, the whole trade fails (nothing spent but the fee).
     Used only when Jupiter has no route for the coin itself; the same loss guards as every other route (price impact, Exact, sell value). */
  const QCN = new Map(), QBB = new Map(), NOJUP = /No routes found|NO_ROUTES_FOUND|COULD_NOT_FIND_ANY_ROUTE|not tradable|TOKEN_NOT_TRADABLE/i;
  const qcOk = st => !!(st && st.curve && !st.curve.complete && !st.curve.cashback && !st.curve.mayhem && st.curve.quote && st.curve.quote !== WSOL);
  const qcKnown = (st, m) => qcOk(st) && QCN.get(m) > Date.now() - 600000;
  async function qcTrade(o, st, x, seed, pub, url, t0) {
    const c = st.curve, qm = c.quote, slipBps = sbps(o), slip = BigInt(slipBps), lap = o._lap || {};
    const [conf, [mi], rate] = await Promise.all([pumpConf(url), accs([qm], url), quoteRate(qm).catch(() => null)]);
    if (!mi || !TOKEN_PROGS.includes(mi.owner)) throw new Error('quote coin not found');
    const qp = mi.owner, fee = feeOf(conf, c);
    const [abc, qbc, qus, uva, ea] = await Promise.all([ata(st.bc, st.prog, st.mint), ata(st.bc, qp, qm), ata(pub, qp, qm),
      pda([enc('user_volume_accumulator'), b58d(pub)], PUMP), pda([enc('__event_authority')], PUMP)]);
    /* the buyback part of the fee goes to a buyback wallet's account for the quote coin, which must exist: one that does, else it is made */
    let bb = QBB.get(qm), mkbb = null;
    if (!bb) { const L = await Promise.all(conf.bb.map(w => ata(w, qp, qm))), A = await accs(L, url), i = A.findIndex(a => a && a.data.length >= 72);
      if (i >= 0) { bb = L[i]; QBB.set(qm, bb); } else { bb = L[0]; mkbb = conf.bb[0]; } }
    const keys = [[conf.gl, 0, 0], [st.mint, 0, 0], [qm, 0, 0], [st.prog, 0, 0], [qp, 0, 0], [st.bc, 0, 1], [abc, 0, 1], [qbc, 0, 1], [pub, 1, 1], [st.ata, 0, 1],
      [qus, 0, 1], [uva, 0, 1], [conf.fc, 0, 0], [bb, 0, 1], [SYS, 0, 0], [ea, 0, 0], [PUMP, 0, 0]].map(([k, sg, w]) => [k, !!sg, !!w]);
    const mkAta = (owner, a, mint, prog) => ({ prog: ATAP, keys: [[pub, true, true], [a, false, true], [owner, false, false], [mint, false, false], [SYS, false, false], [prog, false, false]], data: Uint8Array.of(1) });
    const conv = j => ({ prog: j.programId, keys: j.accounts.map(a => [a.pubkey, !!a.isSigner, !!a.isWritable]), data: unb64(j.data) });
    const spotQ = Number(c.vQ) / Number(c.vT);   /* quote units per token unit, before this trade */
    let tip = Math.round(Math.min(TIP_MAX, Math.max(0, +o.tip >= 0 ? +o.tip : TIP_DEF)) * 1e9), prio = Math.min(PRIO_MAX, Math.max(0, +o.prio >= 0 ? +o.prio : PRIO_DEF));
    const make = async (j, before, mid, after, cu) => {   /* our steps + one Jupiter leg -> a v0 message */
      const jx = [...(j.setupInstructions || []).map(conv), conv(j.swapInstruction), ...(j.cleanupInstruction ? [conv(j.cleanupInstruction)] : []), ...(j.otherInstructions || []).map(conv)];
      await vetRoute(jx.map(z => ({ prog: z.prog, keys: z.keys.map(k => k[0]), data: z.data })), pub);
      if (j.tokenLedgerInstruction) await vetRoute([j.tokenLedgerInstruction].map(conv).map(z => ({ prog: z.prog, keys: z.keys.map(k => k[0]), data: z.data })), pub);
      ({ tip, prio } = smart(o, st.bc, cu, tip, prio, url));
      const ixs = [{ prog: CBP, keys: [], data: cat(Uint8Array.of(2), le(cu, 4)) }, { prog: CBP, keys: [], data: cat(Uint8Array.of(3), le(Math.floor(prio * 1e15 / cu), 8)) }, ...before];
      if (mid) ixs.push(...mid(jx)); else ixs.push(...jx);
      ixs.push(...(after || []));
      if (tip > 0) ixs.push({ prog: SYS, keys: [[pub, true, true], [HTIP[Math.floor(Math.random() * HTIP.length)], false, true]], data: cat(le(2, 4), le(tip, 8)) });
      for (const ix of ixs) for (const k of ix.keys) if (k[1] && k[0] !== pub) throw new Error('the route asks for another signer');
      const list = [...new Set(j.addressLookupTableAddresses || [])], T = j.addressesByLookupTableAddress || {}, miss = list.filter(a => !T[a] && !ALT.has(a));
      if (miss.length) { const rr = await accs(miss, url); miss.forEach((a, i) => { const d = rr[i] && rr[i].data; if (!d) return; const ks = []; for (let z = 56; z + 32 <= d.length; z += 32) ks.push(b58e(d.slice(z, z + 32))); ALT.set(a, ks); }); }
      const msg = compileV0(pub, ixs, await blockhash(url), list.map(a => [a, T[a] || ALT.get(a)]).filter(t => t[1]));
      if (65 + msg.length > 1232) throw new Error('route too big for one transaction (' + (65 + msg.length) + ' bytes)');
      return msg;
    };
    /* a route squeezed to fit one transaction can go through a dead pool (seen 1124: SOL -> goldcoin at 40 accounts = 6 % of the free
       route). Only routes within 5 % of the free one are used in one transaction; otherwise two transactions (3.8.6 style): the free
       route on its own, then pump.fun with exactly what arrived (buy), or pump.fun first, then the free route for exactly what arrived (sell). */
    const tip0 = tip, shutIx = { prog: st.prog, keys: [[st.ata, false, true], [pub, false, true], [pub, true, false]], data: Uint8Array.of(9) };
    const pumpMsg = async (body, cu) => { tip = tip0; ({ tip, prio } = smart(o, st.bc, cu, tip, prio, url));
      const ixs = [...cbIxs(cu, prio, 0), ...body]; if (tip > 0) ixs.push({ prog: SYS, keys: [[pub, true, true], [HTIP[Math.floor(Math.random() * HTIP.length)], false, true]], data: cat(le(2, 4), le(tip, 8)) });
      return compile(pub, ixs, await blockhash(url)); };
    const SIZE = /too big|too many accounts/;
    let msg = null, q = null, out, impact, err = null, two = null, sellIx = null, shut = false;
    if (o.side === 'buy') {
      const [held, L, full] = await Promise.all([quoteHeld(pub, qm, url).catch(() => 0n), solLegs(WSOL, qm, String(x), slipBps).catch(() => []), quote(WSOL, qm, String(x), slipBps).catch(() => null)]);
      const best = [full, ...L].filter(Boolean).reduce((a, z) => BigInt(z.outAmount) > a ? BigInt(z.outAmount) : a, 0n);
      if (best <= 0n) throw new Error('no route: No routes found between SOL and the quote coin');
      for (const q1 of L.filter(z => BigInt(z.outAmount) * 100n >= best * 95n).slice(0, 4)) {
        try {
          const got = BigInt(q1.outAmount), extra = held < got * 5n / 100n ? held : got * 5n / 100n, spend = got * 98n / 100n + extra;
          out = buyOut(c, fee, spend); if (out <= 0n) throw new Error('the curve has no tokens left');
          const ix = { prog: PUMP, keys, data: cat(D_BUY, le(spend, 8), le(out * (10000n - slip) / 10000n, 8), Uint8Array.of(0)) };
          const j = await jupLeg(q1, pub, false);
          const jl = +j.computeUnitLimit, cu = Math.min(1400000, (jl > 0 && jl < 1400000 ? jl : 400000) + CU_T.buy + (mkbb ? 25000 : 0) + 2000 + uq());   /* 3.43.4: 1.4M = not simulated */
          msg = await make(j, mkbb ? [mkAta(mkbb, bb, qm, qp)] : [], null, [mkAta(pub, st.ata, st.mint, st.prog), ix], cu);
          q = { inAmount: String(x), outAmount: String(out), routePlan: q1.routePlan || [], got }; break;
        } catch (e) { if (e.vet) throw e; err = e; if (!SIZE.test(String(e.message))) break; }
      }
      if (!msg) {
        if (err && !SIZE.test(String(err.message))) throw err;
        two = full && BigInt(full.outAmount) === best ? full : L[0];
        out = buyOut(c, fee, BigInt(two.outAmount)); if (out <= 0n) throw new Error('the curve has no tokens left');
        q = { inAmount: String(x), outAmount: String(out), routePlan: two.routePlan || [], got: BigInt(two.outAmount) };
      }
      const lr = rate > 0 ? rate : Number(x) / Number(q.got);   /* no price for the quote coin: the first leg's own rate */
      impact = Math.max(0, (1 - Number(out) * spotQ * lr / Number(x)) * 100);
    } else {
      const amt = x, qOut = sellOut(c, fee, amt); if (qOut <= 0n) throw new Error('this sell gives nothing');
      sellIx = { prog: PUMP, keys, data: cat(D_SELL, le(amt, 8), le(qOut * (10000n - slip) / 10000n, 8)) };
      shut = +o.pct >= 100 && amt === st.raw && !st.flying;
      const full = await quote(qm, WSOL, String(qOut), slipBps).catch(() => null), fo = full ? BigInt(full.outAmount) : 0n;
      if (fo <= 0n) throw new Error('no route: No routes found between the quote coin and SOL');
      for (const cap of [48, 40, 32]) {
        try {
          const q2 = await quote(qm, WSOL, String(qOut), slipBps, cap); if (BigInt(q2.outAmount) * 100n < fo * 95n) continue;
          const j = await jupLeg(q2, pub, false, false, true), led = conv(j.tokenLedgerInstruction);
          const cu = Math.min(1400000, 300000 + CU_T.sell + 25000 + (mkbb ? 25000 : 0) + (shut ? 6000 : 0) + 2000 + uq());
          msg = await make(j, [...(mkbb ? [mkAta(mkbb, bb, qm, qp)] : []), mkAta(pub, qus, qm, qp)], jx => [led, sellIx, ...(shut ? [shutIx] : []), ...jx], [], cu);
          q = { inAmount: String(amt), outAmount: q2.outAmount, routePlan: q2.routePlan || [] }; out = BigInt(q2.outAmount); break;
        } catch (e) { if (e.vet) throw e; err = e; }
      }
      if (!msg) { two = full; q = { inAmount: String(amt), outAmount: full.outAmount, routePlan: full.routePlan || [] }; out = fo; }
      const v = spotSol(st, amt), own = v > 0 ? (1 - Number(out) / 1e9 / v) * 100 : null; impact = own != null && isFinite(own) ? Math.max(0, own) : 0;
    }
    if (impact > MAX_IMPACT) throw new Error(o.side === 'sell' ? 'this route would lose ' + impact.toFixed(0) + ' % of the position (only ' + (Number(out) / 1e9).toFixed(4) + ' SOL back): not sold' : 'price impact ' + impact.toFixed(0) + ' % is too high');
    if (o.exact && +o.mcClick > 0 && st.supply > 0n && +q.inAmount > 0 && +q.outAmount > 0) {   /* 3.12.22 Exact, as on every other route */
      const qi = +q.inAmount, qo = +q.outAmount, mcq = (o.side === 'sell' ? qo / qi : qi / qo) * Number(st.supply) / 1e9;
      const mv = o.side === 'buy' ? mcq / o.mcClick - 1 : 1 - mcq / o.mcClick, allow = slipBps / 10000 + impact / 100 + 0.015;
      if (mv > allow) { const u = PX.v > 0 ? PX.v : 0, f = v => u ? '$' + (v * u >= 1e6 ? (v * u / 1e6).toFixed(2) + 'M' : (v * u / 1e3).toFixed(1) + 'K') : v.toFixed(0) + ' SOL';
        throw new Error('Exact: the price moved ' + (mv * 100).toFixed(1) + '% since your click (MC ' + f(+o.mcClick) + ' → ' + f(mcq) + '), not ' + (o.side === 'buy' ? 'bought' : 'sold') + '. Click again at the new price or turn Exact off'); }
    }
    lap.route = Date.now() - t0 - (lap.st || 0); lap.legs = 2;
    const labels = (q.routePlan || []).map(r => (r.swapInfo || {}).label), route = o.side === 'buy' ? [...labels, 'pump.fun'] : ['pump.fun', ...labels];
    const res = { ok: true, side: o.side, mint: st.mint, amt: o.side === 'sell' ? String(x) : undefined, impact: +impact.toFixed(2), prio, pre: false, miss: '', lap, fast: true, route, qcurve: true };
    if (st.supply > 0n) { const qi = +q.inAmount, qo = +q.outAmount, px = o.side === 'sell' ? qo / qi : qi / qo; if (px > 0 && isFinite(px)) { res.mc0 = px * Number(st.supply) / 1e9; res.sup = st.supply.toString(); res.mcq = true; } }
    if (two) {
      const qh = async () => { const [a] = await accs([qus], url); return a && a.data.length >= 72 ? u64(a.data, 64) : 0n; };
      let s1;
      if (o.side === 'buy') { const b1 = await jupIx(two, pub, o, url, false); s1 = { msg: b1.msg, tip: b1.tip }; }
      else s1 = { msg: await pumpMsg([...(mkbb ? [mkAta(mkbb, bb, qm, qp)] : []), mkAta(pub, qus, qm, qp), sellIx, ...(shut ? [shutIx] : [])], CU_T.sell + 25000 + (mkbb ? 25000 : 0) + (shut ? 6000 : 0) + uq()), tip };
      const [before, sg1] = await Promise.all([qh(), sign(seed, s1.msg)]), tx1 = b64(cat(Uint8Array.of(1), sg1, s1.msg)), sig1 = b58e(sg1);
      res.steps = 2; lap.sign = Date.now() - t0 - (lap.st || 0) - lap.route;
      if (o.live === false) {   /* test mode: only the first step can be simulated (the second spends what it gives) */
        const v = ((await rpc('simulateTransaction', [tx1, { encoding: 'base64', sigVerify: true, commitment: 'processed' }], url)) || {}).value || {};
        return Object.assign(res, { sig: sig1, sent: false, sim_err: v.err || null, cu: v.unitsConsumed, tip: s1.tip / 1e9, tx64: tx1, ms: Date.now() - t0 });
      }
      await sendFast(tx1, url, s1.tip >= 5000 ? s1.tip : 0);
      let got = 0n;
      for (let i = 0; i < 160 && got <= 0n; i++) {   /* up to ~24 s */
        await sleep(150);
        got = (await qh().catch(() => before)) - before;
        if (got <= 0n && i % 6 === 5) { const s = await txStatus(sig1, url).catch(() => ({ st: 'pending' })); if (s.st === 'failed') throw new Error('step 1 of 2 failed (' + JSON.stringify(s.err).slice(0, 60) + '): nothing was swapped'); }
      }
      if (got <= 0n) throw new Error('step 1 of 2 did not land in time: check the wallet for the quote coin');
      try {
        let msg2, tip2;
        if (o.side === 'buy') {
          let c2 = c; try { const [cv] = await accs([st.bc], url); if (cv && cv.owner === PUMP && cv.data.length >= 81) c2 = curveOf(cv.data); } catch (_) {}
          const o2 = buyOut(c2, feeOf(conf, c2), got); if (o2 <= 0n) throw new Error('the curve has no tokens left');
          msg2 = await pumpMsg([mkAta(pub, st.ata, st.mint, st.prog), { prog: PUMP, keys, data: cat(D_BUY, le(got, 8), le(o2 * (10000n - slip) / 10000n, 8), Uint8Array.of(0)) }], CU_T.buy + uq()); tip2 = tip;
        } else {
          const q2 = await quote(qm, WSOL, got.toString(), slipBps), exp = Number(got) * (rate > 0 ? rate : Number(out) / Number(BigInt(two.inAmount)));
          if (exp > 0 && Number(q2.outAmount) < exp * (1 - MAX_IMPACT / 100)) throw new Error('its route gives only ' + (Number(q2.outAmount) / 1e9).toFixed(4) + ' SOL for ' + (exp / 1e9).toFixed(4) + ' SOL of the quote coin, not sent');
          const b2 = await jupIx(q2, pub, o, url, false); msg2 = b2.msg; tip2 = b2.tip;
        }
        const sg2 = await sign(seed, msg2), tx2 = b64(cat(Uint8Array.of(1), sg2, msg2)), via = await sendFast(tx2, url, tip2 >= 5000 ? tip2 : 0);
        if (!st.live) ST.delete(st.mint + '|' + pub);
        return Object.assign(res, { sig: b58e(sg2), sig1, sent: true, via, tx64: tx2, tip: tip2 / 1e9, tip1: s1.tip / 1e9, ms: Date.now() - t0 });
      } catch (e) { throw new Error('step 2 of 2 failed: ' + String(e.message || e).slice(0, 80) + '. The quote coin from step 1 is in your wallet'); }
    }
    const sg = await sign(seed, msg), tx64 = b64(cat(Uint8Array.of(1), sg, msg));
    lap.sign = Date.now() - t0 - (lap.st || 0) - lap.route;
    Object.assign(res, { sig: b58e(sg), tip: tip / 1e9, tx64 });
    if (o.live === false) {
      const v = ((await rpc('simulateTransaction', [tx64, { encoding: 'base64', sigVerify: true, commitment: 'processed' }], url)) || {}).value || {};
      Object.assign(res, { sent: false, sim_err: v.err || null, cu: v.unitsConsumed });
    } else { res.sending = sendFast(tx64, url, tip >= 5000 ? tip : 0); res.via = []; res.sent = true; }
    if (!st.live) ST.delete(st.mint + '|' + pub);
    res.ms = Date.now() - t0; return res;
  }
  /* 3.8.6 (owner 1118: "route too big for one transaction (1322 bytes)"): when both routes of a quote-coin trade do not fit one transaction,
     two: SOL -> quote coin (or coin -> quote coin), wait until it lands, then exactly what arrived -> coin (or SOL). Slower (~1-2 s more) and
     not all-or-nothing: if the second step fails, the quote coin stays in the wallet and the error says so. */
  async function twoStep(side, m, x, slipBps, qm, o, seed, pub, url, t0, pq1) {
    const B = baseOf(o), rB = baseRate(B), bx = B === WSOL ? {} : { base: B, sym: SUSD[B].sym, usd: side === 'buy' ? +o.usd : undefined };   /* 3.33.0 */
    const q1 = pq1 && pq1.inAmount === String(x) ? pq1 : side === 'buy' ? await quote(B, qm, String(x), slipBps) : await quote(m, qm, String(x), slipBps);
    let imp1 = (+q1.priceImpactPct || 0) * 100;
    { const rate = quoteRateCached(qm), base = side === 'buy' ? Number(x) * (rB || 0) : (+o._spot || 0) * 1e9;   /* 3.29.6: step 1 measured from our prices (lamports per quote unit) */
      if (rate > 0 && base > 0 && +q1.outAmount > 0) imp1 = Math.max(0, (1 - Number(q1.outAmount) * rate / base) * 100); else if (side === 'sell') imp1 = 0; }
    if (imp1 > MAX_IMPACT) throw new Error('price impact ' + imp1.toFixed(0) + ' % is too high');
    const [[mi], b1] = await Promise.all([accs([qm], url), jupIx(q1, pub, o, url, false)]); if (!mi || !TOKEN_PROGS.includes(mi.owner)) throw new Error('quote coin not found');
    const qa = await ata(pub, mi.owner, qm), held = qm === WSOL ? async () => BigInt(await balance(pub, url)) : async () => { const [a] = await accs([qa], url); return a && a.data.length >= 72 ? u64(a.data, 64) : 0n; };   /* 3.39.3 */
    const [before, sg1] = await Promise.all([held(), sign(seed, b1.msg)]), tx1 = b64(cat(Uint8Array.of(1), sg1, b1.msg)), sig1 = b58e(sg1);
    if (o.live === false) {   /* test mode: only the first step can be simulated (the second spends what it gives) */
      const v = ((await rpc('simulateTransaction', [tx1, { encoding: 'base64', sigVerify: true, commitment: 'processed' }], url)) || {}).value || {};
      return Object.assign({ ok: true, side, mint: m, sig: sig1, sent: false, sim_err: v.err || null, cu: v.unitsConsumed, tip: b1.tip / 1e9, prio: o.prio, route: (q1.routePlan || []).map(r => (r.swapInfo || {}).label), steps: 2, ms: Date.now() - t0 }, bx);
    }
    await sendFast(tx1, url, b1.tip >= 5000 ? b1.tip : 0);
    /* 3.9.9: step 2 is built now, for what step 1 is quoted to give, while step 1 lands; it goes the moment the coins arrive when they
       are that amount up to 1 % more (else it is built again for exactly what arrived). The balance is read every 150 ms. */
    const leg2 = n => side === 'buy' ? quote(qm, m, n.toString(), slipBps) : quote(qm, B, n.toString(), slipBps);
    const pre = qm === WSOL ? Promise.resolve(null) : (async () => { const amt = BigInt(q1.outAmount), q2 = await leg2(amt), b2 = await jupIx(q2, pub, o, url, false), sg = await sign(seed, b2.msg);
      return { amt, q2, msg2: b2.msg, tip2: b2.tip, tx64: b64(cat(Uint8Array.of(1), sg, b2.msg)), sig: b58e(sg) }; })().catch(() => null);
    let got = 0n;
    for (let i = 0; i < 160 && got <= 0n; i++) {   /* up to ~24 s */
      await sleep(150);
      got = (await held().catch(() => before)) - before;
      if (got <= 0n && i % 6 === 5) { const s = await txStatus(sig1, url).catch(() => ({ st: 'pending' })); if (s.st === 'failed') throw new Error('step 1 of 2 failed (' + JSON.stringify(s.err).slice(0, 60) + '): nothing was swapped');
        if (qm === WSOL && (s.st === 'confirmed' || s.st === 'finalized') && got <= 0n) got = BigInt(q1.otherAmountThreshold || 0); }   /* landed, another trade hid it in the balance: its sure minimum */
    }
    if (qm === WSOL && got > BigInt(q1.outAmount)) got = BigInt(q1.outAmount);   /* never more SOL than step 1 gave */
    if (got <= 0n) throw new Error('step 1 of 2 did not land in time: check the wallet for the quote coin');
    try {
      const P2 = await pre;
      let q2, msg2, tip2, raw2, tx64, sig;
      if (P2 && got >= P2.amt && got * 100n <= P2.amt * 101n) ({ q2, msg2, tip2, tx64, sig } = P2);
      else {
        q2 = await leg2(got);
        try { const b2 = await jupIx(q2, pub, o, url, false); msg2 = b2.msg; tip2 = b2.tip; }
        catch (e) { tip2 = Math.round(Math.min(TIP_MAX, Math.max(0, +o.tip >= 0 ? +o.tip : TIP_DEF)) * 1e9); raw2 = await build(q2, pub, tip2); }
        if (msg2) { const sg = await sign(seed, msg2); tx64 = b64(cat(Uint8Array.of(1), sg, msg2)); sig = b58e(sg); }
        else { const [signed, s2] = await signTx(raw2, seed, pub); tx64 = b64(signed); sig = s2; }
      }
      { const rate = quoteRateCached(qm), exp = Number(got) * (rate || 0);   /* 3.29.8 */
        if (side === 'sell' && exp > 0 && rB > 0 && Number(q2.outAmount) * rB < exp * (1 - MAX_IMPACT / 100)) throw new Error('its route gives only ' + (Number(q2.outAmount) * rB / 1e9).toFixed(4) + ' SOL worth for ' + (exp / 1e9).toFixed(4) + ' SOL of the quote coin, not sent'); }
      const via = msg2 ? await sendFast(tx64, url, tip2 >= 5000 ? tip2 : 0) : await sendAll(tx64, url);
      return Object.assign({ ok: true, side, mint: m, sig, sig1, steps: 2, sent: true, via, tx64, impact: +(imp1 + (+q2.priceImpactPct || 0) * 100).toFixed(2), tip: tip2 / 1e9, tip1: b1.tip / 1e9, prio: o.prio,
        fast: !!msg2, route: [...(q1.routePlan || []), ...(q2.routePlan || [])].map(r => (r.swapInfo || {}).label), ms: Date.now() - t0 }, bx);
    } catch (e) { throw new Error('step 2 of 2 failed: ' + String(e.message || e).slice(0, 80) + '. The ' + (qm === WSOL ? 'SOL' : 'quote coin') + ' from step 1 is in your wallet'); }
  }
  async function txStatus(sig, url) {
    const r = await rpc('getSignatureStatuses', [[sig], { searchTransactionHistory: false }], url); const v = ((r || {}).value || [null])[0];
    if (!v) return { st: 'pending' };
    return { st: v.err ? 'failed' : (v.confirmationStatus || 'processed'), err: v.err || null };
  }
  const VC = new Map();
  async function spotValue(m, raw, dec) {   /* 3.12.26: SOL value of `raw` at the current price, no price impact */
    try {
      const j = await (await JF('/price/v3?ids=' + m + ',' + WSOL)).json(), a = j && j[m], s = j && j[WSOL];
      if (a && s && +a.usdPrice > 0 && +s.usdPrice > 0 && dec != null) return Number(raw) / 10 ** dec * (+a.usdPrice) / (+s.usdPrice);
    } catch (_) {}
    const small = raw / 50n > 0n ? raw / 50n : raw;   /* 2 % of the bag: close to the spot price */
    const out = +(await quote(m, WSOL, small.toString(), 1000)).outAmount;
    if (!(out > 0)) throw new Error('no price');
    return out / 1e9 * Number(raw) / Number(small);
  }
  /* 3.29.23 (owner 1125, Dog on letsbonk: the panel said Holding 1.730 SOL, Axiom 1.293): coins on a Raydium LaunchLab curve (letsbonk and
     the other LaunchLab launchpads; paired with SOL, USD1 or BONK) were valued at Jupiter's price, which lags on these curves by a minute or
     more. Now the curve itself: constant product price (virtual_quote + real_quote) / (virtual_base - real_base) in the quote coin, then the
     quote coin's SOL rate. Pool = PDA ["pool", mint, quote] of the LaunchLab program; a coin that is not on such a curve is remembered 10 min. */
  const LLP = 'LanMV9sAd7wArD4vJFi2qDdfnVhFxYSUg6eADduJ3uj', LLQ = [WSOL, 'USD1ttGY1N17NEEHLmELoaybftRBUSErhqYiQzvEmuB', 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263'];
  const LLC = new Map(), LLG = new Map();
  function llOf(d) {   /* PoolState: status 17, decimals 18/19, supply 21, virtual / real base and quote 37..69, global_config 141, quote_mint 237 */
    if (!d || d.length < 269) return null;
    const vb = u64(d, 37), vq = u64(d, 45), rb = u64(d, 53), rq = u64(d, 61);
    return { status: d[17], bdec: d[18], qdec: d[19], gc: keyAt(d, 141), quote: keyAt(d, 237), B: vb - rb, Q: vq + rq };
  }
  async function llState(m, url) {
    const c = LLC.get(m); if (c && c.none && Date.now() - c.t < 600000) return null;
    let pool = c && c.pool, d = null;
    if (!pool) {
      const P = await Promise.all(LLQ.map(q => pda([enc('pool'), b58d(m), b58d(q)], LLP))), A = await accs(P, url);
      const i = A.findIndex(x => x && x.owner === LLP && x.data.length >= 269);
      if (i < 0) { LLC.set(m, { none: true, t: Date.now() }); if (LLC.size > 2000) LLC.clear(); return null; }
      pool = P[i]; d = A[i].data; LLC.set(m, { pool });
    } else { const [x] = await accs([pool], url); d = x && x.data; }
    const L = llOf(d); if (!L || L.status !== 0 || !(L.B > 0n) || !(L.Q > 0n)) return null;   /* migrated (or migrating): its pool is priced elsewhere */
    let ct = LLG.get(L.gc); if (ct == null) { const [g] = await accs([L.gc], url); ct = g && g.data.length > 16 ? g.data[16] : -1; LLG.set(L.gc, ct); }
    if (ct !== 0) return null;   /* only the constant product curve (letsbonk uses it) */
    await quoteRate(L.quote); const rate = quoteRateCached(L.quote); if (!(rate > 0)) return null;
    return Object.assign(L, { pool, px: Number(L.Q) / Number(L.B) * rate });   /* px: lamports per smallest unit of the coin */
  }
  /* 3.29.24 (owner 1125, Dog after it left the LaunchLab curve for a Raydium CPMM pool with BONK: Holding 1.868 SOL here, 2.494 on Axiom):
     a coin whose market is a Raydium CPMM pool with SOL, USD1, BONK, USDC or USDT is valued from that pool's vaults (minus the protocol,
     fund and creator fees kept in them) times the quote coin's SOL rate, not at Jupiter's lagging price. The pool: its biggest such pair on
     DexScreener, looked up once per 10 min. */
  const CPMMP = 'CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C', CPQ = new Set([WSOL, 'USD1ttGY1N17NEEHLmELoaybftRBUSErhqYiQzvEmuB', 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263',
    'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB']), CPC = new Map();
  async function cpmmPool(m) {
    const c = CPC.get(m); if (c && Date.now() - c.t < 600000) return c.pool;
    const J = await (await fetch('https://api.dexscreener.com/tokens/v1/solana/' + m)).json();
    const other = x => (x.baseToken || {}).address === m ? (x.quoteToken || {}).address : (x.quoteToken || {}).address === m ? (x.baseToken || {}).address : null;
    const pr = (Array.isArray(J) ? J : []).filter(x => x.dexId === 'raydium' && (x.labels || []).includes('CPMM') && CPQ.has(other(x))).sort((x, y) => ((y.liquidity || {}).usd || 0) - ((x.liquidity || {}).usd || 0))[0];
    CPC.set(m, { pool: pr ? pr.pairAddress : null, t: Date.now() }); if (CPC.size > 2000) CPC.clear(); return pr ? pr.pairAddress : null;
  }
  function cpmmOf(d, m) {   /* pool_state: vaults 72/104, mints 168/200, fees kept in the vaults 341..373 (+ creator 397/405) */
    if (!d || d.length < 373) return null; const m0 = keyAt(d, 168), m1 = keyAt(d, 200), side = m0 === m ? 0 : m1 === m ? 1 : -1; if (side < 0) return null;
    const cf = d.length >= 413 ? [u64(d, 397), u64(d, 405)] : [0n, 0n];
    return { v0: keyAt(d, 72), v1: keyAt(d, 104), side, quote: side === 0 ? m1 : m0, kept: [u64(d, 341) + u64(d, 357) + cf[0], u64(d, 349) + u64(d, 365) + cf[1]] };
  }
  async function cpmmState(m, url) {
    const pool = await cpmmPool(m); if (!pool) return null;
    const [pa] = await accs([pool], url); if (!pa || pa.owner !== CPMMP) return null; const K = cpmmOf(pa.data, m); if (!K || !CPQ.has(K.quote)) return null;
    const [a0, a1] = await accs([K.v0, K.v1], url); if (!a0 || !a1) return null;
    const R = [u64(a0.data, 64) - K.kept[0], u64(a1.data, 64) - K.kept[1]]; if (!(R[0] > 0n && R[1] > 0n)) return null;
    await quoteRate(K.quote); const rate = quoteRateCached(K.quote); if (!(rate > 0)) return null;
    return Object.assign(K, { pool, px: Number(R[1 - K.side]) * rate / Number(R[K.side]) });   /* px: lamports per smallest unit of the coin */
  }
  async function position(a, pub, url, known) {
    const m = await mintOf(a, url, known);
    let st = null; try { st = await pumpState(m, pub, url, 0); } catch (_) {}
    if (st && st.curve) {   /* on its curve or in its PumpSwap pool: valued from the reserves, kept live by the panel's WebSocket */
      try {
        await quoteRate(st.curve.quote);
        if (!st.curve.complete) { await pumpConf(url); st.kind = 'curve'; }
        else { const [P] = await Promise.all([poolState(st, url), ammConf(url)]); if (st.live && st.pool) Object.assign(st.pool, P); else st.pool = P; st.kind = 'pool'; }   /* a live state keeps its pool object (3.8.4) */
        const rate = quoteRateCached(st.curve.quote) || 0, sup = Number(st.supply || 0n);
        const mc_sol = st.kind === 'pool' ? (st.pool.B > 0n ? Number(st.pool.Q) / Number(st.pool.B) * sup * rate / 1e9 : null) : (st.curve.vT > 0n ? Number(st.curve.vQ) / Number(st.curve.vT) * sup * rate / 1e9 : null);
        return { ok: true, mint: m, raw: st.raw.toString(), dec: st.dec, ui: Number(st.raw) / 10 ** st.dec, value_sol: valueNow(st), mc_sol, live: st.kind, bc: st.bc, ata: st.ata,
          vb: st.pool && st.pool.vb, vq: st.pool && st.pool.vq, pool: st.pool && st.pool.pool, quote: st.curve.quote };
      } catch (_) {}
    }
    const { raw, dec } = st ? { raw: st.raw, dec: st.dec } : await tokBal(pub, m, url); let val = 0;
    const L = await llState(m, url).catch(() => null);   /* 3.29.23 */
    if (L) return { ok: true, mint: m, raw: raw.toString(), dec, ui: dec != null ? Number(raw) / 10 ** dec : 0, value_sol: Number(raw) * L.px / 1e9,
      mc_sol: st && st.supply > 0n ? Number(st.supply) * L.px / 1e9 : null, kind: 'launchlab', ll: L.pool, llq: L.quote, ata: st && st.ata };
    const K = await cpmmState(m, url).catch(() => null);   /* 3.29.24 */
    if (K) return { ok: true, mint: m, raw: raw.toString(), dec, ui: dec != null ? Number(raw) / 10 ** dec : 0, value_sol: Number(raw) * K.px / 1e9,
      mc_sol: st && st.supply > 0n ? Number(st.supply) * K.px / 1e9 : null, kind: 'cpmm', cp: K.pool, ata: st && st.ata };
    if (raw > 0n) {
      const c = VC.get(m);
      /* 3.12.26 (owner 1120, float launchpad coin on Raydium CPMM: PnL slow and +11 % while Axiom showed +20 %): the value was a sell quote of
         the WHOLE bag (price impact on a $40K pool), refreshed every ~6 s. Now like the terminals: tokens x the current price, every 1.5 s. */
      if (c && c.raw === raw.toString() && Date.now() - c.t < 1500) val = c.v;
      else {
        try { val = await spotValue(m, raw, dec); VC.set(m, { raw: raw.toString(), v: val, t: Date.now() }); }
        catch (_) { try { val = +(await quote(m, WSOL, raw.toString(), 1000)).outAmount / 1e9; VC.set(m, { raw: raw.toString(), v: val, t: Date.now() }); } catch (_) { val = c ? c.v : null; } }
      }
    }
    const mc_sol = st && st.supply > 0n && raw > 0n && val > 0 ? val * Number(st.supply) / Number(raw) : null;   /* from the sell quote */
    return { ok: true, mint: m, raw: raw.toString(), dec, ui: dec != null ? Number(raw) / 10 ** dec : 0, value_sol: val, mc_sol };
  }
  /* what one confirmed trade did to the wallet, from the chain itself: SOL change of the wallet, the network fee, a new token account's
     rent (not a cost: it comes back when the account is closed), the token change. tip = the Jito tip we asked Jupiter to add. */
  async function txDeltas(sig, pub, mint, tipLamports, url) {
    const r = await rpc('getTransaction', [sig, { encoding: 'jsonParsed', commitment: 'confirmed', maxSupportedTransactionVersion: 1 }], url, tipLamports != null ? false : undefined);   /* Axiom sends v1; 3.29.26: your own trade's booking does not queue behind the sandwich checks' history reads */
    if (!r) return null;   /* not visible yet */
    const m = r.meta || {}, keys = ((r.transaction || {}).message || {}).accountKeys || [];
    const wi = keys.findIndex(k => (k.pubkey || k) === pub); if (wi < 0) throw new Error('our wallet is not in that transaction');
    if (m.err) return { failed: true, err: m.err, fee: m.fee || 0 };
    const d = (m.postBalances[wi] || 0) - (m.preBalances[wi] || 0), fee = m.fee || 0, msg = (r.transaction || {}).message || {};
    const out = i => i.program === 'system' && i.parsed && i.parsed.type === 'transfer' && i.parsed.info.source === pub;
    /* a trade made elsewhere (Axiom's buttons...): its tips are the wallet's small top-level SOL transfers */
    const tip = tipLamports != null ? +tipLamports || 0 : (msg.instructions || [])
      .filter(i => out(i) && !AXF.has(i.parsed.info.destination) && +i.parsed.info.lamports < 0.05e9).reduce((a, i) => a + +i.parsed.info.lamports, 0);
    /* Axiom's 1 % (its program sends it to one of its fee wallets): already inside the SOL in / out, shown apart for information */
    const plat = [...(msg.instructions || []), ...(m.innerInstructions || []).flatMap(g => g.instructions || [])]
      .filter(i => out(i) && AXF.has(i.parsed.info.destination)).reduce((a, i) => a + +i.parsed.info.lamports, 0);
    const base = 5000 * Math.max(1, ((r.transaction || {}).signatures || []).length);   /* the network's base fee per signature; the rest of fee = priority */
    const mine = L => (L || []).filter(b => b.owner === pub && b.mint === mint);
    const pre = mine(m.preTokenBalances), post = mine(m.postTokenBalances);
    const sum = L => L.reduce((a, b) => a + BigInt((b.uiTokenAmount || {}).amount || 0), 0n);
    /* 3.33.0: the wallet's dollar coins (USDC / USDT / USD1) in the same transaction, in $ (+ in, - out): a trade paid with them, made here
       or on the host site (owner 1205: a $50 USDC buy on Axiom showed Bought 0.0027 SOL and PnL +35620 %) */
    let usd = 0; if (!USDS[mint]) for (const um in USDS) { const f = L => (L || []).filter(b => b.owner === pub && b.mint === um), dd = sum(f(m.postTokenBalances)) - sum(f(m.preTokenBalances)); if (dd) usd += Number(dd) / 10 ** USDS[um].dec; }
    let rent = 0; for (const b of post) if (!pre.some(x => x.accountIndex === b.accountIndex)) rent += m.postBalances[b.accountIndex] || 0;   /* a token account made by this trade */
    let back = 0; for (const b of pre) if (!post.some(x => x.accountIndex === b.accountIndex)) back += Math.max(0, (m.preBalances[b.accountIndex] || 0) - (m.postBalances[b.accountIndex] || 0));   /* closed: its rent came back */
    const dec = (post[0] || pre[0] || {}).uiTokenAmount ? (post[0] || pre[0]).uiTokenAmount.decimals : null;
    return { failed: false, payer: wi === 0, d, fee, base: Math.min(base, fee), tip, plat, rent, back, tok: (sum(post) - sum(pre)).toString(), dec, usd, t: (r.blockTime || 0) * 1000 };
  }
  const PX = { v: null, t: 0 };
  async function solUsd() {   /* cached a minute: the panel must not eat the trade's share of the rate limit */
    if (Date.now() - PX.t < 60000) return PX.v;
    try { const j = await (await JF('/price/v3?ids=' + WSOL)).json(); PX.v = +((j[WSOL] || {}).usdPrice) || PX.v; PX.t = Date.now(); } catch (_) {}
    return PX.v;
  }
  /* the coin's PnL from the trades this extension made: bought / sold in SOL (what went into / came out of the pool), gas = network fees +
     Jito tips, holding = what the current balance sells for now; pnl = sold + holding - bought - gas */
  /* like the terminals: pnl leaves gas (network + priority + tips) out; net = pnl - gas. Axiom's 1 % is already inside bought / sold.
     rent = the token account's deposit still held (it comes back when the account is closed), not a cost. */
  function pnlOf(L, holdingSol, pxNow) {
    /* 3.12.25 (owner 1120, FMWY: 'I did not buy for 2.7 SOL'): re-buys paid with what an earlier sell brought back were added to Bought
       (9 buys = 2.7 SOL while at most 1.45 SOL of his was ever in the coin). Bought = the most SOL in the coin at once (your real stake),
       Sold = what came back on top of the re-buys; PnL unchanged. The plain sums stay in buyAll / sellAll. */
    /* 3.29.26 (owner 1125, Flor: HAKI +0.419 / Axiom +0.496 on the same trades; the chain: Axiom's Bought 1.308 = 1.300 + 4 x 0.002,
       Sold 1.532 = the 7 sells less 7 x 0.002): Axiom counts the network fee, the priority fee and the tip inside Bought / Sold (what left /
       reached the wallet; the token account's rent apart) and its % is PnL / all bought. HAKI does the same now, so PnL and % read as on
       Axiom; gas stays as the breakdown. fly = trades that landed and are not booked yet (bg.js pnlFly: counted at the current price). */
    /* 3.33.0 the same in dollars (owner 1205, trading in USDC / USD1 "like Axiom"): each trade at its own $ (a dollar-coin trade: what it
       paid / got; a SOL trade: its SOL x the SOL price when it was booked, e.px; older ones x today's), the holding at today's SOL price */
    const px0 = +pxNow > 0 ? +pxNow : PX.v > 0 ? PX.v : 0; let bU = 0, sU = 0, gU = 0, n0U = 0, peakU = 0;
    let bought = 0, sold = 0, gas = 0, base = 0, prio = 0, tip = 0, plat = 0, rent = 0, nb = 0, ns = 0, split = true, net0 = 0, peak = 0, fly = 0;
    for (const e of (L || []).slice().sort((x, y) => (x.t || 0) - (y.t || 0))) {
      const g = +e.gas || 0, p = +e.px > 0 ? +e.px : px0, u = e.usd != null && isFinite(+e.usd) ? +e.usd : (+e.sol || 0) * p;
      gU += g * p; if (e.side === 'buy') { const s = u + g * p; bU += s; n0U += s; if (n0U > peakU) peakU = n0U; } else { const s = u - g * p; sU += s; n0U -= s; }
      if (e.side === 'buy') { const s = e.sol + g; bought += s; nb++; net0 += s; if (net0 > peak) peak = net0; } else { const s = e.sol - g; sold += s; ns++; net0 -= s; }
      gas += g; if (e.fly) fly++; plat += e.plat || 0; rent += (e.rent || 0) - (e.back || 0);
      if (e.fee != null) { base += e.base || 0; prio += Math.max(0, e.fee - (e.base || 0)); tip += e.tip || 0; } else split = false;
    }
    const hold = +holdingSol || 0, pnl = sold + hold - bought, net = pnl, buyAll = bought, sellAll = sold, pct = buyAll > 0 ? pnl / buyAll * 100 : null;
    if (peak > 0 && peak < bought) { sold -= bought - peak; bought = peak; }
    if (sold < 1e-9) sold = 0;   /* 3.29.14 (owner 1123, "Sold -0.0000"): sells re-bought in full leave net back 0, the float rest showed as -0.0000 */
    let usd = null;
    if (px0 > 0) { const hU = hold * px0, pU = sU + hU - bU, aU = bU; if (peakU > 0 && peakU < bU) { sU -= bU - peakU; bU = peakU; } if (sU < 1e-6) sU = 0;
      usd = { bought: bU, sold: sU, buyAll: aU, hold: hU, pnl: pU, pct: aU > 0 ? pU / aU * 100 : null, gas: gU, px: px0 }; }
    return { bought, sold, buyAll, sellAll, gas, hold, pnl, pct, net, netPct: pct,
      base, prio, tip, plat, rent: Math.max(0, rent), split, nb, ns, fly, usd };
  }

  /* ---- pump.fun bonding curve built right here (no Jupiter, no rate limit): buy_exact_quote_in_v3 / sell_v3 for SOL-quoted curves,
     priority fee + a tip to Helius Sender (it forwards to Jito and the other fast lanes). Other coins (migrated, cashback, other quotes) use Jupiter. */
  const AXF = new Set(['BfFX9rUm8qTZiZjmeq9BktWVTNuG3YWMc5AvkrCKJike', 'EqGzowSp6cKAsMSRyyrFTaBxnZEVeNY81LC18YFy8Cx9', '3PvqoztjnRxaAiFmLuEfqZkU4GSbjUareks8S2xCZaTa',
    '3Tu1Y9aNveLFN4WTAwnAwXL6tbUp5MMe3RxyybG4jTAS', '2ApLdwLrGayEmxgpLX9BTR47Q2QprfMg5SpjrLeaK8s7', 'HkJYryz2BNeMQfuuSWDYktWt5fZLV26eK6nqu7EJycoG',
    '5vPNE6VFyXmCmzmWotdxmRk57LEWiXxuAfZL3hKbi2LH', 'ECDrSz47nXihe5kyK4oWEePPsPi9qz6u5d6Fa2sDj3uM']);   /* Axiom's fee wallets (seen in its FLASHX trades, 2026-11) */
  const PUMP = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P', PFEE = 'pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ', ATAP = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
  const SYS = '11111111111111111111111111111111', CBP = 'ComputeBudget111111111111111111111111111111', TOKEN = TOKEN_PROGS[0];
  /* 3.41.0 (1207, owner: "Soru is still slow, even slower than P3"): Helius closed its old keyless Sender addresses (sender.helius-rpc.com
     and the 7 regional ones): every send gets 403 "Regional Sender endpoints are closed to new users" (measured 1207 from the owner's PC,
     with his own wallet as the payer, and from the VPS). Since then every Solana trade went only through your node, the tip bought nothing,
     and Soru sent each trade to 8 closed doors. Sender is now Helius' Gatekeeper (one address, the nearest edge, no Cloudflare) with a
     Helius API key: the one in your own RPC address when it is a Helius one (...helius-rpc.com/?api-key=...), or the key in Settings.
     No key = no Sender: then no tip is paid at all (it would buy nothing). */
  const GATE = 'https://beta.helius-rpc.com/fast';
  const keyOf = url => { try { const u = new URL(url || ''); return /(^|\.)helius-rpc\.com$/.test(u.hostname) ? (u.searchParams.get('api-key') || '').trim() : ''; } catch (_) { return ''; } };
  const gateKey = url => [CONF.sndKey, keyOf(url), keyOf(CONF.rpc)].find(k => /^[A-Za-z0-9-]{8,80}$/.test(k || '')) || '';
  const gateOf = url => { const k = gateKey(url); return k ? GATE + '?api-key=' + k : ''; };
  /* Sender takes 5 sendTransaction a second per Helius project (until 3 SOL of Sender tips in 7 days, Helius docs 1207): a click always
     goes; a re-send of a landing trade only while 2 of the 5 are left for clicks */
  const GQ = [];
  const gateRoom = keep => { const n = Date.now(); while (GQ.length && n - GQ[0] > 1000) GQ.shift(); return GQ.length < 5 - keep; };
  const HTIP = ['4ACfpUFoaSD9bfPdeu6DBt89gB6ENTeHBXCAi87NhDEE', 'D2L6yPZ2FmmmTKPgzaMKdhu6EWZcTpLy1Vhx8uvZe7NZ', '9bnz4RShgq1hAnLnZbP8kbgBg1kEmcJBYQq3gQbmnSta',
    '5VY91ws6B2hMmBFRsXkoAAdsPHBJwRfBht4DXox3xkwn', '2nyhqdwKcJZR2vcqCyrYsaPVdAnFoJjiksCXJ7hfEYgD', '2q5pghRs6arqVjRvT5gfgWfWcHWmw1ZuCzphgd5KfWGJ',
    'wyvPkWjVZz1M8fHQnMMCDTQDbkManefNNhweYk5WkcF', '3KCKozbAaF75qEU33jtzozcJ29yJuaLJTy2jFdzUY8bT', '4vieeGHPYPG2MmyPRcYjdiDmmhN3ww7hsFNap8pVN3Ey',
    '4TQLFNWK8AovT1gFvda5jfw2oJeRMKEmw7aH6MGBJ3or'];   /* Helius Sender's tip accounts (helius.dev docs, 2026-11) */
  const hex = s => Uint8Array.from(s.match(/../g).map(x => parseInt(x, 16)));
  const D_BUY = hex('e1f7501ed5b38488'), D_SELL = hex('1c92de7726c469d5');
  const D_CASHBACK = Uint8Array.of(37, 58, 35, 126, 190, 53, 228, 197);   /* claim_cashback (pump and PumpSwap) */   /* buy_exact_quote_in_v3, sell_v3 (pump IDL) */
  /* compute budget: limit, price (the priority fee spread over the limit), and the loaded-accounts data limit. The leader orders by fee per
     cost unit, and an unset data limit counts as 64 MB (~16k cost units): a tight limit + tight data cap = higher priority for the same fee */
  /* measured 1116 (simulations + the owner's own trades): every pump.fun curve / PumpSwap trade loads ~11.8 MB of accounts and programs; it
     used 47k (curve sell), 71k (curve buy with a new token account), 68-71k (pool sell), 77-99k (pool buy). Tight limits ~20 % above that.
     o.safe = the old roomy limits, used by the automatic second try if a tight one ever runs out */
  const LDS_CURVE = 20 * 1024 * 1024, LDS_POOL = 20 * 1024 * 1024, CU_T = { buy: 88000, sell: 62000, abuy: 120000, asell: 88000 };
  /* 3.7.3 smart fees (owner 1117: "same speed, less gas"). The preset's priority fee and tip are the most a trade pays, not what it pays:
     - priority: 2x the 90th percentile of what landed in recent slots on this coin's curve / pool, at least 1,000,000 micro-lamports per
       compute unit (a "very high" fee on Solana); with the tight limits that is ~0.0001 SOL instead of the preset's 0.001;
     - tip (Helius Sender -> Jito): the 99th percentile of tips that landed lately ('fast', the default: as quick as before), or the 95th
       ('eco'), from Jito's tip floor every 30 s, at least the 0.0002 Sender needs. Both refreshed in the background (hover, the open coin), never at the click; without fresh numbers: the preset. */
  const FEE = { tip: 0, tip95: 0, tipAt: 0, tipT: 0, acct: new Map() }, PRIO_FLOOR = 1000000, TIP_MIN = 0.0002;
  async function feeRefresh(hot, url) {
    const now = Date.now(), jobs = [];
    if (now - FEE.tipT > 30000) { FEE.tipT = now; jobs.push(fetch('https://bundles.jito.wtf/api/v1/bundles/tip_floor').then(r => r.json()).then(j => { const x = (j && j[0]) || {}, v = +x.landed_tips_99th_percentile, w = +x.landed_tips_95th_percentile; if (v > 0 && w > 0) { FEE.tip = v; FEE.tip95 = w; FEE.tipAt = Date.now(); } }).catch(() => {})); }
    if (hot) { const a = FEE.acct.get(hot); if (!a || now - a.t > 10000) { FEE.acct.set(hot, { p: a ? a.p : 0, t: now });
      jobs.push(rpc('getRecentPrioritizationFees', [[hot]], url).then(r => { const v = (r || []).map(x => +x.prioritizationFee || 0).sort((x, y) => x - y); if (v.length) FEE.acct.set(hot, { p: v[Math.floor(v.length * 0.9)], t: Date.now() }); }).catch(() => {})); } }
    if (FEE.acct.size > 200) FEE.acct.clear();
    await Promise.all(jobs);
  }
  /* 3.29.26 (owner 1125: "a preset of 0.005 priority sells even slower"): routes through Jupiter passed no account to measure, so every such
     trade paid the floor (1,000,000 micro-lamports per unit = 0.0001-0.0004 SOL) whatever the preset said; a coin not measured yet did the
     same. Now the priority fee is eased down only on a fresh measurement of the coin's own pool (Jupiter: the route's first pool); without
     one the preset is paid, as the comment above always promised. */
  /* 3.39.0 Soru: never eased down; raised (up to these caps) when the network asks more: the tip to 2x the 99th percentile of the tips
     that landed lately, the priority fee to 2x the 90th percentile of what landed on this coin's curve / pool */
  const SORU_TIP_MAX = 0.005, SORU_PRIO_MAX = 0.005;
  function smart(o, hot, cu, tipL, prio, url) { const r = smart0(o, hot, cu, tipL, prio, url); if (!gateOf(url)) r.tip = 0; return r; }   /* 3.41.0: no Sender, no tip */
  function smart0(o, hot, cu, tipL, prio, url) {   /* tipL in lamports, prio in SOL (the preset's, already capped) -> the same units */
    if (o.soru) { const a = hot && FEE.acct.get(hot), known = !!(a && a.p > 0 && Date.now() - a.t < 60000);
      const p2 = known ? Math.max(prio, Math.min(SORU_PRIO_MAX, Math.max(PRIO_FLOOR, 2 * a.p) * cu / 1e15)) : prio;
      const t2 = FEE.tip > 0 && Date.now() - FEE.tipAt < 120000 ? Math.max(tipL, Math.min(Math.round(SORU_TIP_MAX * 1e9), Math.round(2 * FEE.tip * 1e9))) : tipL;
      feeRefresh(hot, url).catch(() => {}); return { tip: t2, prio: p2 }; }
    if (!o.auto || o.auto === 'off') return { tip: tipL, prio };
    const a = hot && FEE.acct.get(hot), known = !!(a && a.p > 0 && Date.now() - a.t < 60000), mu = known ? Math.max(PRIO_FLOOR, 2 * a.p) : 0;
    const p2 = known ? Math.min(prio, mu * cu / 1e15) : prio;
    let t2 = tipL; if (tipL >= TIP_MIN * 1e9 && FEE.tip > 0 && Date.now() - FEE.tipAt < 120000) t2 = Math.min(tipL, Math.round(Math.max(TIP_MIN, o.auto === 'eco' ? FEE.tip95 : FEE.tip) * 1e9));
    if (tipL >= 1000000) t2 = Math.max(t2, 1000000);   /* 3.20.5: from 0.001 SOL Helius Sender sends to Jito AND the SWQOS lanes at once: keep it there */
    feeRefresh(hot, url).catch(() => {});   /* for the next click */
    return { tip: t2, prio: p2 };
  }
  const cbIxs = (cu, prio, lds) => { const L = [{ prog: CBP, keys: [], data: cat(Uint8Array.of(2), le(cu, 4)) }, { prog: CBP, keys: [], data: cat(Uint8Array.of(3), le(Math.floor(prio * 1e15 / cu), 8)) }];
    if (lds > 0) L.push({ prog: CBP, keys: [], data: cat(Uint8Array.of(4), le(lds, 4)) }); return L; };
  const PRIO_DEF = 0.0001, PRIO_MAX = 0.01, CU_BUY = 110000, CU_SELL = 80000;   /* measured: buy with a new token account 69k, sell 46k */
  const enc = s => new TextEncoder().encode(s);
  const cat = (...a) => { const o = new Uint8Array(a.reduce((x, y) => x + y.length, 0)); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; };
  const le = (v, n) => { v = BigInt(v); const o = new Uint8Array(n); for (let i = 0; i < n; i++) { o[i] = Number(v & 255n); v >>= 8n; } return o; };
  const u64 = (d, o) => { let v = 0n; for (let i = 7; i >= 0; i--) v = (v << 8n) | BigInt(d[o + i]); return v; };
  const keyAt = (d, o) => b58e(d.slice(o, o + 32));
  const cu16e = n => { const o = []; for (;;) { let b = n & 0x7f; n >>= 7; if (n) { o.push(b | 0x80); } else { o.push(b); return Uint8Array.from(o); } } };

  /* program addresses: sha256(seeds, bump, program, "ProgramDerivedAddress") that is NOT a point on ed25519 */
  const FP = 2n ** 255n - 19n;
  const mpow = (b, e) => { let r = 1n; b %= FP; while (e > 0n) { if (e & 1n) r = r * b % FP; b = b * b % FP; e >>= 1n; } return r; };
  const ED_D = (FP - 121665n) * mpow(121666n, FP - 2n) % FP;
  function onCurve(b) {
    let y = 0n; for (let i = 31; i >= 0; i--) y = (y << 8n) | BigInt(i === 31 ? b[i] & 0x7f : b[i]);
    if (y >= FP) return false;
    const y2 = y * y % FP, u = (y2 + FP - 1n) % FP, v = (ED_D * y2 + 1n) % FP, x2 = u * mpow(v, FP - 2n) % FP;
    if (x2 === 0n) return !(b[31] >> 7);
    return mpow(x2, (FP - 1n) / 2n) === 1n;
  }
  const PDAC = new Map();
  async function pda(seeds, prog) {
    const k = seeds.map(s => b58e(s)).join('.') + '@' + prog; if (PDAC.has(k)) return PDAC.get(k);
    const pb = b58d(prog), tag = enc('ProgramDerivedAddress');
    for (let n = 255; n >= 0; n--) {
      const h = new Uint8Array(await subtle.digest('SHA-256', cat(...seeds, Uint8Array.of(n), pb, tag)));
      if (!onCurve(h)) { const a = b58e(h); if (PDAC.size > 4000) PDAC.clear(); PDAC.set(k, a); return a; }
    }
    throw new Error('no program address');
  }
  const ata = (owner, prog, mint) => pda([b58d(owner), b58d(prog), b58d(mint)], ATAP);

  async function accs(list, url) {
    const r = await rpc('getMultipleAccounts', [list, { encoding: 'base64', commitment: 'processed' }], url);
    return ((r || {}).value || []).map(v => v ? { owner: v.owner, lamports: v.lamports, data: unb64(v.data[0]) } : null);
  }
  function curveOf(d) {
    const q = d.length >= 115 ? keyAt(d, 83) : SYS;
    return { vT: u64(d, 8), vQ: u64(d, 16), rT: u64(d, 24), rQ: u64(d, 32), supply: u64(d, 40), complete: !!d[48], creator: keyAt(d, 49),
      mayhem: d.length > 81 && !!d[81], cashback: d.length > 82 && !!d[82], quote: q === SYS ? WSOL : q, cfbps: d.length >= 123 ? u64(d, 115) : 0n };
  }
  /* global (buyback fee recipients) + fee config (fee tiers by market cap), read once per 5 min */
  const GC = { t: 0, v: null, p: null };
  async function pumpConf(url) {
    if (GC.v && Date.now() - GC.t < 300000) return GC.v;
    if (!GC.p) GC.p = (async () => {
      const [gl, fc] = await Promise.all([pda([enc('global')], PUMP), pda([enc('fee_config'), b58d(PUMP)], PFEE)]);
      const [g, f] = await accs([gl, fc], url); if (!g) throw new Error('pump.fun global not found');
      const bb = []; for (let i = 0; i < 8; i++) { const k = keyAt(g.data, 741 + 32 * i); if (k !== SYS) bb.push(k); }
      const tiers = []; let flat = { p: 95n, c: 30n };
      try {
        const d = f.data; flat = { p: u64(d, 49), c: u64(d, 57) };
        const n = d[65] | (d[66] << 8) | (d[67] << 16) | (d[68] << 24);
        for (let i = 0, o = 69; i < n && o + 40 <= d.length; i++, o += 40) tiers.push({ th: u64(d, o) | (u64(d, o + 8) << 64n), p: u64(d, o + 24), c: u64(d, o + 32) });
      } catch (_) {}
      GC.v = { gl, fc, fr: keyAt(g.data, 41), bb: bb.length ? bb : [keyAt(g.data, 41)], tiers, flat }; GC.t = Date.now(); return GC.v;
    })().finally(() => { GC.p = null; });
    return GC.p;
  }
  function feeOf(conf, c) {   /* {p, c} in bps for this curve's market cap (the fee tier table), creator fee 0 without a creator */
    let f = conf.flat;
    if (conf.tiers.length && c.vT > 0n) { const mc = c.vQ * c.supply / c.vT; for (const t of conf.tiers) if (mc >= t.th) f = t; }
    return { p: f.p, c: c.creator === SYS ? 0n : (c.cfbps > 0n ? c.cfbps : f.c) };   /* a creator may set his own fee (seen: 1 %) */
  }
  const ceilDiv = (a, b) => (a + b - 1n) / b;
  function buyOut(c, fee, spend) {   /* the IDL's quote formula for buy_exact_*_in */
    const tot = fee.p + fee.c; let net = spend * 10000n / (10000n + tot);
    const fees = ceilDiv(net * fee.p, 10000n) + ceilDiv(net * fee.c, 10000n);
    if (net + fees > spend) net -= net + fees - spend;
    if (net <= 1n) return 0n;
    let out = (net - 1n) * c.vT / (c.vQ + net - 1n); if (out > c.rT) out = c.rT; return out;
  }
  function sellOut(c, fee, amt) {
    if (amt <= 0n || c.vT + amt === 0n) return 0n;
    const gross = amt * c.vQ / (c.vT + amt), f = ceilDiv(gross * fee.p, 10000n) + ceilDiv(gross * fee.c, 10000n);
    return gross > f ? gross - f : 0n;
  }
  /* the coin's state + your balance in one request: {curve, prog, dec, ata, raw}; cached maxAge ms */
  const ST = new Map();
  async function pumpState(mint, pub, url, maxAge) {
    const k = mint + '|' + pub, have = ST.get(k);
    if (have && (have.live || (maxAge > 0 && Date.now() - have.t < maxAge))) return have;   /* live = kept current by the panel's WebSocket */
    const bc = await pda([enc('bonding-curve'), b58d(mint)], PUMP);
    const [a0, a1] = await Promise.all([ata(pub, TOKEN, mint), ata(pub, TOKEN_PROGS[1], mint)]);
    const [cv, mi, t0, t1] = await accs([bc, mint, a0, a1], url);
    if (!mi || !TOKEN_PROGS.includes(mi.owner)) throw new Error('not a token');
    const prog = mi.owner, ua = prog === TOKEN ? a0 : a1, ta = prog === TOKEN ? t0 : t1;
    const s = { t: Date.now(), mint, bc, prog, dec: mi.data[44], supply: u64(mi.data, 36), ata: ua, raw: ta && ta.data.length >= 72 ? u64(ta.data, 64) : 0n, curve: cv && cv.owner === PUMP && cv.data.length >= 81 ? curveOf(cv.data) : null };
    s.native = !!(s.curve && !s.curve.complete && !s.curve.cashback && !s.curve.mayhem && s.curve.quote === WSOL);
    if (ST.size > 300) ST.clear(); ST.set(k, s); return s;
  }
  /* compile a legacy message: payer first, then signer-writable, readonly-signer, writable, readonly */
  function compile(payer, ixs, bh, nsig) {
    const meta = new Map(); const add = (k, s, w) => { const m = meta.get(k) || { s: false, w: false }; m.s = m.s || s; m.w = m.w || w; meta.set(k, m); };
    add(payer, true, true); for (const ix of ixs) { for (const [k, s, w] of ix.keys) add(k, s, w); add(ix.prog, false, false); }
    const all = [...meta.entries()], grp = (s, w) => all.filter(([k, m]) => k !== payer && m.s === s && m.w === w).map(x => x[0]);
    const keys = [payer, ...grp(true, true), ...grp(true, false), ...grp(false, true), ...grp(false, false)], at = new Map(keys.map((k, i) => [k, i]));
    const nSig = 1 + grp(true, true).length + grp(true, false).length;
    const parts = [Uint8Array.of(nSig, grp(true, false).length, grp(false, false).length), cu16e(keys.length), ...keys.map(k => b58d(k)), b58d(bh), cu16e(ixs.length)];
    for (const ix of ixs) parts.push(Uint8Array.of(at.get(ix.prog)), cu16e(ix.keys.length), Uint8Array.from(ix.keys.map(x => at.get(x[0]))), cu16e(ix.data.length), ix.data);
    if (nSig !== (nsig || 1)) throw new Error((nsig || 1) + ' signer(s) expected');
    return cat(...parts);
  }
  const BH = { v: null, t: 0, p: null };
  async function blockhash(url) {
    if (BH.v && Date.now() - BH.t < 25000) { if (Date.now() - BH.t > 10000 && !BH.p) blockhash.refresh(url); return BH.v; }
    return blockhash.refresh(url);
  }
  blockhash.refresh = url => BH.p || (BH.p = rpc('getLatestBlockhash', [{ commitment: 'confirmed' }], url).then(r => { BH.v = r.value.blockhash; BH.t = Date.now(); return BH.v; }).finally(() => { BH.p = null; }));
  let warmT = 0;
  function warmSender() { if (Date.now() - warmT < 20000) return; warmT = Date.now(); if (gateOf()) fetch(GATE, { method: 'GET', cache: 'no-store' }).catch(() => {}); }   /* 3.41.0: the connection to Sender kept open (a GET without the key: no credits, nothing sent) */
  /* o: {side, sol | pct, slip, tip, prio}; st = pumpState; returns {msg, out (tokens or lamports), impact} without signing */
  async function pumpBuild(o, st, pub, url) {
    const c = st.curve, conf = await pumpConf(url), fee = feeOf(conf, c), slip = BigInt(sbps(o));
    let tip = Math.round(Math.min(TIP_MAX, Math.max(0, +o.tip >= 0 ? +o.tip : TIP_DEF)) * 1e9);
    let prio = Math.min(PRIO_MAX, Math.max(0, +o.prio >= 0 ? +o.prio : PRIO_DEF));
    const [abc, qbc, qus, uva, ea, bh] = await Promise.all([ata(st.bc, st.prog, st.mint), ata(st.bc, TOKEN, WSOL), ata(pub, TOKEN, WSOL),
      pda([enc('user_volume_accumulator'), b58d(pub)], PUMP), pda([enc('__event_authority')], PUMP), blockhash(url)]);
    const keys = [[conf.gl, 0, 0], [st.mint, 0, 0], [WSOL, 0, 0], [st.prog, 0, 0], [TOKEN, 0, 0], [st.bc, 0, 1], [abc, 0, 1], [qbc, 0, 1], [pub, 1, 1], [st.ata, 0, 1],
      [qus, 0, 1], [uva, 0, 1], [conf.fc, 0, 0], [conf.bb[Math.floor(Math.random() * conf.bb.length)], 0, 1], [SYS, 0, 0], [ea, 0, 0], [PUMP, 0, 0]].map(([k, s, w]) => [k, !!s, !!w]);
    const spot = Number(c.vQ) / Number(c.vT);
    let ix, out, impact, cu, shut = false;
    if (o.side === 'buy') {
      const spend = BigInt(Math.round(+o.sol * 1e9)); out = buyOut(c, fee, spend); if (out <= 0n) throw new Error('the curve has no tokens left');
      const min = out * (10000n - slip) / 10000n;
      ix = { prog: PUMP, keys, data: cat(D_BUY, le(spend, 8), le(min, 8), Uint8Array.of(0)) };
      impact = (Number(spend) / Number(out) / spot - 1) * 100; cu = (o.safe ? CU_BUY : CU_T.buy) + uq();
    } else {
      const amt = sellAmount(st.raw, +o.pct); if (amt <= 0n) throw new Error('you hold none of this token');
      out = sellOut(c, fee, amt); const min = out * (10000n - slip) / 10000n;
      ix = { prog: PUMP, keys, data: cat(D_SELL, le(amt, 8), le(min, 8)) };
      impact = (1 - Number(out) / Number(amt) / spot) * 100; cu = (o.safe ? CU_SELL : CU_T.sell) + uq(); o.amt = amt;
      /* 3.17.0: selling everything closes the coin's token account in the same transaction: its ~0.002 SOL rent comes straight back */
      shut = +o.pct >= 100 && amt === st.raw && !st.flying; if (shut) cu += 6000;
    }
    if (o._raw) {   /* 3.26.0: only this wallet's own steps, for a transaction shared by several wallets (multiTrade) */
      const body = []; if (o.side === 'buy') body.push({ prog: ATAP, keys: [[pub, true, true], [st.ata, false, true], [pub, false, false], [st.mint, false, false], [SYS, false, false], [st.prog, false, false]], data: Uint8Array.of(1) });
      body.push(ix); if (shut) body.push({ prog: st.prog, keys: [[st.ata, false, true], [pub, false, true], [pub, true, false]], data: Uint8Array.of(9) });
      return { body, cu, out, impact, fee: Number(fee.p + fee.c), bc: st.bc };
    }
    ({ tip, prio } = smart(o, st.bc, cu, tip, prio, url));
    const ixs = cbIxs(cu, prio, o.lds != null ? o.lds : o.safe ? 0 : LDS_CURVE);
    if (o.side === 'buy') ixs.push({ prog: ATAP, keys: [[pub, true, true], [st.ata, false, true], [pub, false, false], [st.mint, false, false], [SYS, false, false], [st.prog, false, false]], data: Uint8Array.of(1) });
    ixs.push(ix);
    if (shut) ixs.push({ prog: st.prog, keys: [[st.ata, false, true], [pub, false, true], [pub, true, false]], data: Uint8Array.of(9) });
    if (tip > 0) ixs.push({ prog: SYS, keys: [[pub, true, true], [HTIP[Math.floor(Math.random() * HTIP.length)], false, true]], data: cat(le(2, 4), le(tip, 8)) });
    return { msg: compile(pub, ixs, bh), out, impact, tip, prio, fee: Number(fee.p + fee.c) };
  }
  /* 3.26.0 (owner: "all wallets in one transaction"): several wallets buy (or sell) the same pump.fun coin in ONE transaction: the same
     block, one after another with nobody in between, one network fee and one tip (paid by the first wallet) instead of one per wallet.
     As many wallets as fit Solana's 1232 bytes go in a transaction (2-3 on a curve); the rest in the next, sent at the same moment.
     list: [{seed, pub, st}] -> {groups: [{sig, tx64, pubs, payer, tip, prio, sent, sending}], errs: [{pub, err}], ms} */
  async function multiTrade(o, list, url) {
    const t0 = Date.now(), parts = [];
    for (const w of list) { try { parts.push({ w, b: await pumpBuild(Object.assign({}, o, { _raw: true }, w.sol != null ? { sol: w.sol } : {}), w.st, w.pub, url) }); }   /* 3.43.3: w.sol = this wallet's share */ catch (e) { parts.push({ w, err: String((e && e.message) || e).slice(0, 160) }); } }
    const okp = parts.filter(p => !p.err), out = [], bh = await blockhash(url);
    const tip0 = Math.round(Math.min(TIP_MAX, Math.max(0, +o.tip >= 0 ? +o.tip : TIP_DEF)) * 1e9), prio0 = Math.min(PRIO_MAX, Math.max(0, +o.prio >= 0 ? +o.prio : PRIO_DEF));
    const make = g => {
      const cu = Math.min(1400000, g.reduce((s, p) => s + p.b.cu, 0)), { tip, prio } = smart(o, g[0].b.bc, cu, tip0, prio0, url), payer = g[0].w.pub;
      const ixs = cbIxs(cu, prio, 0); for (const p of g) ixs.push(...p.b.body);
      if (tip > 0) ixs.push({ prog: SYS, keys: [[payer, true, true], [HTIP[Math.floor(Math.random() * HTIP.length)], false, true]], data: cat(le(2, 4), le(tip, 8)) });
      const msg = compile(payer, ixs, bh, g.length); return { msg, tip, prio, size: cu16e(g.length).length + 64 * g.length + msg.length };
    };
    const groups = []; let cur = [];
    for (const p of okp) { if (!cur.length) { cur = [p]; continue; } let fit = false; try { fit = make([...cur, p]).size <= 1232; } catch (_) {} if (fit) cur.push(p); else { groups.push(cur); cur = [p]; } }
    if (cur.length) groups.push(cur);
    for (const g of groups) {
      const t = make(g); if (t.size > 1232) { for (const p of g) parts.push({ w: p.w, err: 'transaction too big' }); continue; }
      const [, k0] = cu16(t.msg, 3), seedOf = new Map(g.map(p => [p.w.pub, p.w.seed])), order = [];
      for (let i = 0; i < g.length; i++) order.push(b58e(t.msg.slice(k0 + 32 * i, k0 + 32 * i + 32)));   /* signatures in the message's signer order */
      const sigs = await Promise.all(order.map(k => sign(seedOf.get(k), t.msg))), tx64 = b64(cat(cu16e(g.length), ...sigs, t.msg));
      const res = { sig: b58e(sigs[0]), tx64, pubs: g.map(p => p.w.pub), payer: order[0], tip: t.tip / 1e9, prio: t.prio, out: g.map(p => p.b.out.toString()) };
      if (o.live === false) { const v = ((await rpc('simulateTransaction', [tx64, { encoding: 'base64', sigVerify: false, replaceRecentBlockhash: true, commitment: 'processed' }], url)) || {}).value || {};
        Object.assign(res, { sent: false, sim_err: v.err || null, cu: v.unitsConsumed, logs: v.logs }); }
      else { res.sending = sendFast(tx64, url, t.tip >= 5000 ? t.tip : 0); res.sent = true; }
      out.push(res);
    }
    return { groups: out, errs: parts.filter(p => p.err).map(p => ({ pub: p.w.pub, err: p.err })), ms: Date.now() - t0 };
  }
  const LANE = new Map();   /* 3.26.0: url -> {bad, until}: 3 refusals in a row = skipped for 2 min (the node itself never is) */
  const laneOk = u => { const x = LANE.get(u); return !x || x.until < Date.now(); };
  const laneNote = (u, ok, st) => { const x = LANE.get(u) || { bad: 0, until: 0 }; if (ok) { x.bad = 0; x.until = 0; }
    else if (st === 429) x.until = Date.now() + 1500;   /* 3.41.0: Sender's 5 a second: a short pause, not a 2 min one */
    else if (st === 401 || st === 403) { x.until = Date.now() + 600000; x.bad = 0; }   /* a wrong / closed key */
    else if (++x.bad >= 3) { x.until = Date.now() + 120000; x.bad = 0; } LANE.set(u, x); };
  async function sendFast(tx64, url, sender, resend) {   /* Helius Sender (tip inside) + the node, at once; ok when either took it */
    if (resend) { if (mevBadNow()) throw new Error('held: a sandwich validator makes these slots'); } else await mevGate(tx64);   /* 3.29.18 */
    const one0 = async (u, params) => { try { const r = await fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'sendTransaction', params }) }); const j = await r.json().catch(() => ({ error: 'HTTP ' + r.status })); return ['result' in j, u, JSON.stringify(j.error || '').slice(0, 100), r.status]; } catch (e) { return [false, u, String(e).slice(0, 100), 0]; } };
    const one = (u, params) => one0(u, params).then(x => { laneNote(u.split('?')[0], x[0], x[3]); return x; });   /* the key never goes in LANE or a message */
    /* 3.17.0: sender = the tip in lamports (true = old callers). Helius Sender's default lanes take tips from 0.001 SOL; a smaller tip goes
       to its SWQOS lane (from 0.000005 SOL), so the tip you pay always buys speed */
    /* 3.41.0: Helius Sender = Gatekeeper with your Helius key (one lane; from 0.001 SOL tip every pathway, under it the SWQOS one) */
    const swq = typeof sender === 'number' && sender < 1000000, G = sender ? gateOf(url) : '', useG = !!G && laneOk(GATE) && gateRoom(resend ? 2 : 0);
    /* 3.29.16: a send to your node counts in the gate. A RE-send of a landing trade (every 0.4-1.5 s) leaves the node's lane out while the
       gate is full and Helius Sender carries it (the first send always goes to every lane) */
    const skip = resend && url && useG && rwN(Date.now()) >= rgCap(false, Date.now());
    const L = skip ? [] : [one(url || RPC, [tx64, { encoding: 'base64', skipPreflight: true, maxRetries: 5 }])];
    if (url && !skip) { RW.push(Date.now()); RM.push([Date.now(), 'sendTransaction']); }
    if (useG) { GQ.push(Date.now()); L.push(one(swq ? G + '&swqos_only=true' : G, [tx64, { encoding: 'base64', skipPreflight: true, maxRetries: 0 }])); }
    if (url) L.push(one(RPC, [tx64, { encoding: 'base64', skipPreflight: true, maxRetries: 5 }]));
    /* 3.11.4 (owner: "0.3-0.5 s"): done the moment the first lane took it; the others finish on their own (was: wait for the slowest) */
    return new Promise((res, rej) => {
      let left = L.length; const errs = [];
      for (const p of L) p.then(x => { if (x[0]) res([new URL(x[1]).host]); else { errs.push(x[2]); if (!--left) rej(new Error('no node took it: ' + errs.join('; '))); } });
    });
  }
  /* why a pump trade failed, from its logs: the program's error code -> plain words */
  const PERR = { 6002: 'price moved past your slippage', 6003: 'price moved past your slippage', 6042: 'price moved past your slippage', 6005: 'the coin just migrated: try again (it trades on the pool now)',
    6040: 'not enough SOL for the rent', 6041: 'not enough SOL for the fees', 6094: 'cashback coin: try again' };
  function whyFailed(err) {
    const t = JSON.stringify(err || ''); const m = t.match(/"Custom":(\d+)/); if (m && PERR[m[1]]) return PERR[m[1]];
    if (/InsufficientFunds|insufficient/i.test(t)) return 'not enough SOL';
    if (/BlockhashNotFound/.test(t)) return 'expired before it landed';
    return 'failed on chain (' + t.slice(0, 60) + ')';
  }
  /* why a trade failed, from its logs (the chain shows them ~1 s after the status): 'slip' = the price moved past the slippage (pump.fun
     curve, PumpSwap pool, or any DEX of a Jupiter route), 'moved' = the curve completed / migrated while the trade was on its way */
  async function failKind(sig, url) {
    for (let i = 0; i < 6; i++) {
      const t = await rpc('getTransaction', [sig, { encoding: 'json', commitment: 'confirmed', maxSupportedTransactionVersion: 1 }], url).catch(() => null);
      if (t && t.meta) {
        const L = (t.meta.logMessages || []).join('\n'), E = JSON.stringify(t.meta.err || '');
        if (/MaxLoadedAccountsDataSizeExceeded|ComputationalBudgetExceeded/.test(E) || /exceeded CUs meter|Computational budget exceeded/.test(L)) return 'budget';
        if (/Transfer: insufficient lamports/.test(L)) return 'nosol';   /* 3.42.2: a wallet short of SOL (rent, fees, the buy): no retry */
        const P = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P failed: custom program error: 0x', M = 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA failed: custom program error: 0x';   /* by code when the log is cut */
        if (/BondingCurveComplete|QuoteCurveAwaitingMigration|BondingCurveNotComplete/.test(L) || L.includes(P + '1775') || L.includes(P + '17bb')) return 'moved';
        if (['1772', '1773', '179a'].some(h => L.includes(P + h)) || ['1774', '1798'].some(h => L.includes(M + h))) return 'slip';
        if (/Error: insufficient funds/.test(L)) return 'slip';   /* 3.8.0: a two-leg trade whose first leg gave less than the second spends */
        if (/TooMuchSolRequired|TooLittleSolReceived|BuySlippageBelowMin|ExceededSlippage|SlippageToleranceExceeded|[Ss]lippage|JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4 failed: custom program error: 0x1771/.test(L)) return 'slip';   /* Jupiter's 0x1771 = SlippageToleranceExceeded */
        return null;
      }
      await sleep(400);
    }
    return null;
  }
  /* the value of what you hold, straight from the curve: no quote request */
  function holdValue(st, conf) { if (!st.curve || st.raw <= 0n) return 0; return Number(sellOut(st.curve, feeOf(conf, st.curve), st.raw)) / 1e9; }


  /* ---- 3.3: Jupiter routes built our way. /swap-instructions has its own (100) limit, unlike /swap (5 per 10 s); we compile the v0 message
     ourselves (its address tables come with the answer), set our priority fee and tip Helius Sender, so these trades take the fast lanes too ---- */
  function compileV0(payer, ixs, bh, tables) {
    const meta = new Map(), progs = new Set(); const add = (k, s, w) => { const m = meta.get(k) || { s: false, w: false }; m.s = m.s || s; m.w = m.w || w; meta.set(k, m); };
    add(payer, true, true); for (const ix of ixs) { for (const [k, s, w] of ix.keys) add(k, s, w); add(ix.prog, false, false); progs.add(ix.prog); }
    const loaded = new Map();
    for (const [k, m] of meta) { if (k === payer || m.s || progs.has(k)) continue; for (let ti = 0; ti < tables.length; ti++) { const i = tables[ti][1].indexOf(k); if (i >= 0 && i < 256) { loaded.set(k, [ti, i]); break; } } }
    const stat = [...meta.entries()].filter(([k]) => !loaded.has(k)), grp = (s, w) => stat.filter(([k, m]) => k !== payer && m.s === s && m.w === w).map(x => x[0]);
    const keys = [payer, ...grp(true, true), ...grp(true, false), ...grp(false, true), ...grp(false, false)];
    const nSig = 1 + grp(true, true).length + grp(true, false).length; if (nSig !== 1) throw new Error('one signer expected');
    const used = tables.map((t, ti) => ({ key: t[0], w: [], r: [], wk: [], rk: [] }));
    for (const [k, [ti, i]] of loaded) { const u = used[ti]; if (meta.get(k).w) { u.w.push(i); u.wk.push(k); } else { u.r.push(i); u.rk.push(k); } }
    const U = used.filter(u => u.w.length || u.r.length), order = [...keys, ...U.flatMap(u => u.wk), ...U.flatMap(u => u.rk)], at = new Map(order.map((k, i) => [k, i]));
    if (order.length > 256) throw new Error('too many accounts');
    const parts = [Uint8Array.of(0x80, nSig, grp(true, false).length, grp(false, false).length), cu16e(keys.length), ...keys.map(k => b58d(k)), b58d(bh), cu16e(ixs.length)];
    for (const ix of ixs) parts.push(Uint8Array.of(at.get(ix.prog)), cu16e(ix.keys.length), Uint8Array.from(ix.keys.map(x => at.get(x[0]))), cu16e(ix.data.length), ix.data);
    parts.push(cu16e(U.length)); for (const u of U) parts.push(b58d(u.key), cu16e(u.w.length), Uint8Array.from(u.w), cu16e(u.r.length), Uint8Array.from(u.r));
    return cat(...parts);
  }
  const ALT = new Map();
  async function jupLeg(q, pub, soft, dyn, led, nw) {   /* led: the second leg of a two-leg transaction, spends what the first one gave (3.29.14) */
    /* nw (3.39.3): SOL is the step between the two legs of a dollar trade: it stays wrapped in your wSOL account so the second leg can spend it */
    const body = { quoteResponse: q, userPublicKey: pub, wrapAndUnwrapSol: !nw, dynamicComputeUnitLimit: dyn !== false, dynamicSlippage: false };
    if (led) body.useTokenLedger = true;
    const r = await JF('/swap/v1/swap-instructions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, soft);
    const j = await r.json().catch(() => null);
    if (!r.ok || !j || !j.swapInstruction) throw new Error('could not build the swap: ' + String((j && (j.error || j.message)) || r.status).slice(0, 120));
    if (led && !(j.tokenLedgerInstruction && j.tokenLedgerInstruction.programId === JUP6)) throw new Error('could not build the swap: no token ledger');
    return j;
  }
  /* 3.21.5 security (audit 1122): a Jupiter answer is not trusted blindly. Before signing, every instruction it gave must be one of:
     compute budget, create-account (ATA), the Jupiter v6 swap, a SOL transfer into your own wSOL account or to a known tip account,
     sync / close of your own wSOL (paid back to you). Anything else (a transfer to a stranger, an Approve, a new owner) = not signed. */
  const JUP6 = 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4';
  const JITO_TIPS = new Set(['96gYZGLnJYVFmbjzopPSU6QiEV5fGqZNyN9nmNhvrZU5', 'HFqU5x63VTqvQss8hp11i4wVV8bD44PvwucfZ2bU7gRe', 'Cw8CFyM9FkoMi7K7Crf6HNQqf4uEMzpKw6QNghXLvLkY',
    'ADaUMid9yfUytqMBgopwjb2DTLSokTSzL1zt6iGPaS49', 'DfXygSm4jCyNCybVYYK6DwvWqjKee8pbDmJGcLWNDXjh', 'ADuUkR4vqLUMWXxW9gh6D6L8pMSawimctcNZ5pGwDcEt',
    'DttWaMuVvTiduZRnguLF7jNxTgiMBZ1hyAumKUiL2KRL', '3AVi9Tg9Uo68tJfuvoKvqKNWKkC5wPdSSdeBnizKZ6jT']);
  async function vetRoute(ixs, pub) {   /* ixs: [{prog, keys: [pubkey | null], data}] */
    const own = new Set(await Promise.all(TOKEN_PROGS.map(tp => ata(pub, tp, WSOL))));
    for (const ix of ixs) {
      const d = ix.data || new Uint8Array(0), k = ix.keys || [];
      if (ix.prog === CBP || ix.prog === JUP6) continue;
      if (ix.prog === ATAP && (d.length === 0 || (d.length === 1 && d[0] <= 1))) continue;
      if (ix.prog === SYS && d.length === 12 && d[0] === 2 && !d[1] && !d[2] && !d[3] && k[0] === pub && k[1] && (own.has(k[1]) || HTIP.includes(k[1]) || JITO_TIPS.has(k[1]))) continue;
      if (TOKEN_PROGS.includes(ix.prog) && d.length === 1 && (d[0] === 17 || (d[0] === 9 && k[1] === pub && own.has(k[0])))) continue;
      throw Object.assign(new Error('the route has a step HAKI does not allow (' + String(ix.prog).slice(0, 6) + '…): not signed'), { vet: true });
    }
  }
  function txIxs(raw) {   /* a serialized transaction -> its instructions (accounts from lookup tables are null: never allowed as a destination) */
    const p = parseTx(raw); let j = p.msgAt; if (raw[j] & 0x80) j++;
    const [nk, k0] = cu16(raw, j + 3); let x = k0 + 32 * nk + 32; const [ni, a0] = cu16(raw, x); x = a0; const out = [];
    for (let n = 0; n < ni; n++) {
      const pi = raw[x++]; const [na, b0] = cu16(raw, x); x = b0; const idx = [...raw.slice(x, x + na)]; x += na;
      const [nd, c0] = cu16(raw, x); x = c0; const data = raw.slice(x, x + nd); x += nd;
      out.push({ prog: pi < nk ? p.keys[pi] : null, keys: idx.map(i => i < nk ? p.keys[i] : null), data });
    }
    return out;
  }
  async function jupIx(q, pub, o, url, soft, q2) {   /* -> {msg, tip} or throws (the caller falls back to /swap). q2: a second route in the same transaction */
    let tip = Math.round(Math.min(TIP_MAX, Math.max(0, +o.tip >= 0 ? +o.tip : TIP_DEF)) * 1e9), prio = Math.min(PRIO_MAX, Math.max(0, +o.prio >= 0 ? +o.prio : PRIO_DEF));
    /* the second leg spends tokens the first one makes in the same transaction: Jupiter cannot simulate it, so its limit is a fixed 300k */
    const wsx = !!q2 && q.outputMint === WSOL && q2.inputMint === WSOL;   /* 3.39.3: USDC -> SOL -> coin (or back) in one transaction */
    const [js, bh] = await Promise.all([Promise.all([jupLeg(q, pub, soft, undefined, false, wsx), ...(q2 ? [jupLeg(q2, pub, soft, false, true, wsx)] : [])]), blockhash(url)]);
    const conv = x => ({ prog: x.programId, keys: x.accounts.map(a => [a.pubkey, !!a.isSigner, !!a.isWritable]), data: unb64(x.data) });
    /* 3.43.4: Jupiter answers 1,400,000 when it could not simulate; that limit made the fee per compute unit (what the block orders by)
       14x lower for the same 0.002 SOL (seen 1207: a sell asked 1.4M, used 141k). Unknown = 400k (routes here use 70-190k) */
    const jl = +js[0].computeUnitLimit, cu = Math.min(1400000, (jl > 0 && jl < 1400000 ? jl : 400000) + (q2 ? 300000 : 0) + 2000 + uq());
    ({ tip, prio } = smart(o, (((q.routePlan || [])[0] || {}).swapInfo || {}).ammKey || null, cu, tip, prio, url));
    const ixs = [{ prog: CBP, keys: [], data: cat(Uint8Array.of(2), le(cu, 4)) }, { prog: CBP, keys: [], data: cat(Uint8Array.of(3), le(Math.floor(prio * 1e15 / cu), 8)) },
      ...js.flatMap((j, i) => [...(j.setupInstructions || []).map(conv),
        ...(i === 0 && q2 ? [conv(js[1].tokenLedgerInstruction)] : []),   /* 3.29.14: the quote coin balance noted right before the first leg (its account exists by now) */
        conv(j.swapInstruction), ...(j.cleanupInstruction ? [conv(j.cleanupInstruction)] : []), ...(j.otherInstructions || []).map(conv)])];
    if (wsx) ixs.push({ prog: TOKEN_PROGS[0], keys: [[await ata(pub, TOKEN_PROGS[0], WSOL), false, true], [pub, false, true], [pub, true, false]], data: Uint8Array.of(9) });   /* close your wSOL account: SOL back to you */
    await vetRoute(ixs.map(x => ({ prog: x.prog, keys: x.keys.map(z => z[0]), data: x.data })), pub);
    if (tip > 0) ixs.push({ prog: SYS, keys: [[pub, true, true], [HTIP[Math.floor(Math.random() * HTIP.length)], false, true]], data: cat(le(2, 4), le(tip, 8)) });
    for (const ix of ixs) for (const k of ix.keys) if (k[1] && k[0] !== pub) throw new Error('the route asks for another signer');
    const T = Object.assign({}, ...js.map(j => j.addressesByLookupTableAddress || {})), list = [...new Set(js.flatMap(j => j.addressLookupTableAddresses || []))];
    const miss = list.filter(a => !T[a] && !ALT.has(a));
    if (miss.length) { const rr = await accs(miss, url); miss.forEach((a, i) => { const d = rr[i] && rr[i].data; if (!d) return; const ks = []; for (let x = 56; x + 32 <= d.length; x += 32) ks.push(b58e(d.slice(x, x + 32))); ALT.set(a, ks); }); }
    const tables = list.map(a => [a, T[a] || ALT.get(a)]).filter(t => t[1]);
    const msg = compileV0(pub, ixs, bh, tables);
    if (65 + msg.length > 1232) throw new Error('route too big for one transaction (' + (65 + msg.length) + ' bytes)');
    return { msg, tip };
  }

  /* ---- 3.3: what a coin is worth right now, whatever its quote: its pump.fun curve, or its PumpSwap pool after migration, in the quote
     token, turned into SOL with the quote's price (Jupiter price API, refreshed every 15 s). All live-updatable from account data. ---- */
  const AMM = 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';
  const STABLE = new Set(['EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB']);
  const i128 = (d, o) => { let v = 0n; for (let i = 15; i >= 0; i--) v = (v << 8n) | BigInt(d[o + i]); if (v >> 127n) v -= 1n << 128n; return v; };
  const QR = new Map();
  async function quoteRate(q) {   /* lamports per smallest unit of the quote token */
    if (q === WSOL) return 1;
    const c = QR.get(q); if (c && Date.now() - c.t < 15000) return c.v;
    const j = await (await JF('/price/v3?ids=' + q + ',' + WSOL)).json(); const a = j && j[q], s = j && j[WSOL];
    if (!a || !s || !(a.usdPrice > 0)) { if (c) return c.v; throw new Error('no price for the quote token'); }
    /* a Token-2022 quote with a UI multiplier (scaled UI amount, e.g. the Prestocks tokens: x10 since 2026-11-05): Jupiter's usdPrice is
       per scaled UI token, the curve holds raw units -> the price per raw unit is the prescaled one (owner 1117: holding shown 10x low) */
    const sc = a.scaledUiConfig, mul = sc ? (+sc.newMultiplier > 0 && Date.now() >= Date.parse(sc.newMultiplierEffectiveAt || 0) ? +sc.newMultiplier : +sc.multiplier || 1) : 1;
    const usdRaw = +a.usdPricePrescaled > 0 ? +a.usdPricePrescaled : a.usdPrice * mul;
    const v = (usdRaw / 10 ** (a.decimals != null ? a.decimals : 6)) / (s.usdPrice / 1e9); QR.set(q, { v, t: Date.now() }); PX.v = s.usdPrice; PX.t = Date.now(); return v;
  }
  const quoteRateCached = q => q === WSOL ? 1 : (QR.get(q) || {}).v;
  const baseRate = b => b === WSOL ? 1 : PX.v > 0 && SUSD[b] ? 1e9 / (PX.v * 10 ** SUSD[b].dec) : null;   /* 3.33.0: lamports per smallest unit of USDC / USD1 ($1) */
  const AC = { t: 0, v: null, p: null };
  async function ammConf(url) {   /* PumpSwap fee table: by market cap for SOL pools, a stable table for USD quotes, a flat one for the rest */
    if (AC.v && Date.now() - AC.t < 600000) return AC.v;
    if (!AC.p) AC.p = (async () => {
      const fc = await pda([enc('fee_config'), b58d(AMM)], PFEE), [a] = await accs([fc], url), d = a.data;
      const rd = o => { const n = d[o] | (d[o + 1] << 8); const L = []; o += 4; for (let i = 0; i < n; i++, o += 40) L.push({ th: u64(d, o) | (u64(d, o + 8) << 64n), lp: u64(d, o + 16), p: u64(d, o + 24), c: u64(d, o + 32) }); return [L, o]; };
      const [tiers, o1] = rd(65), [stable, o2] = rd(o1);
      AC.v = { tiers, stable, exotic: { lp: u64(d, o2), p: u64(d, o2 + 8), c: u64(d, o2 + 16) }, flat: { lp: u64(d, 41), p: u64(d, 49), c: u64(d, 57) } }; AC.t = Date.now(); return AC.v;
    })().finally(() => { AC.p = null; });
    return AC.p;
  }
  function poolFee(conf, P, supply) {
    const mc = P.B > 0n ? P.Q * supply / P.B : 0n; let f;
    if (P.quote === WSOL) { f = conf.tiers[0] || conf.flat; for (const t of conf.tiers) if (mc >= t.th) f = t; }
    else if (STABLE.has(P.quote)) { f = conf.stable[0] || conf.flat; for (const t of conf.stable) if (mc >= t.th) f = t; }
    else f = conf.exotic;
    return f.lp + f.p + (P.cfbps > 0n ? P.cfbps : f.c);
  }
  const PL = new Map();
  async function poolState(st, url) {   /* the canonical pool of a migrated pump.fun coin: ["pool", 0, pool-authority(mint), mint, quote] */
    const quote = st.curve.quote; let x = PL.get(st.mint);
    if (!x) {
      const pa = await pda([enc('pool-authority'), b58d(st.mint)], PUMP), pool = await pda([enc('pool'), Uint8Array.of(0, 0), b58d(pa), b58d(st.mint), b58d(quote)], AMM);
      const [p] = await accs([pool], url); if (!p || p.owner !== AMM) throw new Error('pool not found');
      const d = p.data; x = { pool, vb: keyAt(d, 139), vq: keyAt(d, 171), cc: keyAt(d, 211), quote };
      PL.set(st.mint, x);
    }
    const [p, vb, vq] = await accs([x.pool, x.vb, x.vq], url); if (!p || !vb || !vq) throw new Error('pool not found');
    const f = poolFlags(p.data), Qv = u64(vq.data, 64);
    return Object.assign({}, x, f, { B: u64(vb.data, 64), Qv, Q: Qv + f.virt });   /* effective quote reserves = vault + virtual (signed) */
  }
  function poolFlags(d) { return { virt: d.length >= 261 ? i128(d, 245) : 0n, cfbps: d.length >= 269 ? u64(d, 261) : 0n, mayhem: !!d[243], cashback: !!d[244] }; }

  /* ---- 3.7: PumpSwap pools traded directly (owner 1116: "прямые сделки для монет в пуле"), like the curve: no Jupiter round trips.
     PumpSwap v2 instructions (pump-public-docs PUMP_SWAP_TRADE_V2.md): 17 accounts, fees kept in the pool; not for cashback pools. SOL pools only:
     SOL is wrapped into a temporary WSOL account inside the same transaction and unwrapped at its end. ---- */
  const AMM_GCFG = 'ADyA8hdefvWN2dbGGWFotbzWxrAvLW83WG6QCVXvJKqw';
  const BUYBACK = ['5YxQFdt3Tr9zJLvkFccqXVUwhdTWJQc1fFg2YPbxvxeD', '9M4giFFMxmFGXtc3feFzRai56WbBqehoSeRE5GK7gf7', 'GXPFM2caqTtQYC2cJ5yJRi9VDkpsYZXzYdwYpGnLmtDL', '3BpXnfJaUTiwXnJNe7Ej1rcbzqTTQUvLShZaWazebsVR',
    '5cjcW9wExnJJiqgLjq7DEG75Pm6JBgE1hNv4B2vHXUW6', 'EHAAiTxcdDwQ3U4bU6YcMsQGaekdzLS3B5SmYo46kJtL', '5eHhjP8JaYkz83CWwvGU2uMUXefd3AazWGx4gpcuEEYD', 'A7hAgCzFw14fejgCp387JUJRMNyz4j89JKnhtKU8piqW'];
  const D_ABUY = Uint8Array.of(194, 171, 28, 70, 104, 77, 91, 47), D_ASELL = Uint8Array.of(93, 246, 130, 60, 231, 233, 64, 178);   /* buy_exact_quote_in_v2, sell_v2 */
  const CU_ABUY = 130000, CU_ASELL = 100000;   /* simulated on live pools 1116: buy 88-96k (with both token accounts new), sell 64-72k */
  const poolOk = st => !!(st && st.curve && st.curve.complete && st.curve.quote === WSOL);
  function poolBuy(P, fee, spend) { const net = spend * 10000n / (10000n + fee); return P.B > 0n && P.Q > 0n ? P.B * net / (P.Q + net) : 0n; }
  const D_ABUY1 = Uint8Array.of(198, 46, 21, 82, 180, 217, 232, 112), D_ASELL1 = Uint8Array.of(51, 230, 133, 164, 1, 127, 131, 173);   /* buy_exact_quote_in, sell (v1) */
  const AG = { v: null, t: 0 };
  async function ammGlobal(url) {   /* PumpSwap protocol fee recipients (global config) */
    if (AG.v && Date.now() - AG.t < 600000) return AG.v;
    const [g] = await accs([AMM_GCFG], url); const pfr = []; for (let i = 0; i < 8; i++) { const k = keyAt(g.data, 57 + 32 * i); if (k !== SYS) pfr.push(k); }
    AG.v = { pfr }; AG.t = Date.now(); return AG.v;
  }
  async function poolBuild(o, st, P, pub, url) {
    const conf = await ammConf(url), fee = poolFee(conf, P, st.supply), slip = BigInt(sbps(o));
    let tip = Math.round(Math.min(TIP_MAX, Math.max(0, +o.tip >= 0 ? +o.tip : TIP_DEF)) * 1e9);
    let prio = Math.min(PRIO_MAX, Math.max(0, +o.prio >= 0 ? +o.prio : PRIO_DEF));
    const [wa, uva, ea, fc, bb, bh] = await Promise.all([ata(pub, TOKEN, WSOL), pda([enc('user_volume_accumulator'), b58d(pub)], AMM), pda([enc('__event_authority')], AMM),
      pda([enc('fee_config'), b58d(AMM)], PFEE), ata(BUYBACK[Math.floor(Math.random() * BUYBACK.length)], TOKEN, WSOL), blockhash(url)]);
    const keys = [[P.pool, 0, 1], [pub, 1, 1], [AMM_GCFG, 0, 0], [st.mint, 0, 0], [WSOL, 0, 0], [st.ata, 0, 1], [wa, 0, 1], [P.vb, 0, 1], [P.vq, 0, 1], [st.prog, 0, 0], [TOKEN, 0, 0],
      [SYS, 0, 0], [uva, 0, 1], [fc, 0, 0], [bb, 0, 1], [ea, 0, 0], [AMM, 0, 0]].map(([k, s, w]) => [k, !!s, !!w]);
    /* 3.17.0 cashback pools (pump.fun cashback coins, all migrated now): v2 does not take them; the v1 buy / sell with your volume
       accumulator's WSOL account appended keeps the creator fee for you as cashback (claim it in Settings -> Wallet tools) */
    let v1 = null;
    if (P.cashback) {
      if (!P.cc) throw new Error('POOLSKIP cashback');
      const g = await ammGlobal(url), pfr = g.pfr[Math.floor(Math.random() * g.pfr.length)];
      const bbk = BUYBACK[Math.floor(Math.random() * BUYBACK.length)];
      const [pfa, cva, gva, uvw, pv2, bba] = await Promise.all([ata(pfr, TOKEN, WSOL), pda([enc('creator_vault'), b58d(P.cc)], AMM), pda([enc('global_volume_accumulator')], AMM), ata(uva, TOKEN, WSOL),
        pda([enc('pool-v2'), b58d(st.mint)], AMM), ata(bbk, TOKEN, WSOL)]);
      const cvt = await ata(cva, TOKEN, WSOL), f = a => a.map(([k, s, w]) => [k, !!s, !!w]);
      /* remaining accounts, as pump.fun's SDK sends them: the cashback account(s), pool-v2 (a coin with a creator), a buyback recipient + its WSOL account */
      const tailR = (P.cc !== SYS ? [[pv2, 0, 0]] : []).concat([[bbk, 0, 0], [bba, 0, 1]]);
      const head = [[P.pool, 0, 1], [pub, 1, 1], [AMM_GCFG, 0, 0], [st.mint, 0, 0], [WSOL, 0, 0], [st.ata, 0, 1], [wa, 0, 1], [P.vb, 0, 1], [P.vq, 0, 1], [pfr, 0, 0], [pfa, 0, 1],
        [st.prog, 0, 0], [TOKEN, 0, 0], [SYS, 0, 0], [ATAP, 0, 0], [ea, 0, 0], [AMM, 0, 0], [cvt, 0, 1], [cva, 0, 0]];
      v1 = { buy: f(head.concat([[gva, 0, 0], [uva, 0, 1], [fc, 0, 0], [PFEE, 0, 0], [uvw, 0, 1]], tailR)), sell: f(head.concat([[fc, 0, 0], [PFEE, 0, 0], [uvw, 0, 1], [uva, 0, 1]], tailR)) };
    }
    const spot = Number(P.Q) / Number(P.B), mkAta = (a, m, prog) => ({ prog: ATAP, keys: [[pub, true, true], [a, false, true], [pub, false, false], [m, false, false], [SYS, false, false], [prog, false, false]], data: Uint8Array.of(1) });
    const ixs = [], close = { prog: TOKEN, keys: [[wa, false, true], [pub, false, true], [pub, true, false]], data: Uint8Array.of(9) };
    let out, impact, cu;
    if (o.side === 'buy') {
      const spend = BigInt(Math.round(+o.sol * 1e9)); out = poolBuy(P, BigInt(fee), spend); if (out <= 0n) throw new Error('the pool has no tokens');
      const min = out * (10000n - slip) / 10000n; impact = (Number(spend) / Number(out) / spot - 1) * 100; cu = (o.safe ? CU_ABUY : CU_T.abuy) + uq() + (v1 ? 30000 : 0);
      ixs.push(mkAta(wa, WSOL, TOKEN), { prog: SYS, keys: [[pub, true, true], [wa, false, true]], data: cat(le(2, 4), le(spend, 8)) }, { prog: TOKEN, keys: [[wa, false, true]], data: Uint8Array.of(17) },
        mkAta(st.ata, st.mint, st.prog), v1 ? { prog: AMM, keys: v1.buy, data: cat(D_ABUY1, le(spend, 8), le(min > 0n ? min : 1n, 8), Uint8Array.of(1)) } : { prog: AMM, keys, data: cat(D_ABUY, le(spend, 8), le(min > 0n ? min : 1n, 8)) }, close);
    } else {
      const amt = sellAmount(st.raw, +o.pct); if (amt <= 0n) throw new Error('you hold none of this token');
      out = poolSell(P, conf, st.supply, amt); const min = out * (10000n - slip) / 10000n; impact = (1 - Number(out) / Number(amt) / spot) * 100; cu = (o.safe ? CU_ASELL : CU_T.asell) + uq() + (v1 ? 30000 : 0); o.amt = amt;
      const shut = +o.pct >= 100 && amt === st.raw && !st.flying; if (shut) cu += 6000;   /* 3.17.0: all sold -> the coin's token account is closed, its rent comes back */
      ixs.push(mkAta(wa, WSOL, TOKEN), v1 ? { prog: AMM, keys: v1.sell, data: cat(D_ASELL1, le(amt, 8), le(min, 8)) } : { prog: AMM, keys, data: cat(D_ASELL, le(amt, 8), le(min, 8)) }, close);
      if (shut) ixs.push({ prog: st.prog, keys: [[st.ata, false, true], [pub, false, true], [pub, true, false]], data: Uint8Array.of(9) });
    }
    ({ tip, prio } = smart(o, P.pool, cu, tip, prio, url));
    ixs.unshift(...cbIxs(cu, prio, o.lds != null ? o.lds : o.safe ? 0 : LDS_POOL));
    if (tip > 0) ixs.push({ prog: SYS, keys: [[pub, true, true], [HTIP[Math.floor(Math.random() * HTIP.length)], false, true]], data: cat(le(2, 4), le(tip, 8)) });
    return { msg: compile(pub, ixs, bh), out, impact, tip, prio, fee: Number(fee) };
  }
  async function poolTrade(o, st, seed, pub, url, t0, tip) {
    let P = st.live && st.pool && st.pool.B > 0n ? st.pool : st.hpool && Date.now() - st.hpoolT < 2500 && st.hpool.B > 0n ? st.hpool : null;   /* kept current by the panel's WebSocket, or read during the hover */
    if (!P) { try { P = await poolState(st, url); } catch (e) { throw new Error('POOLSKIP ' + e.message); } }
    if (o.side === 'buy') {
      const sol = +o.sol; if (!(sol > 0 && sol <= (+o.maxSol || 5))) throw new Error('amount must be above 0 and at most ' + (+o.maxSol || 5) + ' SOL');
      const have = o.live === false || o.have == null ? Infinity : o.have, need = sol + tip + (+o.prio >= 0 ? +o.prio : PRIO_DEF) + FEE_RESERVE;
      if (have / 1e9 < need) throw new Error('not enough SOL: the wallet has ' + (have / 1e9).toFixed(4) + ', this needs about ' + need.toFixed(4));
    } else if (o.side === 'sell') { if (!(+o.pct > 0 && +o.pct <= 100)) throw new Error('sell percent must be 1-100'); if (st.raw <= 0n) throw new Error('you hold none of this token'); }
    else throw new Error('side must be buy or sell');
    const b = await poolBuild(Object.assign({}, o, { tip }), st, P, pub, url);
    if (b.impact > MAX_IMPACT) throw new Error('price impact ' + b.impact.toFixed(0) + ' % is too high');
    const sg = await sign(seed, b.msg), tx64 = b64(cat(Uint8Array.of(1), sg, b.msg));
    const res = { ok: true, side: o.side, mint: st.mint, sig: b58e(sg), amt: o.side === 'sell' ? String(sellAmount(st.raw, +o.pct)) : undefined, impact: +b.impact.toFixed(2), tip: b.tip / 1e9, prio: b.prio, pre: !!(st.live && st.pool), route: ['PumpSwap'], native: true, pool: true, tx64,
      mc0: Number(P.Q) * Number(st.supply) / Number(P.B) / 1e9, sup: st.supply.toString() };
    if (o.live === false) {
      const v = ((await rpc('simulateTransaction', [tx64, { encoding: 'base64', sigVerify: true, commitment: 'processed' }], url)) || {}).value || {};
      Object.assign(res, { sent: false, sim_err: v.err || null, cu: v.unitsConsumed, logs: v.logs });
    } else { res.sending = sendFast(tx64, url, b.tip >= 5000 ? b.tip : 0); res.via = []; res.sent = true; }   /* 3.11.11: not waiting for the nodes' answers */
    if (!st.live) ST.delete(st.mint + '|' + pub);
    res.ms = Date.now() - t0; return res;
  }
  function poolSell(P, conf, supply, amt) { if (amt <= 0n || P.B <= 0n) return 0n; const gross = P.Q * amt / (P.B + amt), f = ceilDiv(gross * poolFee(conf, P, supply), 10000n); return gross > f ? gross - f : 0n; }
  /* value of st.raw in SOL from what is cached: synchronous, for the live feed */
  /* 3.29.6 (owner 1123: a $70 sell of a coin quoted in another pump.fun coin refused, "price impact 93 %", the real loss 0.4 %): Jupiter's
     priceImpactPct is wrong for pump.fun curve legs (seen: "1" = 100 % on a 0.35 % route). The impact is measured from our own spot price */
  function spotSol(st, raw) {
    if (!st || !st.curve || !(raw > 0n)) return null; const rate = quoteRateCached(st.curve.quote); if (rate == null) return null; const P = st.pool || st.hpool;
    const px = st.curve.complete ? (P && P.B > 0n && P.Q > 0n ? Number(P.Q) / Number(P.B) : null) : (st.curve.vT > 0n ? Number(st.curve.vQ) / Number(st.curve.vT) : null);
    return px == null ? null : Number(raw) * px * rate / 1e9;
  }
  function valueNow(st) {   /* market value like the terminals show it: tokens x the current price (no sell fee, no price impact) */
    if (!st || st.raw <= 0n) return 0;
    const rate = st.curve ? quoteRateCached(st.curve.quote) : null; if (rate == null) return null;
    if (st.kind === 'pool' && st.pool && st.pool.B > 0n) return Number(st.raw) * (Number(st.pool.Q) / Number(st.pool.B)) * rate / 1e9;
    if (st.kind === 'curve' && st.curve.vT > 0n) return Number(st.raw) * (Number(st.curve.vQ) / Number(st.curve.vT)) * rate / 1e9;
    return null;
  }


  /* ---- 3.9.0 Multi launch (owner 1118, like HAKI's Multi deploy): new pump.fun coins (create_v2, Token-2022, SOL quote, no mayhem) with
     the name, ticker and metadata link (picture, socials) of the coin you are on, from the wallet set as the launch wallet in Settings.
     Account list and data checked against a real create_v2 of 2026-11-18 (all 16 accounts derived the same). ---- */
  const MAYP = 'MAyhSmzXzV1pTf7LsNkrNwkWKTo4ougAJ1PPg47MD4e', METAP = 'metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s';
  const D_CREATE2 = Uint8Array.of(214, 144, 76, 236, 95, 139, 49, 180), CU_CREATE = 130000, CU_CREATE_Q = 180000;   /* measured 107k; paired with a coin: more accounts to make */
  const bStr = v => { const b = enc(v); return cat(le(b.length, 4), b); };
  const rdStr = (d, o) => { const n = d[o] | d[o + 1] << 8 | d[o + 2] << 16 | d[o + 3] << 24; if (n < 0 || o + 4 + n > d.length) throw new Error('bad metadata'); return [new TextDecoder().decode(d.slice(o + 4, o + 4 + n)).replace(/\0+$/, '').trim(), o + 4 + n]; };
  async function coinMeta(mint, url) {   /* {name, symbol, uri}: Token-2022 metadata inside the mint, else the Metaplex metadata account */
    const [mi] = await accs([mint], url); if (!mi) throw new Error('coin not found');
    const d = mi.data;
    if (mi.owner === TOKEN_PROGS[1] && d.length > 170) {
      for (let o = 166; o + 4 <= d.length;) {
        const t = d[o] | d[o + 1] << 8, n = d[o + 2] | d[o + 3] << 8;
        if (t === 19) { let p = o + 4 + 64, name, symbol, uri; [name, p] = rdStr(d, p); [symbol, p] = rdStr(d, p); [uri, p] = rdStr(d, p); return { name, symbol, uri }; }
        if (!t && !n) break; o += 4 + n;
      }
    }
    const md = await pda([enc('metadata'), b58d(METAP), b58d(mint)], METAP), [m] = await accs([md], url);
    if (!m) throw new Error('this coin has no metadata to copy');
    let p = 65, name, symbol, uri; [name, p] = rdStr(m.data, p); [symbol, p] = rdStr(m.data, p); [uri, p] = rdStr(m.data, p);
    return { name, symbol, uri };
  }
  /* 3.10.2 (owner 1118: copies of Fleeca Dollar, a coin paired with TTWO, came out paired with SOL): a copy gets the same pair as the coin
     it copies. create_v2 takes 4 more accounts for that (read from the real create of H6ZY..pump, 2026-11-18): the quote mint, the curve's
     account of it, its token program, the program's "quote-control" list. q = {mint, prog} or null for SOL. */
  async function launchTx(meta, seed, pub, url, o, q) {   /* one new coin: -> {mint, sig, tx64, tip} (signed by the wallet and the new mint) */
    const ms = crypto.getRandomValues(new Uint8Array(32)), mint = await pubOf(ms), T22 = TOKEN_PROGS[1];
    const bc = await pda([enc('bonding-curve'), b58d(mint)], PUMP);
    const [ma, abc, gl, gp, sv, mst, ev, bh] = await Promise.all([pda([enc('mint-authority')], PUMP), ata(bc, T22, mint), pda([enc('global')], PUMP),
      pda([enc('global-params')], MAYP), pda([enc('sol-vault')], MAYP), pda([enc('mayhem-state'), b58d(mint)], MAYP), pda([enc('__event_authority')], PUMP), blockhash(url)]);
    const mtv = await ata(sv, T22, mint);
    const name = String(meta.name || '').slice(0, 32), symbol = String(meta.symbol || '').slice(0, 10), uri = String(meta.uri || '').slice(0, 200);
    if (!name || !symbol || !uri) throw new Error('the coin has no name, ticker or metadata link');
    const data = cat(D_CREATE2, bStr(name), bStr(symbol), bStr(uri), b58d(pub), Uint8Array.of(0, 0));   /* creator = you, not mayhem, no cashback */
    const keys = [[mint, true, true], [ma, false, false], [bc, false, true], [abc, false, true], [gl, false, false], [pub, true, true], [SYS, false, false], [T22, false, false],
      [ATAP, false, false], [MAYP, false, true], [gp, false, false], [sv, false, true], [mst, false, true], [mtv, false, true], [ev, false, false], [PUMP, false, false]];
    if (q) { const [aq, qc] = await Promise.all([ata(bc, q.prog, q.mint), pda([enc('quote-control')], PUMP)]); keys.push([q.mint, false, false], [aq, false, true], [q.prog, false, false], [qc, false, false]); }
    const tip = gateOf(url) ? Math.round(Math.min(TIP_MAX, Math.max(0, +o.tip >= 0 ? +o.tip : TIP_DEF)) * 1e9) : 0, prio = Math.min(PRIO_MAX, Math.max(0, +o.prio >= 0 ? +o.prio : PRIO_DEF));   /* 3.41.0 */
    const cu = (q ? CU_CREATE_Q : CU_CREATE) + uq();
    const ixs = [cuLimit(cu), cuPrice(Math.floor(prio * 1e15 / cu)), { prog: PUMP, keys, data }];
    if (tip > 0) ixs.push({ prog: SYS, keys: [[pub, true, true], [HTIP[Math.floor(Math.random() * HTIP.length)], false, true]], data: cat(le(2, 4), le(tip, 8)) });
    const msg = compile(pub, ixs, bh, 2), [s1, s2] = await Promise.all([sign(seed, msg), sign(ms, msg)]);
    return { mint, sig: b58e(s1), tx64: b64(cat(Uint8Array.of(2), s1, s2, msg)), tip };
  }
  async function launchMany(src, n, seed, pub, url, o) {   /* n copies of src's metadata, all sent at once */
    n = Math.max(1, Math.min(10, Math.floor(+n) || 5));
    const [meta, st] = await Promise.all([coinMeta(src, url), pumpState(src, pub, url, 0).catch(() => null)]);
    const qm = st && st.curve && st.curve.quote; let q = null;
    if (qm && qm !== WSOL && qm !== SYS) { const [mi] = await accs([qm], url); if (!mi || !TOKEN_PROGS.includes(mi.owner)) throw new Error('the pair coin of this coin was not found'); q = { mint: qm, prog: mi.owner }; }
    meta.quote = q ? q.mint : WSOL;
    const txs = await Promise.all(Array.from({ length: n }, () => launchTx(meta, seed, pub, url, o, q)));
    if (o.live === false) {
      const v = ((await rpc('simulateTransaction', [txs[0].tx64, { encoding: 'base64', sigVerify: true, commitment: 'processed' }], url)) || {}).value || {};
      return { meta, n, sent: false, sim_err: v.err || null, cu: v.unitsConsumed, logs: (v.logs || []).slice(-6), list: txs.map(t => ({ mint: t.mint, sig: t.sig })) };
    }
    const res = await Promise.all(txs.map(t => sendFast(t.tx64, url, t.tip >= 5000 ? t.tip : 0).then(via => ({ mint: t.mint, sig: t.sig, via }), e => ({ mint: t.mint, sig: t.sig, err: String(e.message || e).slice(0, 100) }))));
    return { meta, n, sent: true, list: res };
  }
  /* 3.12.3 (owner 1119): Multi with a NEW wallet for every coin, as cheap as possible. keep(F, meta) stores the keys (hidden, not in the
     wallet list: "they only highlight the main coin, don't clutter") BEFORE any SOL moves. One transaction from the launch wallet funds
     them all (each: the coin's rent + its fees + the 0.00089 SOL an account must keep), each wallet creates its own coin (no dev buy, no
     tip, minimal priority fee), and once the coins are confirmed whatever is left goes back to the launch wallet (sweepBack). The keys
     stay so the creator fees can be claimed later (claimFresh, run by the worker). */
  async function freshNeed(q) { return Math.round(((q ? 0.0076 : 0.0062) + 0.00002) * 1e9) + RENT0; }   /* lamports per new wallet (rent measured 1118: ~0.0058 / ~0.0072 SOL) */
  async function launchFresh(src, n, seed, pub, url, o, keep) {
    n = Math.max(1, Math.min(10, Math.floor(+n) || 5));
    const [meta, st] = await Promise.all([coinMeta(src, url), pumpState(src, pub, url, 0).catch(() => null)]);
    const qm = st && st.curve && st.curve.quote; let q = null;
    if (qm && qm !== WSOL && qm !== SYS) { const [mi] = await accs([qm], url); if (!mi || !TOKEN_PROGS.includes(mi.owner)) throw new Error('the pair coin of this coin was not found'); q = { mint: qm, prog: mi.owner }; }
    meta.quote = q ? q.mint : WSOL;
    const F = await Promise.all(Array.from({ length: n }, async () => { const sd = crypto.getRandomValues(new Uint8Array(32)); return { seed: sd, pub: await pubOf(sd) }; }));
    const need = await freshNeed(q), oo = { tip: 0, prio: 0.00001 };
    if (o.live === false) return { meta, n, sent: false, fresh: true, need: need / 1e9, list: F.map(f => ({ pub: f.pub })) };
    await keep(F, meta);   /* the keys are stored before any SOL is sent to them */
    const ixs = [cuLimit(1000 + 300 * n), cuPrice(20000)].concat(F.map(f => ({ prog: SYS, keys: [[pub, true, true], [f.pub, false, true]], data: cat(le(2, 4), le(need, 8)) })));
    const msg = compile(pub, ixs, await blockhash.refresh(url)), sg = await sign(seed, msg);
    const fund = await sendWait(b64(cat(Uint8Array.of(1), sg, msg)), url);
    const txs = await Promise.all(F.map(f => launchTx(meta, f.seed, f.pub, url, oo, q)));
    const res = await Promise.all(txs.map((t, i) => sendFast(t.tx64, url, false).then(via => ({ mint: t.mint, sig: t.sig, via, w: F[i].pub }), e => ({ mint: t.mint, sig: t.sig, w: F[i].pub, err: String(e.message || e).slice(0, 100) }))));
    sweepBack(F, res, pub, url).catch(() => {});   /* not on the click's path */
    return { meta, n, sent: true, fresh: true, fund, need: need / 1e9, list: res };
  }
  async function sweepBack(F, res, to, url) {   /* after the creates land (or fail): every new wallet's rest back to the launch wallet */
    const sigs = res.map(r => r.sig);
    for (let t0 = Date.now(); Date.now() - t0 < 60000;) {
      await sleep(2000);
      const st = await Promise.all(sigs.map(sg => txStatus(sg, url).catch(() => ({ st: 'pending' }))));
      if (st.every(x => x.st === 'confirmed' || x.st === 'finalized' || x.st === 'failed')) break;   /* the balance read below is 'confirmed' */
    }
    for (const f of F) { for (let i = 0; i < 3; i++) { try { await sweepTo(f.seed, f.pub, to, url); break; } catch (_) { await sleep(1500); } } }
  }
  async function claimFresh(fseed, fpub, pseed, ppub, to, url, min) {   /* -> null (under min) | {sig, lamports, sweep} */
    const f = await creatorFees(fpub, url), lam = f.curve + f.pool; if (lam < (min || 2000000)) return null;   /* under 0.002 SOL: not worth the fees (and the wallet must end with 0 or >= 0.00089) */
    const msg = compile(ppub, [cuLimit(60000 + uq()), cuPrice(20000), ...creatorIxs(f)], await blockhash.refresh(url)), sg = await sign(pseed, msg);
    const sig = await sendWait(b64(cat(Uint8Array.of(1), sg, msg)), url);
    return { sig, lamports: lam, sweep: await sweepTo(fseed, fpub, to, url) };
  }
  async function sweepTo(seed, from, to, url) {   /* everything on a launch wallet back to yours (it ends at 0, which is allowed) */
    const have = await balance(from, url), lam = have - 5000 - 20; if (lam <= 0) return null;
    return { sig: await moveSol(seed, from, to, lam, url), sol: lam / 1e9 };
  }


  /* ---- 3.9.4 OG finder (owner 1118): the first coin ever made with this coin's name. Jupiter's token search (creation time of every
     token) and DexScreener's pair search, both asked for the name and the ticker; names compare without case, spaces or punctuation. ---- */
  const ogKey = s => { const t = String(s || '').normalize('NFKC').toLowerCase(), k = t.replace(/[^\p{L}\p{N}]+/gu, ''); return k || t.replace(/\s+/g, ''); };
  const getJ = async (u, h) => { const r = await fetch(u, h ? { headers: h } : undefined); if (!r.ok) { const e = new Error('HTTP ' + r.status); e.st = r.status; throw e; } return r.json(); };
  /* 3.9.7 (owner: "the click must open it at once"): one pass, every source at the same time (~1-2 s from opening the coin, long before
     a click): Jupiter's token search, DexScreener (name, ticker, this coin), GeckoTerminal's pool search 5 pages at once (100 pools with
     their token names; 3.9.6 found 6bUP.. this way, 83 s older than the HQjX.. Jupiter alone gave for "Official Grand Theft Auto VI"),
     pump.fun's own search oldest first (when this Chrome passes its Cloudflare check; else skipped). What a name turned up is kept for
     10 min, so every copy of the same name answers at once, with no new requests. */
  const OGN = new Map();   /* ogKey(name) -> {at, all: Map(addr -> {a, name, sym, t, mc}), full} */
  async function ogFind(mint, url, quick) {   /* 3.12.11: quick = no picture downloads (an answer in ~1 s); the full one follows */
    const meta = await coinMeta(mint, url), k = ogKey(meta.name);
    let c = OGN.get(k);
    if (!c || Date.now() - c.at > 600000 || (!c.all.has(mint) && Date.now() - c.at > 60000)) {
      const DS = 'https://api.dexscreener.com/latest/dex/', jh = CONF.jupKey ? { 'x-api-key': CONF.jupKey } : null;
      const all = new Map(), put = (a, name, sym, t, mc, img) => {
        if (!a || !name || ogKey(name) !== k) return; const o = all.get(a) || { a, name, sym, t: Infinity, mc: 0 };
        if (t > 0 && t < o.t) o.t = t; if (mc > o.mc) o.mc = mc; if (img) { o.imgs = o.imgs || []; if (!o.imgs.includes(img)) o.imgs.push(img); } all.set(a, o);
      };
      const fromJ = L => { for (const x of Array.isArray(L) ? L : []) put(x.id, x.name, x.symbol, Date.parse(x.createdAt || (x.firstPool || {}).createdAt || '') || 0, +x.mcap || 0, x.icon); };
      const DQ = new Map();   /* 3.12.5: the pair (quote coin) DexScreener shows for a candidate */
      const fromD = j => { for (const p of (j && j.pairs) || (Array.isArray(j) ? j : [])) if (p.chainId === 'solana' && p.baseToken) { put(p.baseToken.address, p.baseToken.name, p.baseToken.symbol, +p.pairCreatedAt || 0, +p.marketCap || +p.fdv || 0); if (p.quoteToken && p.quoteToken.address && !DQ.has(p.baseToken.address)) DQ.set(p.baseToken.address, p.quoteToken.address); } };
      const fromG = g => { const T = new Map((g.included || []).map(t => [t.id, t.attributes || {}]));
        for (const x of g.data || []) { const t = T.get(((x.relationships || {}).base_token || { data: {} }).data.id) || {}; put(t.address, t.name, t.symbol, Date.parse((x.attributes || {}).pool_created_at || '') || 0, 0); } };
      const GT = 'https://api.geckoterminal.com/api/v2/search/pools?network=solana&include=base_token&query=' + encodeURIComponent(meta.name) + '&page=';
      const q = [meta.name, meta.symbol].filter((v, i, A) => v && A.indexOf(v) === i);
      let full = true;
      put(mint, meta.name, meta.symbol, 0, 0);
      /* 3.12.12 (owner: "still slow"): the answer waits only for the fast sources (each ~0.3-0.45 s); pump.fun's search and GeckoTerminal's
         pages 2-5 keep filling the cache for the next lookup */
      [2, 3, 4, 5].forEach(p => getJ(GT + p).then(fromG, () => { full = false; }));
      const SRC = Promise.all([
        getJ(jbase() + '/tokens/v2/search?query=' + encodeURIComponent(meta.name), jh).then(fromJ, () => {}),
        getJ(DS + 'tokens/' + mint).then(fromD, () => {}),
        ...q.map(v => getJ(DS + 'search?q=' + encodeURIComponent(v)).then(fromD, () => {})),
        getJ(GT + 1).then(fromG, () => { full = false; }),
      ]);
      fetch('https://frontend-api-v3.pump.fun/coins/search?offset=0&limit=50&sort=created_timestamp&order=ASC&includeNsfw=true&type=exact&searchTerm=' + encodeURIComponent(meta.name), { credentials: 'include' })
          .then(r => r.ok ? r.json() : null).then(j => { for (const x of Array.isArray(j) ? j : (j && j.coins) || []) put(x.mint, x.name, x.symbol, +x.created_timestamp || 0, +x.usd_market_cap || 0, x.image_uri); }, () => {});
      await Promise.race([SRC, sleep(OGWAIT)]);   /* 3.12.9 (owner: 'OG must load faster'): what is in after 1.5 s decides; the rest still fills the cache */
      if (c) for (const o of c.all.values()) { put(o.a, o.name, o.sym, o.t, o.mc); for (const im of o.imgs || []) put(o.a, o.name, o.sym, o.t, o.mc, im); }   /* keep what earlier lookups of this name found */
      /* 3.12.5 (owner 1119: "OG must be of the same pair"): each candidate's pair from its pump.fun curve (quote_mint at byte 83; SOL = all
         zeros or WSOL), else what DexScreener shows; earlier lookups' answers are kept */
      const A = [...all.keys()], Q = new Map(c && c.q ? c.q : []);
      const need = A.filter(a => !Q.has(a)), bcs = await Promise.all(need.map(a => pda([enc('bonding-curve'), b58d(a)], PUMP)));
      await Promise.all(Array.from({ length: Math.ceil(need.length / 100) }, (_, n) => n * 100).map(i => accs(bcs.slice(i, i + 100), url).catch(() => []).then(r =>
        r.forEach((v, j) => { const a = need[i + j]; if (v && v.owner === PUMP && v.data.length >= 115) { const qm = b58e(v.data.slice(83, 115)); Q.set(a, qm === SYS ? WSOL : qm); } else if (v && v.owner === PUMP) Q.set(a, WSOL); else if (DQ.has(a)) Q.set(a, DQ.get(a)); }))));   /* a curve from before paired coins existed is a SOL one */   /* 3.12.11: all pages at once */
      c = { at: Date.now(), all, full, q: Q }; OGN.set(k, c); if (OGN.size > 100) OGN.delete(OGN.keys().next().value);
    }
    if (c.q && !c.q.has(mint)) { try { const [v] = await accs([await pda([enc('bonding-curve'), b58d(mint)], PUMP)], url); if (v && v.owner === PUMP && v.data.length >= 115) { const qm = b58e(v.data.slice(83, 115)); c.q.set(mint, qm === SYS ? WSOL : qm); } else if (v && v.owner === PUMP) c.q.set(mint, WSOL); } catch (_) {} }
    const named = [...c.all.values()].filter(o => o.t < Infinity).sort((x, y) => x.t - y.t), me = c.all.get(mint) || { t: Infinity };
    if (!named.length) throw new Error('no creation time found for this coin');
    const myQ = c.q && c.q.get(mint), same = myQ ? named.filter(o => c.q.get(o.a) === myQ) : named;   /* the same pair only (unknown pair: all names) */
    let og = same.length ? same[0] : named[0], pic = null; const any = named[0];
    /* 3.12.14 (owner: "both matter, balance them"): 1) the oldest same-pair coin with this picture, 2) else the oldest coin with this
       picture in another pair, 3) else the oldest same-name coin of this pair (another picture), 4) else this coin */
    let dbg = null, M = { match: new Set(), how: new Map() };
    try { M = await ogByPic(meta, mint, named, url, c.all.get(mint), quick); dbg = M.dbg; } catch (_) {}
    const myT = me.t < Infinity ? me.t : Infinity, older = named.filter(o => o.a !== mint && o.t < myT), inPair = o => !myQ || (c.q && c.q.get(o.a) === myQ);
    let pick = older.find(o => M.match.has(o.a) && inPair(o));
    if (pick) pic = (M.how.get(pick.a) === 'same' ? 'same' : 'similar') + ' picture, same pair';
    else if ((pick = older.find(o => M.match.has(o.a)))) pic = (M.how.get(pick.a) === 'same' ? 'same' : 'similar') + ' picture, other pair';
    else if ((pick = older.find(inPair))) pic = 'first in this pair (a different picture)';
    else pic = quick ? 'checking pictures' : 'no older coin with this name in this pair';
    og = pick || me;
    if (!og.a) og = Object.assign({ a: mint, name: meta.name, sym: meta.symbol }, og);
    return { mint, name: meta.name, sym: meta.symbol, self: og.a === mint, og, any: any.a !== og.a ? any : null, pair: myQ || null, pic, dbg, quick: !!quick, me: { t: me.t < Infinity ? me.t : 0 }, n: same.length, nAll: named.length, deep: true, full: c.full };
  }
  /* 3.12.6 (owner 1119: "same pair + the same or a similar picture"): among the same-name same-pair coins, oldest first, the first whose
     picture is this coin's: the same IPFS file at once, else a similar picture by a 64-bit difference hash (9x8 grey, neighbours compared;
     <= 10 bits apart = the same picture re-uploaded or re-compressed). This coin is in the list, so with no earlier match it is the OG. */
  const PICH = new Map(), GW = ['https://ipfs.io/ipfs/', 'https://gateway.pinata.cloud/ipfs/', 'https://dweb.link/ipfs/', 'https://w3s.link/ipfs/'];
  const cidOf = u => { const t = String(u || ''); return (t.match(/\/ipfs\/([A-Za-z0-9]{40,})/) || t.match(/^ipfs:\/\/([A-Za-z0-9]{40,})/) || [])[1] || null; };
  async function getAny(u, kind, ms) {
    const cid = cidOf(u), urls = cid ? GW.map(g => g + cid) : [u], ac = new AbortController(), tm = setTimeout(() => ac.abort(), ms || 5000);
    try { return await Promise.any(urls.map(x => fetch(x, { signal: ac.signal }).then(r => r.ok ? (kind === 'json' ? r.json() : r.blob()) : Promise.reject(new Error('HTTP ' + r.status))))); }
    finally { clearTimeout(tm); ac.abort(); }
  }
  async function dhash(blob) {
    const bm = await createImageBitmap(blob), cv = new OffscreenCanvas(9, 8), x = cv.getContext('2d'); x.drawImage(bm, 0, 0, 9, 8);
    const d = x.getImageData(0, 0, 9, 8).data, g = i => d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114; let h = 0n;
    for (let y = 0; y < 8; y++) for (let i = 0; i < 8; i++) { const p = (y * 9 + i) * 4; h = (h << 1n) | (g(p) > g(p + 4) ? 1n : 0n); }
    return h;
  }
  const ham = (a, b) => { let x = a ^ b, n = 0; while (x) { n += Number(x & 1n); x >>= 1n; } return n; };
  function picOf(uri) {   /* metadata link -> {img, cid, h} (cached per link) */
    if (PICH.has(uri)) return PICH.get(uri);
    const p = (async () => { const j = await getAny(uri, 'json', 5000), img = j && typeof j.image === 'string' ? j.image : null; if (!img) return null;
      const o = { img, cid: cidOf(img), h: null }; try { o.h = await dhash(await getAny(img, 'blob', 6000)); } catch (_) {} return o; })().catch(() => null);
    PICH.set(uri, p); if (PICH.size > 400) PICH.delete(PICH.keys().next().value); return p;
  }
  /* 3.12.7 (owner: "it must be practically instant"): the pictures come with the search answers (Jupiter icon, pump.fun image), so the same
     file is matched at once with no download; similar pictures are hashed all in parallel within 2.5 s (what is not in by then is skipped).
     The lookup runs as the coin opens, so the click itself only follows the answer. */
  const HH = new Map(), PICMS = 1300, OGWAIT = 1000;
  const hashOf = im => { if (!HH.has(im)) { HH.set(im, getAny(im, 'blob', 4000).then(dhash).catch(() => null)); if (HH.size > 600) HH.delete(HH.keys().next().value); } return HH.get(im); };
  /* 3.12.10 (owner: "WokeStar is not the OG, why does it say OG"): 8 of its 14 older namesakes had no picture in the search answers, so
     nothing was compared and the coin called itself the OG. Now every older namesake's own metadata picture is read (Token-2022 metadata
     in the mint, else Metaplex: Meteora / Raydium coins too), this coin's as well, all in parallel; the same IPFS file matches at once,
     a similar picture by the hash. A coin is called the OG only when every older namesake's picture was actually compared; otherwise
     the oldest namesake whose picture could not be read is offered (the cautious answer). */
  const META_URI = new Map();   /* mint -> metadata link */
  async function uriOf(list, url) {
    const need = list.filter(o => !META_URI.has(o.a)); if (!need.length) return;
    const r = await accs(need.map(o => o.a), url).catch(() => []);
    await Promise.all(need.map(async (o, i) => {
      const mi = r[i]; let uri = null;
      try { if (mi && mi.owner === TOKEN_PROGS[1] && mi.data.length > 170) { const d = mi.data; for (let q = 166; q + 4 <= d.length;) { const t = d[q] | d[q + 1] << 8, n = d[q + 2] | d[q + 3] << 8; if (t === 19) { let p = q + 4 + 64, v; [v, p] = rdStr(d, p); [v, p] = rdStr(d, p); [uri] = rdStr(d, p); break; } if (!t && !n) break; q += 4 + n; } } } catch (_) {}
      if (!uri && mi) { try { uri = (await coinMeta(o.a, url)).uri; } catch (_) {} }
      if (uri) META_URI.set(o.a, uri); if (META_URI.size > 3000) META_URI.delete(META_URI.keys().next().value);
    }));
  }
  /* 3.12.14: which older namesakes (any pair) have this coin's picture: the same file (URL / IPFS CID) or a similar one (difference hash
     <= 10 bits). Quick = only the files the search answers carried, no downloads. -> {match: Set of mints, how: Map mint -> 'same' | 'similar'} */
  async function ogByPic(meta, mint, list, url, meO, quick) {
    const me = list.find(o => o.a === mint) || meO, myT = me && me.t < Infinity ? me.t : Infinity;
    const older = list.filter(o => o.a !== mint && o.t < myT).slice(0, 40);   /* oldest first */
    const how = new Map(), out = { match: new Set(), how, dbg: { older: older.length } };
    const add = (o, im) => { if (o && im) { o.imgs = o.imgs || []; if (!o.imgs.includes(im)) o.imgs.push(im); } };
    const sameFile = (mine, myC, o) => (o.imgs || []).some(im => mine.has(im) || (cidOf(im) && myC.has(cidOf(im))));
    if (quick) {
      const mq = new Set(me && me.imgs ? me.imgs : []), mc = new Set([...mq].map(cidOf).filter(Boolean)); if (!mq.size) return out;
      for (const o of older) if (sameFile(mq, mc, o)) { out.match.add(o.a); how.set(o.a, 'same'); }
      return out;
    }
    const end = Date.now() + PICMS, left = () => Math.max(0, end - Date.now()), TO = Symbol(), cap = p => Promise.race([p, sleep(left()).then(() => TO)]);
    await cap(uriOf(older.concat(me ? [me] : []), url));
    const myP = META_URI.has(mint) ? picOf(META_URI.get(mint)) : meta.uri ? picOf(meta.uri) : Promise.resolve(null);
    const P = await Promise.all([myP, ...older.map(o => META_URI.has(o.a) ? picOf(META_URI.get(o.a)) : null)].map(p => p ? cap(p) : null));
    if (P[0] && P[0] !== TO && P[0].img) add(me, P[0].img);
    older.forEach((o, i) => { const p = P[i + 1]; if (p && p !== TO && p.img) add(o, p.img); });
    const mine = new Set(me && me.imgs ? me.imgs : []); if (!mine.size) return out;
    const myC = new Set([...mine].map(cidOf).filter(Boolean));
    for (const o of older) if (sameFile(mine, myC, o)) { out.match.add(o.a); how.set(o.a, 'same'); }
    const myH = await cap(Promise.any([...mine].map(im => hashOf(im).then(h => h == null ? Promise.reject() : h))).catch(() => null));
    if (myH && myH !== TO) {
      const pool = older.filter(o => !out.match.has(o.a) && o.imgs && o.imgs.length);
      const H = await Promise.all(pool.map(o => cap(Promise.any(o.imgs.map(im => hashOf(im).then(h => h == null ? Promise.reject() : h))).catch(() => null))));
      pool.forEach((o, i) => { const h = H[i]; if (h && h !== TO && ham(myH, h) <= 10) { out.match.add(o.a); how.set(o.a, 'similar'); } });
      out.dbg.hashed = H.filter(h => h && h !== TO).length;
    } else out.dbg.myHash = myH === TO ? 'timeout' : 'failed';
    return out;
  }
  /* ---- wallet housekeeping: empty token accounts back to SOL, SOL between your own wallets ---- */
  const cuLimit = n => ({ prog: CBP, keys: [], data: cat(Uint8Array.of(2), le(n, 4)) });
  const cuPrice = micro => ({ prog: CBP, keys: [], data: cat(Uint8Array.of(3), le(micro, 8)) });
  /* every token account of the wallet holding 0 tokens (each keeps ~0.002 SOL of rent; closing it sends that back to the wallet).
     Token-2022 accounts that still hold withheld transfer fees cannot be closed and are left out. */
  async function emptyAccounts(pub, url) {
    if (url) { try { return await emptyAccounts0(pub, url); } catch (_) { return emptyAccounts0(pub, undefined); } }   /* 3.29.12: a node that refuses the lookup (403) -> Jupiter's list */
    return emptyAccounts0(pub, url);
  }
  async function emptyAccounts0(pub, url) {
    const out = [];
    if (!url) {   /* the free nodes refuse this lookup from a browser: Jupiter's holdings list the empty accounts and which can be closed */
      const r = await JF('/ultra/v1/holdings/' + pub), j = await r.json().catch(() => null); if (!j || !j.tokens) throw new Error('holdings unavailable');
      for (const L of Object.values(j.tokens)) for (const a of L) if (String(a.amount) === '0' && a.reclaimAction === 'close' && !a.isFrozen && TOKEN_PROGS.includes(a.programId))
        out.push({ addr: a.account, prog: a.programId, lamports: +a.lamports || +a.reclaimableLamports || 0 });
      return out;
    }
    for (const prog of TOKEN_PROGS) {
      const r = await rpc('getTokenAccountsByOwner', [pub, { programId: prog }, { encoding: 'jsonParsed', commitment: 'confirmed' }], url);
      for (const a of (r && r.value) || []) {
        const i = ((a.account.data || {}).parsed || {}).info || {}, amt = (i.tokenAmount || {}).amount;
        const held = ((i.extensions || []).find(e => e.extension === 'transferFeeAmount') || { state: {} }).state.withheldAmount;
        if (amt === '0' && i.state !== 'frozen' && i.owner === pub && !(+held > 0) && !(i.closeAuthority && i.closeAuthority !== pub)) out.push({ addr: a.pubkey, prog, lamports: a.account.lamports, mint: i.mint });
      }
    }
    return out;
  }
  async function sendWait(tx64, url, ms = 30000) {   /* send (with the node's checks) and wait for confirmed */
    const sig = await rpc('sendTransaction', [tx64, { encoding: 'base64', skipPreflight: false, preflightCommitment: 'confirmed', maxRetries: 3 }], url);
    for (const t0 = Date.now(); Date.now() - t0 < ms;) { await sleep(800); const s = await txStatus(sig, url).catch(() => ({ st: 'pending' })); if (s.st === 'failed') throw new Error('failed on chain'); if (s.st !== 'pending') return sig; }
    throw new Error('not confirmed in ' + Math.round(ms / 1000) + ' s');
  }
  /* 3.17.0 trader cashback (pump.fun cashback coins): on the curve it waits as lamports in your volume accumulator (above its rent), on
     PumpSwap as WSOL in that accumulator's WSOL account. -> {curve, pool} lamports */
  const AMMP = 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';
  async function cashbackOf(pub, url) {
    const [u1, u2] = await Promise.all([pda([enc('user_volume_accumulator'), b58d(pub)], PUMP), pda([enc('user_volume_accumulator'), b58d(pub)], AMMP)]);
    const w2 = await ata(u2, TOKEN, WSOL), [a1, a2] = await accs([u1, w2], url);
    let curve = 0;
    if (a1) { const rent = await rpc('getMinimumBalanceForRentExemption', [a1.data.length], url); curve = Math.max(0, a1.lamports - rent); }
    const pool = a2 && a2.data.length >= 72 ? Number(u64(a2.data, 64)) : 0;
    return { curve, pool, u1, u2, w2 };
  }
  async function claimCashback(seed, pub, url) {
    const cb = await cashbackOf(pub, url); if (cb.curve + cb.pool < 10000) return { sol: 0 };
    const [e1, e2, wa] = await Promise.all([pda([enc('__event_authority')], PUMP), pda([enc('__event_authority')], AMMP), ata(pub, TOKEN, WSOL)]);
    const ixs = [cuLimit(cb.pool ? 90000 : 40000), cuPrice(20000)];
    if (cb.curve >= 5000) ixs.push({ prog: PUMP, keys: [[pub, false, true], [cb.u1, false, true], [SYS, false, false], [e1, false, false], [PUMP, false, false]], data: D_CASHBACK });
    if (cb.pool >= 5000) {
      ixs.push({ prog: ATAP, keys: [[pub, true, true], [wa, false, true], [pub, false, false], [WSOL, false, false], [SYS, false, false], [TOKEN, false, false]], data: Uint8Array.of(1) });
      ixs.push({ prog: AMMP, keys: [[pub, false, true], [cb.u2, false, true], [WSOL, false, false], [TOKEN, false, false], [cb.w2, false, true], [wa, false, true], [SYS, false, false], [e2, false, false], [AMMP, false, false]], data: D_CASHBACK });
      ixs.push({ prog: TOKEN, keys: [[wa, false, true], [pub, false, true], [pub, true, false]], data: Uint8Array.of(9) });   /* WSOL back to SOL */
    }
    const msg = compile(pub, ixs, await blockhash.refresh(url)), sg = await sign(seed, msg);
    return { sig: await sendWait(b64(cat(Uint8Array.of(1), sg, msg)), url), sol: (cb.curve + cb.pool) / 1e9 };
  }
  /* close the given empty accounts, 20 per transaction; the rent goes back to the owner */
  async function closeEmpty(list, seed, pub, url) {
    const res = { closed: 0, lamports: 0, sigs: [], errs: [] };
    for (let i = 0; i < list.length; i += 20) {
      const part = list.slice(i, i + 20);
      try {
        const ixs = [cuLimit(8000 + part.length * 4000), cuPrice(20000)].concat(part.map(x => ({ prog: x.prog, keys: [[x.addr, false, true], [pub, false, true], [pub, true, false]], data: Uint8Array.of(9) })));
        const msg = compile(pub, ixs, await blockhash.refresh(url)), sg = await sign(seed, msg);
        res.sigs.push(await sendWait(b64(cat(Uint8Array.of(1), sg, msg)), url));
        res.closed += part.length; res.lamports += part.reduce((s, x) => s + x.lamports, 0);
      } catch (e) { res.errs.push(String((e && e.message) || e).slice(0, 140)); }
    }
    return res;
  }
  /* ---- 3.10.0 creator fees (owner 1118): pump.fun pays the creator of a coin a share of every trade. On the curve it piles up as SOL in
     the creator's vault (PDA "creator-vault" + creator, pump program); after migration as WSOL in the PumpSwap creator vault. One claim:
     transfer_creator_fees_to_pump (PumpSwap WSOL -> the pump vault, only when there is some) + collect_creator_fee (vault SOL minus its
     rent -> the wallet). Accounts and discriminators from pump-fun/pump-public-docs idl/pump.json and idl/pump_amm.json. ---- */
  const D_COLLECT = Uint8Array.of(20, 22, 86, 123, 198, 28, 219, 132), D_TO_PUMP = Uint8Array.of(139, 52, 134, 85, 228, 229, 108, 241), RENT0 = 890880;
  async function creatorFees(pub, url) {   /* -> {curve, pool} lamports claimable now, + the accounts */
    const T = TOKEN_PROGS[0], [cv, av, ev, aev] = await Promise.all([pda([enc('creator-vault'), b58d(pub)], PUMP), pda([enc('creator_vault'), b58d(pub)], AMM),
      pda([enc('__event_authority')], PUMP), pda([enc('__event_authority')], AMM)]);
    const ava = await ata(av, T, WSOL), [a, b] = await accs([cv, ava], url);
    return { pub, cv, av, ava, ev, aev, curve: a ? Math.max(0, a.lamports - RENT0) : 0, pool: b && b.data.length >= 72 ? Number(u64(b.data, 64)) : 0 };
  }
  function creatorIxs(f) {
    const ixs = [];
    if (f.pool > 0) ixs.push({ prog: AMM, keys: [[WSOL, false, false], [TOKEN_PROGS[0], false, false], [SYS, false, false], [ATAP, false, false], [f.pub, false, false],
      [f.av, false, true], [f.ava, false, true], [f.cv, false, true], [f.aev, false, false], [AMM, false, false]], data: D_TO_PUMP });
    ixs.push({ prog: PUMP, keys: [[f.pub, false, true], [f.cv, false, true], [SYS, false, false], [f.ev, false, false], [PUMP, false, false]], data: D_COLLECT });
    return ixs;
  }
  async function claimCreator(seed, pub, url, sim) {   /* -> {sig, lamports} (sim: a dry run, nothing sent) */
    const f = await creatorFees(pub, url), lam = f.curve + f.pool;
    if (lam < 10000) throw new Error('nothing to claim');
    const msg = compile(pub, [cuLimit(60000 + uq()), cuPrice(20000), ...creatorIxs(f)], await blockhash.refresh(url));
    if (sim) { const v = ((await rpc('simulateTransaction', [b64(cat(Uint8Array.of(1), new Uint8Array(64), msg)), { encoding: 'base64', sigVerify: false, replaceRecentBlockhash: true, commitment: 'processed', accounts: { encoding: 'base64', addresses: [pub, f.cv] } }], url)) || {}).value || {}; return { sim: v, lamports: lam }; }
    const sg = await sign(seed, msg);
    return { sig: await sendWait(b64(cat(Uint8Array.of(1), sg, msg)), url), lamports: lam };
  }
  /* SOL from one of your wallets to another of your wallets */
  /* 3.28.0 subscription payment: SOL to the HAKI address + a memo naming the subscription (Memo v1: no accounts) */
  async function paySol(seed, from, to, lamports, memo, url) {
    const ix = { prog: SYS, keys: [[from, true, true], [to, false, true]], data: cat(le(2, 4), le(lamports, 8)) };
    const mo = { prog: 'Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo', keys: [], data: new TextEncoder().encode(memo) };
    const msg = compile(from, [cuLimit(20000), cuPrice(20000), ix, mo], await blockhash.refresh(url)), sg = await sign(seed, msg);
    return sendWait(b64(cat(Uint8Array.of(1), sg, msg)), url);
  }
  /* 3.36.0 (owner 1205, Split / Consolidate of the coin like the reference): the coin's tokens between your own wallets. The receiver's
     token account is made if it is missing (the sender pays its rent); close = the sender's emptied account is closed, its rent comes back */
  async function moveTok(seed, from, to, mint, raw, url, close) {
    const [mi] = await accs([mint], url); if (!mi || !TOKEN_PROGS.includes(mi.owner) || mi.data.length < 45) throw new Error('not a token');
    if (!(BigInt(raw) > 0n)) throw new Error('nothing to move');
    const prog = mi.owner, dec = mi.data[44], [src, dst] = await Promise.all([ata(from, prog, mint), ata(to, prog, mint)]);
    const ixs = [cuLimit(close ? 70000 : 60000), cuPrice(200000),
      { prog: ATAP, keys: [[from, true, true], [dst, false, true], [to, false, false], [mint, false, false], [SYS, false, false], [prog, false, false]], data: Uint8Array.of(1) },
      { prog, keys: [[src, false, true], [mint, false, false], [dst, false, true], [from, true, false]], data: cat(Uint8Array.of(12), le(raw, 8), Uint8Array.of(dec)) }];
    if (close) ixs.push({ prog, keys: [[src, false, true], [from, false, true], [from, true, false]], data: Uint8Array.of(9) });
    const msg = compile(from, ixs, await blockhash.refresh(url)), sg = await sign(seed, msg);
    return sendWait(b64(cat(Uint8Array.of(1), sg, msg)), url);
  }
  async function moveSol(seed, from, to, lamports, url) {
    const ix = { prog: SYS, keys: [[from, true, true], [to, false, true]], data: cat(le(2, 4), le(lamports, 8)) };
    const msg = compile(from, [cuLimit(1000), cuPrice(20000), ix], await blockhash.refresh(url)), sg = await sign(seed, msg);
    return sendWait(b64(cat(Uint8Array.of(1), sg, msg)), url);
  }

  /* ---- 3.29.30 Bridge (owner 1126: "SOL from Solana to BNB"): SOL from one of your Solana wallets -> BNB on BNB Chain through Relay
     (api.relay.link, the provider of HAKI's own Bridge; CORS open, no key, no new permission). Its quote is ONE instruction of Relay's
     depository program on Solana: your SOL goes into its vault and Relay's solver pays the BNB on BNB Chain within seconds. The recipient
     is tied to the request off-chain, so the quote must name your recipient, BNB on chain 56 and your wallet as the sender, and nothing
     is signed unless the instruction is exactly that deposit: Relay's program, config and vault, your wallet the only signer, your amount. */
  const RELAY = 'https://api.relay.link', RDEP = '99vQwtBwYtrqqD9YSXbdum3KBdxPAVxYTaQ3cfnJSrN2', RCFG = 'Dodg2HifwU8rmaVVyMyUZDGTRbqAJTyVYxXPwcbNpBKc',
    RVAULT = '7uTT8Xi5RWXzy7h9XL244GRgEycDYDhLjr3ZyNdXi8pZ', RDISC = '0d9e0ddf5fd51c06', BNB0 = '0x0000000000000000000000000000000000000000';
  const unhex = s => Uint8Array.from(String(s).match(/../g) || [], x => parseInt(x, 16)), tohex = b => [...b].map(v => v.toString(16).padStart(2, '0')).join('');
  async function bridgeQuote(pub, to, lamports) {
    to = String(to || '').trim(); if (!/^0x[0-9a-fA-F]{40}$/.test(to)) throw new Error('a BNB Chain address starts with 0x and has 40 more characters');
    if (!(lamports >= 1e6)) throw new Error('at least 0.001 SOL');
    const r = await fetch(RELAY + '/quote', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ user: pub, originChainId: 792703809,
      destinationChainId: 56, originCurrency: SYS, destinationCurrency: BNB0, recipient: to, tradeType: 'EXACT_INPUT', amount: String(lamports) }) });
    const j = await r.json().catch(() => null);
    if (!r.ok || !j || !Array.isArray(j.steps)) throw new Error('Relay: ' + String((j && (j.message || j.error)) || ('HTTP ' + r.status)).slice(0, 160));
    const d = j.details || {}, out = d.currencyOut || {}, cur = out.currency || {};
    if (String(d.recipient || '').toLowerCase() !== to.toLowerCase() || d.sender !== pub || +cur.chainId !== 56 || String(cur.address || '').toLowerCase() !== BNB0)
      throw new Error('Relay answered for another recipient or coin: not used');
    const st = j.steps.filter(s => s.kind === 'transaction');
    if (j.steps.length !== 1 || st.length !== 1 || (st[0].items || []).length !== 1) throw new Error('Relay offered a route of ' + j.steps.length + ' steps: not used');
    const L = (((st[0].items[0] || {}).data || {}).instructions || []).filter(x => x.programId !== CBP);
    if (L.length !== 1) throw new Error('the Relay route has ' + L.length + ' instructions: not signed');
    const x = L[0], k = x.keys || [], data = unhex(x.data || '');
    const ok = x.programId === RDEP && k.length === 5 && k[0].pubkey === RCFG && !k[0].isSigner && k[1].pubkey === pub && k[1].isSigner && k[2].pubkey === pub && !k[2].isSigner
      && k[3].pubkey === RVAULT && !k[3].isSigner && k[4].pubkey === SYS && !k[4].isSigner && data.length === 48 && tohex(data.slice(0, 8)) === RDISC && u64(data, 8) === BigInt(lamports);
    if (!ok) throw new Error('the Relay route is not the plain SOL deposit HAKI knows: not signed');
    const fee = (+((j.fees || {}).relayer || {}).amount || 0) / 1e9;
    return { id: st[0].requestId, ix: { prog: RDEP, keys: k.map(y => [y.pubkey, !!y.isSigner, !!y.isWritable]), data }, sol: lamports / 1e9, to,
      bnb: +out.amountFormatted || 0, usd: +out.amountUsd || 0, impact: +((d.totalImpact || {}).percent) || 0, secs: +d.timeEstimate || 0, fee };
  }
  async function bridgeMsg(pub, q, url) { return compile(pub, [cuLimit(40000), cuPrice(200000), q.ix], await blockhash.refresh(url)); }
  async function bridgeSend(seed, pub, q, url) { const msg = await bridgeMsg(pub, q, url), sg = await sign(seed, msg); return sendWait(b64(cat(Uint8Array.of(1), sg, msg)), url); }
  async function bridgeStatus(id) {
    const r = await fetch(RELAY + '/intents/status/v3?requestId=' + encodeURIComponent(id)), j = await r.json().catch(() => null);
    if (!r.ok || !j) throw new Error('Relay status: HTTP ' + r.status);
    return { st: String(j.status || 'unknown'), out: (j.txHashes || [])[0] || null };
  }

  /* Auto sell decision: A = rules, f = what already fired on this position (+ peak multiple), x = price now / average entry,
     left = SOL put in minus SOL taken out, value = what the position is worth now. -> [kind, sell %, label] | ['safe-done'] | null.
     Stop loss first, then trailing, then Safe 2x, then take profit. m = { now, entry } market cap in $ (null: unknown): a rule set by
     market cap fires when the cap gets there, and only on a position bought on the other side of it (bought at 50K: a 30K take profit
     does not sell it at once). */
  const kmc = v => v >= 1e9 ? +(v / 1e9).toFixed(2) + 'B' : v >= 1e6 ? +(v / 1e6).toFixed(2) + 'M' : v >= 1e3 ? +(v / 1e3).toFixed(1) + 'K' : String(Math.round(v));
  function autoRule(A, f, x, left, value, m) {
    const byMc = r => r.by === 'mc';
    if (A.sl.on && !f.sl && (byMc(A.sl) ? m && m.now <= A.sl.mc && m.entry > A.sl.mc : x <= 1 - A.sl.at / 100)) return ['sl', A.sl.pct, byMc(A.sl) ? 'Stop loss at MC $' + kmc(A.sl.mc) : 'Stop loss −' + A.sl.at + '%'];
    if (A.tr.on && !f.tr && (f.peak || 0) > 1 && x <= f.peak * (1 - A.tr.at / 100)) return ['tr', A.tr.pct, 'Trailing stop −' + A.tr.at + '% from the top'];
    if (A.safe && !f.safe && x >= 2) return left > 0 && value > 0 ? ['safe', Math.min(100, left / value * 100), 'Safe trade: 2x, initials back'] : ['safe-done'];
    if (A.tp.on && !f.tp && (byMc(A.tp) ? m && m.now >= A.tp.mc && m.entry < A.tp.mc : x >= 1 + A.tp.at / 100)) return ['tp', A.tp.pct, byMc(A.tp) ? 'Take profit at MC $' + kmc(A.tp.mc) : 'Take profit +' + A.tp.at + '%'];
    return null;
  }
  return { paySol, sndSrc: u => CONF.sndKey && gateKey(u) === CONF.sndKey ? 'key' : gateKey(u) ? 'rpc' : '', moveTok, bridgeQuote, bridgeMsg, bridgeSend, bridgeStatus, RG, MEV, mevSlot, mevLeaders, mevBadNow, sandwichOf, mevHeld: g => MEVH.get(g) || null, mevBad: l => { if (l) MEV.bad.add(l); }, mevSet: L => { MEV.bad = new Set([...MEV.seeds, ...(L || [])]); }, multiTrade, cashbackOf, claimCashback, creatorFees, claimCreator, ogFind, coinMeta, launchTx, launchMany, launchFresh, sweepTo, freshNeed, claimFresh, twoStep, feeRefresh, poolFlags, poolBuild, poolState, warmSender, autoRule, emptyAccounts, closeEmpty, moveSol, failKind, compileV0, jupIx, quoteRate, ammConf, poolState, poolSell, poolFee, valueNow, AMM, i128, curveOf, u64, ST, pda, ata, onCurve, accs, pumpState, pumpConf, pumpBuild, feeOf, buyOut, sellOut, holdValue, whyFailed, sendFast, blockhash, compile, PUMP, HTIP,
    CONF, prep, txDeltas, solUsd, pxNow: () => PX.v, SUSD, USDS, pnlOf, WSOL, TIP_MAX, TIP_DEF, b58e, b58d, isAddr, parseTx, pubOf, sign, signTx, readSecret, seal, unseal, sellAmount, rpc, balance, tokBal, mintOf, quote, build, sendAll, trade, txStatus, position, b64, unb64, llState, llOf, cpmmOf, cpmmState };
})();
if (typeof module !== 'undefined') module.exports = SOLX;
