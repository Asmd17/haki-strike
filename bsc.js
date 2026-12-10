/* HAKI Strike, BSC trading (1122, owner: "we already have it all in our terminal"): the HAKI terminal's routes, quotes and senders moved into
   the extension (full_trade.py build / _qcalls / _qparse, config contracts + gas_limits + send_private). Signs with the user's own BSC key
   (evm.js), no server. Routes: four.meme bonding curve (TokenManager2, BNB-quoted), Flap portal (BNB-quoted), PancakeSwap V2 and V3 (WBNB pairs).
   Sends to the private relays at once (MEV-protected, as HAKI's default), the public nodes only for reads. */
'use strict';
const BSC = (() => {
  const E = typeof EVM !== 'undefined' ? EVM : require('./evm.js');
  const ZERO = '0x0000000000000000000000000000000000000000';
  const C = {   /* HAKI config.example.json contracts */
    TM2: '0x5c952063c7fc8610FFDB798152D69F0B9550762b', HELPER: '0xF251F83e40a78868FcfA3FA4599Dad6494E46034', FLAP: '0xe2cE6ab80874Fa9Fa2aAE65D277Dd6B8e65C9De0',
    WBNB: '0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c', V2R: '0x10ED43C718714eb63d5aA57B78B54704E256024E', V2F: '0xcA143Ce32Fe78f1f7019d7d551a6402fC5350c73',
    V3F: '0x0BFbCF9fa4f9C56B0F40a671Ad40E0805A091865', SR: '0x13f4EA83D0bd40E75C8222255bc855a974568Dd4', V3Q: '0xB048Bbc1Ee6b733FFfCFb9e9CeF7375518e25997' };
  const GAS = { path_buy: 1100000, path_sell: 1200000, inf_buy: 800000, inf_sell: 800000, of_buy: 2600000, of_sell: 2600000, four_x_buy: 1300000, four_x_sell: 1200000, four_q_buy: 900000, four_q_sell: 700000, four_buy: 650000, four_sell: 450000, flap_buy: 1000000, flap_sell: 1000000, v2_buy: 600000, v2_sell: 800000, v3_buy: 600000, v3_sell: 700000, approve: 90000 };
  const READ = ['https://bsc-rpc.publicnode.com', 'https://bsc-dataseed.bnbchain.org', 'https://bsc-dataseed1.defibit.io', 'https://rpc.48.club'];
  /* 3.30.3 (owner 1201: "faster than GMGN, the max speed BNB has"): who builds the blocks (300 blocks, the builder's fee payment at the
     end of each): 48 Club 48.7 %, BlockRazor 41 % (Dublin 30.7, NYC 10.3), NodeReal 9.3 %, the validator itself 1 %. A tx goes to all three
     builders at once: SEND check the tx (their answer is the one shown; all of them refusing = an error), FIRE are BlockRazor's own builder
     doors (Frankfurt 105 ms, Dublin 226 ms from the owner's PC) that take anything without checking, so they only add reach. Dropped:
     PancakeSwap's relay (dead), Jetbldr (4.7 s, builds no blocks), Merkle (rate limit; it only forwards to 48 Club / BlockRazor). */
  const SEND = ['https://puissant-builder.48.club', 'https://rpc.48.club', 'https://bsc.blockrazor.xyz', 'https://ger-bscscutum.blockrazor.xyz',
    'https://bsc-mainnet-builder.nodereal.io', 'https://bsc.rpc.blxrbdn.com'];
  const FIRE = ['https://frankfurt.builder.blockrazor.io', 'https://dublin.builder.blockrazor.io'];
  const ROUTES = ['four', 'four_x', 'flap', 'pancake_v2', 'pancake_v2q', 'pancake_v3', 'openfour', 'infinity', 'pancake_path'];
  const MAXU = (1n << 256n) - 1n, low = a => String(a).toLowerCase();

  /* ---------- RPC ---------- */
  let RI = 0;
  async function rpc(method, params, urls) {
    const L = urls || READ; let err;
    for (let i = 0; i < L.length; i++) {
      const u = L[(RI + i) % L.length];
      try {
        /* 3.42.3 (owner 1207: BNB sells "quote 6575 ms"): a node that hangs no longer holds the call: 2.5 s (a simulation 4 s), then the next node */
        const r = await fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(/simulate|estimateGas/.test(method) ? 4000 : 2500) });
        if (r.status === 429 || r.status >= 500) { err = new Error(u + ' ' + r.status); continue; }
        const j = await r.json(); if (j.error) { const e = new Error(j.error.message || JSON.stringify(j.error));
          if (/rate limit|limit exceeded|too many|capacity|busy|timeout|timed out|header not found|missing trie|unavailable|-32005/i.test(e.message + ' ' + j.error.code)) { err = e; continue; }   /* 3.31.6: a node's limit = ask the next one */
          e.rpc = true; throw e; }
        if (!urls) RI = (RI + i) % L.length; return j.result;
      } catch (e) { if (e.rpc) throw e; err = e; }
    }
    throw err || new Error('BSC node unreachable');
  }
  async function batch(calls) {   /* [[method, params]] -> results (errors as null), one request */
    for (let i = 0; i < READ.length; i++) {
      const u = READ[(RI + i) % READ.length];
      try {
        const r = await fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(calls.map(([m, p], k) => ({ jsonrpc: '2.0', id: k, method: m, params: p }))), signal: AbortSignal.timeout(4000) });
        if (!r.ok) continue; const j = await r.json(); if (!Array.isArray(j)) continue;
        if (j.some(x => x && x.error && /rate limit|limit exceeded|too many|capacity|busy|timeout|timed out|header not found|missing trie|unavailable/i.test(String(x.error.message)))) continue;   /* 3.32.0: a node's limit inside a batch = the next node (was read as 'no pool') */
        const out = new Array(calls.length).fill(null); for (const x of j) if (x && x.id != null) out[x.id] = x.error ? null : x.result; return out;
      } catch (_) {}
    }
    return Promise.all(calls.map(([m, p]) => rpc(m, p).catch(() => null)));
  }
  const ec = (to, data) => ['eth_call', [{ to, data }, 'latest']];
  const words = h => { h = String(h || '').replace(/^0x/, ''); const o = []; for (let i = 0; i + 64 <= h.length; i += 64) o.push(BigInt('0x' + h.substr(i, 64))); return o; };
  const wAddr = w => '0x' + w.toString(16).padStart(40, '0');

  /* ---------- 3.29.35 OpenFour (four.meme's modular launches; owner 1126, WHAT IF 0x99519b..ffff: "no BNB market found") ----------
     The coin sits on a curve run by OpenFour's manager (0xebe7b6..), quoted in a token of its own (BNC4 on WHAT IF), and is bought and
     sold through four.meme's swap router (0x1de460..) along a path BNB -> USDT -> quote -> curve, ~1.8M gas. There is no public ABI: the
     path is learned from the coin's own latest trades through that router (or its twin 0x3508dc..), checked (starts at WBNB / the coin,
     the curve step goes to OpenFour's manager), and every trade is quoted by simulating the router call itself (it returns the amount out). */
  /* 3.30.2 (owner 1201, FLOOR 0x0931..db1d "Adding LP" on GMGN: our buy spun 7 s, then 'no BNB market'): four.meme's newer launches trade
     through the same router with ONE step of kind 26: native BNB <-> the coin at four.meme's venue 0xf10000bd.. (an ERC-1967 proxy shared
     by many coins), hookData 1 = buy, 0 = sell. Only that venue address is accepted for kind 26. */
  const OF = { K26: '0xf10000bd05c2c01793c6d55f027346469683d225', MGR: '0xebe7b6c1089d9f72ad07f34e36d898e44e5e27f3', R: '0x1de460f363af910f51726def188f9004276bf4bc', R2: '0x3508dca95a64c9378cb07ef6f40553a50905372a', QF: '0x00000000000000000000000000000000000ff0f4' };
  const OFSIG = 'swap((uint8,address,address,address,uint24,int24,address,bytes,address,bytes32)[],address,uint256,uint256,uint256)', OFP = new Map();
  const OFHD = s => '0x' + (s === 'buy' ? ['1', '0', '0', '80', '0'] : ['0', '0', '1', '80', '0']).map(x => x.padStart(64, '0')).join('');
  function ofDecode(input) {   /* swap(Step[], address, uint256, uint256[, uint256]) -> the Step tuples */
    const h = String(input).slice(10), W = i => h.slice(i * 64, i * 64 + 64), N = x => BigInt('0x' + x), A = x => '0x' + x.slice(24), off = Number(N(W(0))) / 32, len = Number(N(W(off))), P = [];
    for (let i = 0; i < len && i < 6; i++) { const so = off + 1 + Number(N(W(off + 1 + i))) / 32, bo = so + Number(N(W(so + 7))) / 32, bl = Number(N(W(bo)));
      P.push([Number(N(W(so))), A(W(so + 1)), A(W(so + 2)), A(W(so + 3)), Number(N(W(so + 4))), Number(BigInt.asIntN(256, N(W(so + 5)))), A(W(so + 6)), '0x' + h.slice((bo + 1) * 64, (bo + 1) * 64 + bl * 2), A(W(so + 8)), '0x' + W(so + 9)]); }
    return P;
  }
  /* 3.29.38 (owner 1126, What If Boy 0xa8b9..7777: a Flap coin on its curve quoted in FXIon, "not yet"): the same router trades it along
     BNB -> FXIon (PancakeSwap V3) -> Flap curve (step kind 6, pool = the coin). Steps allowed: kind 1 = a PancakeSwap V3 pool (its factory
     is checked on chain), kind 6 = the coin's own Flap curve, kind 9 = OpenFour's manager. A path someone else used is taken only then. */
  /* 3.42.0 (owner 1207, 4Gacha 0xf8f2..ffff on GMGN: 'no BNB market found'): OpenFour's manager now also trades a coin straight for native
     BNB: ONE step of kind 9, BNB (0x0) <-> the coin, pool = the manager (seen in its real buys / sells through the router, hookData as
     before). Native BNB is taken on a kind 9 step too (the manager is still checked in ofPools) */
  const isB = (s, i) => low(s[i]) === low(C.WBNB) || ((s[0] === 26 || s[0] === 9) && low(s[i]) === ZERO);   /* BNB: WBNB, or native on a kind 26 / 9 step */
  /* 3.31.4: a migrated coin's path may end on its PancakeSwap V2 / V3 pool (kind 0 / 1, factory checked in ofPools); each step must start
     with the token the step before ended with (native BNB = WBNB) */
  const linked = P => P.every((s, i) => !i || low(s[1]) === low(P[i - 1][2]) || ([low(s[1]), low(P[i - 1][2])].every(t => t === ZERO || t === low(C.WBNB))));
  const ofOk = (P, a, side) => P.length >= 1 && P.length <= 5 && P.every(s => [0, 1, 6, 9, 26].includes(s[0])) && linked(P) && (side === 'buy'
    ? isB(P[0], 1) && low(P[P.length - 1][2]) === a && [0, 1, 6, 9, 26].includes(P[P.length - 1][0])
    : low(P[0][1]) === a && [0, 1, 6, 9, 26].includes(P[0][0]) && isB(P[P.length - 1], 2));
  const V3OK = new Map();
  async function ofPools(P, a) {   /* every step's pool is what its kind says */
    for (const s of P) {
      if (s[0] === 9 && low(s[3]) !== OF.MGR) return false;
      if (s[0] === 6 && low(s[3]) !== a) return false;
      if (s[0] === 26 && low(s[3]) !== OF.K26) return false;
      if (s[0] === 0) { const p = low(s[3]); if (!V3OK.has('v2' + p)) { const f = await rpc('eth_call', [{ to: p, data: '0xc45a0155' }, 'latest']).catch(() => ''); V3OK.set('v2' + p, String(f).length >= 66 && low('0x' + String(f).slice(26, 66)) === low(C.V2F)); } if (!V3OK.get('v2' + p)) return false; }   /* 3.31.2 */
      if (s[0] === 1) { const p = low(s[3]); if (!V3OK.has(p)) { const f = await rpc('eth_call', [{ to: p, data: '0xc45a0155' }, 'latest']).catch(() => ''); V3OK.set(p, String(f).length >= 66 && low('0x' + String(f).slice(26, 66)) === low(C.V3F)); } if (!V3OK.get(p)) return false; }
    }
    return true;
  }
  const OFN = new Map();   /* 3.30.2: coins with no router path, not asked again for 60 s (route() runs every 20 s while the coin is open) */
  const txsOf = async (H, u) => { const r = await fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(H.map((h, i) => ({ jsonrpc: '2.0', id: i, method: 'eth_getTransactionByHash', params: [h] }))) });
    const j = await r.json(), o = new Array(H.length).fill(null); if (Array.isArray(j)) for (const x of j) if (x && x.id != null && x.result) o[x.id] = x.result; return o; };

  /* 3.31.2 (owner 1201, 企鹅 0xd59a..7777: a Flap coin on its curve quoted in TENCENTB, 'no trades through the swap router yet'): the path
     is built instead of learned, in the exact shape real router trades of the same family use (神经蛙 / 小微 1201: [kind 1 WBNB -> TENCENTB
     on PancakeSwap V3 fee 2500, kind 6 TENCENTB -> coin with pool = the coin]): BNB -> the quote token on its deepest PancakeSwap V3 pool
     (or V2 pair, kind 0) holding >= 0.1 BNB -> the coin's Flap curve, and back. Checked like a learned path (ofOk + ofPools: factory of the
     pool on chain, curve = the coin) and the router itself must quote a 0.01 BNB buy. */
  /* 3.32.3 (owner 1205, 0xbe0b..7777 quoted in 0xfe10..7777: a 0.35 BNB buy got 0.0009 tokens, the router sent 0.3465 BNB back, fee
     and gas lost; the next click 'execution reverted: SPL'): the quote token's pool was picked by the WBNB it holds, and the pool with the
     most WBNB was the dead one: all of its liquidity was WBNB, its price pinned at the V3 limit, so it sells nothing for BNB (SPL = the
     price is already at the limit). The pools are now picked by quotes: the buy hop on the pool that gives the most quote token for 0.05
     BNB, the sell hop on the pool that gives the most BNB back for that; BNB -> quote -> BNB through the two must return >= 80 %. A pool
     at its limit fails its quote and is never picked. Kept 60 s (was 10 min), away from paths learned from trades (OFP). */
  const OFB = new Map();
  async function ofSynth(a, q) {   /* asked first (~0.5 s; learning from trades scans up to 27k blocks) */
    const c = OFB.get(a); if (c && Date.now() - c.t < 60000) return c.v;
    q = low(q); const fees = [100, 500, 2500, 10000], TS = { 100: 1, 500: 10, 2500: 50, 10000: 200 }, W = low(C.WBNB);
    const R = await batch([...fees.map(f => ec(C.V3F, E.call('getPool(address,address,uint24)', [q, C.WBNB, f]))), ec(C.V2F, E.call('getPair(address,address)', [q, C.WBNB]))]);
    const P = []; fees.forEach((f, i) => { const p = R[i] && wAddr(words(R[i])[0]); if (p && p !== ZERO) P.push({ k: 1, pool: p, fee: f, ts: TS[f] }); });
    const v2 = R[4] && wAddr(words(R[4])[0]); if (v2 && v2 !== ZERO) P.push({ k: 0, pool: v2, fee: 2500, ts: 50 });
    const miss = () => { OFB.set(a, { v: null, t: Date.now() - 40000 }); return null; };   /* a miss is asked again after 20 s */
    if (!P.length) return miss();
    const pb = 5n * 10n ** 16n, hq = (p, i, o, x) => p.k === 1 ? ec(C.V3Q, E.call('quoteExactInputSingle((address,address,uint256,uint24,uint160))', [[i, o, x, p.fee, 0]])) : ec(C.V2R, E.call('getAmountsOut(uint256,address[])', [x, [i, o]]));
    const ho = (p, res) => { const w = words(res); return !w.length ? 0n : p.k === 1 ? w[0] : w[w.length - 1]; }, desc = f => (x, y) => (f(y) > f(x) ? 1 : f(y) < f(x) ? -1 : 0);
    const Q1 = await batch(P.map(p => hq(p, W, q, pb))); P.forEach((p, i) => { p.b = Q1[i] ? ho(p, Q1[i]) : 0n; });
    const Lb = P.filter(p => p.b > 0n).sort(desc(p => p.b))[0]; if (!Lb) return miss();
    const Q2 = await batch(P.map(p => hq(p, q, W, Lb.b))); P.forEach((p, i) => { p.s = Q2[i] ? ho(p, Q2[i]) : 0n; });
    const Ls = P.filter(p => p.s > 0n).sort(desc(p => p.s))[0]; if (!Ls || Ls.s * 100n < pb * 80n) return miss();
    const z = '0x' + '0'.repeat(64), st = (k, i, o, pool, fee, ts) => [k, i, o, pool, fee, ts, ZERO, '0x', ZERO, z];
    const buy = [st(Lb.k, W, q, Lb.pool, Lb.fee, Lb.ts), st(6, q, a, a, 0, 0)], sell = [st(6, a, q, a, 0, 0), st(Ls.k, q, W, Ls.pool, Ls.fee, Ls.ts)];
    if (!ofOk(buy, a, 'buy') || !ofOk(sell, a, 'sell') || !(await ofPools(buy, a)) || !(await ofPools(sell, a))) return miss();
    const got = await ofQuote({ paths: { buy, sell }, token: a }, 'buy', 10n ** 16n, ZERO).catch(() => 0n); if (!(got > 0n)) return miss();
    const out = { buy, sell, t: Date.now(), built: true }; OFB.set(a, { v: out, t: Date.now() }); return out;
  }
  /* 3.32.3: a sell is simulated without holding the coin: the coin's own storage keys for the balance of a quote-only address and its
     allowance to the router (eth_createAccessList, found once per coin) are written in the call's state; nothing on chain changes */
  const OFH = new Map();
  async function ofHolder(a) {
    if (OFH.has(a)) return OFH.get(a);
    const al = d => rpc('eth_createAccessList', [{ from: OF.QF, to: a, data: d }, 'latest'], [READ[0]]).then(x => (((x && x.accessList) || []).find(y => low(y.address) === a) || {}).storageKeys || []);
    const [kb, ka] = await Promise.all([al(E.call('balanceOf(address)', [OF.QF])), al(E.call('allowance(address,address)', [OF.QF, OF.R]))]);   /* a node error throws: not kept */
    const v = kb.length === 1 && ka.length === 1 ? { kb: kb[0], ka: ka[0] } : null; OFH.set(a, v); return v;
  }
  async function ofSellSim(a, path, amt) {   /* BNB back for amt of the coin along path; null = this coin can not be simulated so */
    const h = await ofHolder(a).catch(() => null); if (!h) return null;
    const v = '0x' + amt.toString(16).padStart(64, '0'), data = E.call(OFSIG, [path, ZERO, amt, 1n, BigInt(Math.floor(Date.now() / 1000) + 120)]);
    const res = await rpc('eth_call', [{ from: OF.QF, to: OF.R, data }, 'latest', { [a]: { stateDiff: { [h.kb]: v, [h.ka]: v } } }]).catch(() => null);
    return res ? (words(res)[0] || 0n) : 0n;
  }
  /* 3.32.3: the built path and the one learned from trades are both quoted (0.05 BNB bought; those tokens sold back): the better buy and
     the better sell are used, and that round trip must return >= 60 % (a dead pool returns ~0; a coin with tax on both sides still passes),
     else the coin is not traded through the router. */
  async function ofBest(a, ps, pl) {
    const L = [ps, pl].filter(Boolean); if (!L.length) return null;
    const pb = 5n * 10n ** 16n, B = await Promise.all(L.map(c => ofQuote({ paths: c, token: a }, 'buy', pb, ZERO).catch(() => 0n)));
    let bi = -1; B.forEach((g, i) => { if (g > 0n && (bi < 0 || g > B[bi])) bi = i; }); if (bi < 0) return null;
    const S = await Promise.all(L.map(c => ofSellSim(a, c.sell, B[bi]).catch(() => 0n)));
    if (S.every(x => x === null)) return L[bi];   /* sells can not be simulated for this coin: the paths of the better buy */
    let si = -1; S.forEach((s, i) => { if (s != null && s > 0n && (si < 0 || s > S[si])) si = i; });
    const rt = si < 0 ? 0 : Number(S[si] * 1000n / pb) / 1000; if (rt < 0.6) return { dead: true, rt };
    return { buy: L[bi].buy, sell: L[si].sell, t: Date.now(), built: !!(L[bi].built || L[si].built), rt };
  }
  async function ofRoute(a, q) {   /* the router paths for a coin: built (when quoted in another token) and learned, the better of each */
    const fresh = c => c && Date.now() - c.t < 600000 ? c : null;
    const ps = q ? await ofSynth(a, q).catch(() => null) : null, pl = ps ? fresh(OFP.get(a)) : await ofPaths(a).catch(() => null);
    if (ps && !pl) ofPaths(a).catch(() => {});   /* learned in the background, compared on the next look (20 s) */
    return ofBest(a, ps, pl).catch(() => null);   /* {buy, sell, ...} | {dead, rt} | null */
  }
  const deadWhy = rt => 'every path to this coin goes through a pool that is empty on one side now (0.05 BNB in and straight back returns ' + Math.round(rt * 100) + ' %): not traded, to keep your BNB';
  async function ofPaths(a) {
    const c = OFP.get(a); if (c && Date.now() - c.t < 600000) return c; if (Date.now() - (OFN.get(a) || 0) < 60000) return null;
    const T = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', U = [READ[0]], hx = v => '0x' + v.toString(16);
    const top = parseInt(await rpc('eth_blockNumber', [], U), 16), seen = new Set(); let buy = null, sell = null, n = 0;
    /* 3.30.2: newest and smallest first (a busy coin's last trades are in its last ~2 min; 1500 blocks of FLOOR = 2,100 logs, 0.9 s), and
       the newest window ends at 'latest' (publicnode's balancer answers a block number a node has not reached with an error = no logs) */
    const WIN = [[0, 300], [300, 1800], [1800, 9800], [9800, 18800]];
    for (let k = 0; k < WIN.length && !(buy && sell) && n < 30; k++) {
      const L = await rpc('eth_getLogs', [{ address: a, fromBlock: hx(top - WIN[k][1] + 1), toBlock: k ? hx(top - WIN[k][0]) : 'latest', topics: [T] }], U).catch(() => []);
      const H = []; for (const l of (L || []).reverse()) { if (seen.has(l.transactionHash)) continue; seen.add(l.transactionHash); if (H.push(l.transactionHash) >= 30 - n) break; }
      const XS = H.length ? await txsOf(H, U[0]).catch(() => H.map(() => null)) : [];   /* 3.30.2: one request (was up to 30 one after another: ~7 s) */
      for (const x of XS) { if (buy && sell || n >= 30) break; n++;
        if (!x || ![OF.R, OF.R2].includes(low(x.to)) || !/^0x(4d819a2a|0b3f5cf9)/.test(x.input)) continue;
        let P; try { P = ofDecode(x.input); } catch (_) { continue; }
        if (!buy && ofOk(P, a, 'buy') && await ofPools(P, a)) buy = P; else if (!sell && ofOk(P, a, 'sell') && await ofPools(P, a)) sell = P; }
    }
    if (!buy && !sell) { OFN.set(a, Date.now()); return null; }
    const rev = (P, s) => P.slice().reverse().map(st => { const q = st.slice(); [q[1], q[2]] = [st[2], st[1]]; if (q[0] === 9) q[7] = OFHD(s); if (q[0] === 26) q[7] = '0x' + (s === 'buy' ? '1' : '0').padStart(64, '0'); return q; });
    const out = { buy: buy || rev(sell, 'buy'), sell: sell || rev(buy, 'sell'), t: Date.now() }; OFP.set(a, out); return out;
  }
  /* a sell is quoted before the router may pull the coin (the first sell approves it in the same click): the simulation alone gets the
     allowance, written into the coin's own allowance slot (found once by eth_createAccessList); nothing on chain changes */
  const OFS = new Map();
  async function ofAllowSlot(a, me) {
    const k = a + '|' + low(me); if (OFS.has(k)) return OFS.get(k);
    const x = await rpc('eth_createAccessList', [{ from: me, to: a, data: E.call('allowance(address,address)', [me, OF.R]) }, 'latest'], [READ[0]]).catch(() => null);
    const K = (((x && x.accessList) || []).find(y => low(y.address) === a) || {}).storageKeys || []; let key = K.length === 1 ? K[0] : null;
    /* 3.44.0 (BNB route gate 1210, FQI 0xf997..7777: its allowance() reads more than one slot, no key was taken, the sell quote reverted
       and a sell had no quote): each slot is tried, the one that really sets the allowance is kept */
    if (!key && K.length > 1) for (const sk of K.slice(0, 6)) {
      const v = await rpc('eth_call', [{ to: a, data: E.call('allowance(address,address)', [me, OF.R]) }, 'latest', { [a]: { stateDiff: { [sk]: '0x' + (123456789n).toString(16).padStart(64, '0') } } }], [READ[0]]).catch(() => '0x');
      if (words(v)[0] === 123456789n) { key = sk; break; } }
    OFS.set(k, key); return key;
  }
  async function ofQuote(r, side, amt, me, urls) {
    const data = E.call(OFSIG, [side === 'buy' ? r.paths.buy : r.paths.sell, ZERO, amt, 1n, BigInt(Math.floor(Date.now() / 1000) + 120)]);
    let res;
    if (side === 'buy') res = await rpc('eth_call', [{ from: OF.QF, to: OF.R, value: '0x' + amt.toString(16), data }, 'latest', { [OF.QF]: { balance: '0x' + (10n ** 24n).toString(16) } }], urls);
    else { const sk = await ofAllowSlot(r.token, me).catch(() => null);
      res = await rpc('eth_call', sk ? [{ from: me, to: OF.R, data }, 'latest', { [r.token]: { stateDiff: { [sk]: '0x' + amt.toString(16).padStart(64, '0') } } }] : [{ from: me, to: OF.R, data }, 'latest'], urls); }
    return words(res)[0] || 0n;
  }


  /* ---------- 3.31.0 PancakeSwap Infinity: CL pools paired with native BNB (owner 1201: "добавь PancakeSwap Infinity") ----------
     Addresses from PancakeSwap's docs (infinity/resources/addresses), checked on chain (both pool managers' vault() = this Vault).
     A coin's pools are found from its own recent trades: its Transfers to / from the Vault -> those transactions' CL Swap events -> pool
     id -> poolIdToPoolKey; only native-BNB pools of the CL pool manager. Each is quoted by PancakeSwap's CLQuoter: 0.01 BNB bought and the
     tokens sold back must return >= 80 % (fee + hook take + impact; a junk or taxing pool is refused), the best buy wins. Trades go through
     the Infinity Universal Router (execute, INFI_SWAP = CL_SWAP_EXACT_IN_SINGLE, SETTLE_ALL, TAKE_ALL), as PancakeSwap's own app sends them.
     A sell pays through Permit2: the coin approved to Permit2 and Permit2 approving the router, once each (sent before the first sell). */
  const INF = { VAULT: '0x238a358808379702088667322f80ac48bad5e6c4', CL: '0xa0ffb9c1ce1fe56963b0321b32e7a0302114058b', CLQ: '0xd0737c9762912dd34c3271197e362aa736df0926',
    UR: '0xd9c500dff816a1da21a48a732d3498bf09dc9aeb', P2: '0x31c2f6fcff4f8759b3bd5bf0e1084a055615c768', SWAP: '0x04206ad2b7c0f463bff3dd4f33c5735b0f2957a351e4f79763a4fa9e775dd237',
    /* 3.31.1 Bin pools (owner: "добавь Bin пулы"): BinPoolManager, BinQuoter (same quote struct), its Swap(bytes32,address,int128,int128,uint24,uint24,uint16) event, router action BIN_SWAP_EXACT_IN_SINGLE 0x1c */
    BIN: '0xc697d2898e0d09264376196696c51d7abbbaa4a9', BINQ: '0xc631f4b0fc2dd68ad45f74b2942628db117dd359', SWAPB: '0x3e8aae37f890eb1f9d63dd4d2062f3f0be757848a0f0760e4f3e53dad556e861' };
  const infQ = key => low(key[3]) === INF.BIN ? INF.BINQ : INF.CLQ;
  const KEYT = '(address,address,address,address,uint24,bytes32)', INFP = new Map(), INFN = new Map(), TRT = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
  const encA = (types, vals) => '0x' + E.call('f(' + types + ')', vals).slice(10);
  const manyOf = async (method, H, u) => { const r = await fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(H.map((h, i) => ({ jsonrpc: '2.0', id: i, method, params: [h] }))) });
    const j = await r.json(), o = new Array(H.length).fill(null); if (Array.isArray(j)) for (const x of j) if (x && x.id != null && x.result) o[x.id] = x.result; return o; };
  async function infQuote(key, side, amt, urls) {
    return words(await rpc('eth_call', [{ to: infQ(key), data: E.call('quoteExactInputSingle((' + KEYT + ',bool,uint128,bytes))', [[key, side === 'buy', amt, '0x']]) }, 'latest'], urls))[0] || 0n;
  }
  /* 3.32.0: every Infinity pool (CL and Bin, any pair: native BNB, USDT, USD1 ...) the coin traded in lately, found as before from its
     own Transfers to / from the Vault -> those transactions' Swap events -> pool id -> poolIdToPoolKey: [{key, id, m}] */
  const INFA = new Map(), INFQ = new Map();
  function infAll(a) {   /* one scan at a time per coin (route's venue lookup and the market path ask together) */
    const c = INFA.get(a); if (c && Date.now() - c.t < (c.k.length ? 600000 : 60000)) return Promise.resolve(c.k); if (INFQ.has(a)) return INFQ.get(a);
    const p = infScan(a).finally(() => INFQ.delete(a)); INFQ.set(a, p); return p;
  }
  async function infScan(a) {   /* 3.32.0: a node that did not answer = an error (not 'no pools', which is kept 60 s) */
    const U = [READ[0]], hx = v => '0x' + v.toString(16), vt = '0x' + INF.VAULT.slice(2).padStart(64, '0'), top = parseInt(await rpc('eth_blockNumber', [], U), 16); let H = [], bad = false;
    for (const [f, t] of [[0, 300], [300, 1800], [1800, 9800]]) {
      const q = { address: a, fromBlock: hx(top - t + 1), toBlock: f ? hx(top - f) : 'latest' };   /* a node that did not answer is asked once more */
      const U2 = t <= 1800 ? [READ[3], READ[0]] : U, gl = (tp, L) => rpc('eth_getLogs', [Object.assign({ topics: tp }, q)], L);   /* 48 Club answers ranges up to 5000 blocks */
      const LL = await Promise.all([[TRT, vt], [TRT, null, vt]].map(tp => gl(tp, U).catch(() => new Promise(z => setTimeout(z, 250)).then(() => gl(tp, U2))).catch(() => { bad = true; return []; })));
      H = [...new Set(LL.flat().filter(Boolean).map(l => l.transactionHash))].slice(-12); if (H.length) break;
    }
    const keys = [];
    if (H.length) {
      let RS = await manyOf('eth_getTransactionReceipt', H, U[0]).catch(() => []); if (RS.length !== H.length || RS.some(x => !x)) RS = await manyOf('eth_getTransactionReceipt', H, READ[3]).catch(() => []);
      if (RS.length !== H.length || RS.some(x => !x)) bad = true;
      const seen = new Set(), ids = [];   /* [pool id, its manager]: CL and Bin */
      for (const l of RS.flatMap(r => (r && r.logs) || [])) { const m = low(l.address), ok = (m === INF.CL && l.topics[0] === INF.SWAP) || (m === INF.BIN && l.topics[0] === INF.SWAPB);
        if (ok && !seen.has(m + l.topics[1]) && ids.length < 10) { seen.add(m + l.topics[1]); ids.push([l.topics[1], m]); } }
      const K = ids.length ? await batch(ids.map(([id, m]) => ec(m, E.call('poolIdToPoolKey(bytes32)', [id])))) : [];
      ids.forEach(([id, m], i) => { const w = words(K[i]); if (w.length < 6 || wAddr(w[3]) !== m) return; const c0 = wAddr(w[0]), c1 = wAddr(w[1]); if (c0 !== a && c1 !== a) return;
        keys.push({ key: [c0, c1, wAddr(w[2]), m, Number(w[4]), '0x' + w[5].toString(16).padStart(64, '0')], id, m }); });
    }
    if (!keys.length && bad) throw new Error('Infinity pools: node did not answer');
    INFA.set(a, { k: keys, t: Date.now() }); return keys;
  }
  async function infPool(a) {   /* the coin's native-BNB pools; 0.01 BNB bought and sold back must return >= 80 %; the best buy wins */
    const c = INFP.get(a); if (c && Date.now() - c.t < 600000) return c.p; if (Date.now() - (INFN.get(a) || 0) < 60000) return null;
    const miss = () => { INFN.set(a, Date.now()); return null; };
    const L = (await infAll(a)).filter(x => x.key[0] === ZERO && x.key[1] === a); if (!L.length) return miss();
    let best = null;
    for (const { key, id, m } of L) {
      const probe = 10n ** 16n;
      try { const got = await infQuote(key, 'buy', probe); if (!(got > 0n)) continue; const back = await infQuote(key, 'sell', got);
        if (back * 100n < probe * 80n) continue;   /* round trip under 80 %: refused */
        if (!best || got > best.got) best = { key, id, bin: m === INF.BIN, got, rt: Number(back) / 1e16 }; } catch (_) {}
    }
    if (!best) return miss();
    INFP.set(a, { p: best, t: Date.now() }); return best;
  }

  /* ---------- 3.32.0 the market's best PancakeSwap path (owner 1201 "делай проверку маршрутов для бнб") ----------
     The new BNB route gate (stageport/bscroutecheck.js) found coins whose market Strike did not see: RIVER 0xda7a.. was bought / sold
     through a USDT V2 pair at 0.7 % of what its USDT V3 + Infinity pools pay, SPACE 0x87ac.. at 15 %, DJTB 0xf2ec.. 7 % short at 0.5 BNB
     (its WBNB V2 pair vs USDT on V3), FIGHT 0xb2d9.. had no route at all. Every path BNB -> [USDT | USD1 | USDC | BUSD | the coin's quote
     token | a token its Infinity pools pair with] -> (that quote token) -> the coin is walked, each hop on its best pool (PancakeSwap V2
     pair, V3 0.01 / 0.05 / 0.25 / 1 %, the Infinity CL / Bin pools the coin traded in), pools picked at 0.25 BNB; the 6 best paths are
     quoted at 0.05 and 0.5 BNB and the one closest to the best at both sizes is kept. It replaces the venue found the usual way when that
     venue is >= 1.5 % short at a size (and the path is not > 0.5 % short at the other), or when there is none. Traded in ONE transaction
     through PancakeSwap's Infinity Universal Router (its V2 / V3 / INFI swaps chained in the router, BNB wrapped / unwrapped there), the
     minimum on the last hop; a sell pays through Permit2 as Infinity does. */
  const STB = ['0x55d398326f99059ff775485246999027b3197955', '0x8d0d000ee44948fc98c9b98a4fa4921476f08b0d', '0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d', '0xe9e7cea3dedca5984780bafc599bd69add087d56'];
  const STN = { '0x55d398326f99059ff775485246999027b3197955': 'USDT', '0x8d0d000ee44948fc98c9b98a4fa4921476f08b0d': 'USD1', '0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d': 'USDC', '0xe9e7cea3dedca5984780bafc599bd69add087d56': 'BUSD',
    '0x7130d2a12b9bcbfae4f2634d864a1ee1ce3ead9c': 'BTCB', '0x2170ed0880ac9a755fd29b2688956bd959f933f8': 'ETH', '0x000ae314e2a2172a039b26378814c252734f556a': 'ASTER' };
  const HUBX = ['0x7130d2a12b9bcbfae4f2634d864a1ee1ce3ead9c', '0x2170ed0880ac9a755fd29b2688956bd959f933f8'];   /* BTCB, ETH: hubs too (Mony 0xddb3.. trades BTCB on Infinity) */
  const natW = t => low(t) === ZERO ? low(C.WBNB) : low(t);
  function hopCall(h, x) {
    if (h.k === 'v2') return ec(C.V2R, E.call('getAmountsOut(uint256,address[])', [x, [h.i, h.o]]));
    if (h.k === 'v3') return ec(C.V3Q, E.call('quoteExactInputSingle((address,address,uint256,uint24,uint160))', [[h.i, h.o, x, h.fee, 0]]));
    return ec(infQ(h.key), E.call('quoteExactInputSingle((' + KEYT + ',bool,uint128,bytes))', [[h.key, h.zfo, x, '0x']]));
  }
  const hopOut = (h, res) => { const w = words(res); return !w.length ? 0n : h.k === 'v2' ? w[w.length - 1] : w[0]; };
  const revHop = h => Object.assign({}, h, { i: h.o, o: h.i }, h.k === 'inf' ? { zfo: !h.zfo } : {});
  function hopsFor(i, o, keys) {   /* every pool for the hop i -> o (native BNB = WBNB here) */
    const L = [{ k: 'v2', i, o }, ...[100, 500, 2500, 10000].map(fee => ({ k: 'v3', i, o, fee }))];
    for (const K of keys) { const c0 = natW(K[0]), c1 = natW(K[1]); if (c0 === i && c1 === o) L.push({ k: 'inf', key: K, zfo: true, i, o }); else if (c1 === i && c0 === o) L.push({ k: 'inf', key: K, zfo: false, i, o }); }
    return L;
  }
  async function batchAll(C2) { const P = []; for (let s = 0; s < C2.length; s += 40) P.push(batch(C2.slice(s, s + 40))); return (await Promise.all(P)).flat(); }
  async function hopsBest(legs, keys) {   /* [{i, o, x}] -> [{h, out} | null]: the best pool per hop */
    const C2 = [], idx = [];
    legs.forEach((g, n) => hopsFor(g.i, g.o, keys).forEach(h => { idx.push({ n, h }); C2.push(hopCall(h, g.x)); }));
    const R = await batchAll(C2), best = legs.map(() => null);
    R.forEach((res, j) => { if (!res) return; const v = hopOut(idx[j].h, res), b = best[idx[j].n]; if (v > 0n && (!b || v > b.out)) best[idx[j].n] = { h: idx[j].h, out: v }; });
    return best;
  }
  async function hopsEval(P, sizes) {   /* fixed paths [{hops}] -> outs[path][size], hop by hop, all in one batch per hop */
    const st = []; P.forEach((p, pi) => sizes.forEach((x, si) => st.push({ pi, si, hops: p.hops, x, ok: true })));
    for (let k = 0; k < 3; k++) { const act = st.filter(z => z.ok && k < z.hops.length); if (!act.length) break;
      const R = await batchAll(act.map(z => hopCall(z.hops[k], z.x)));
      act.forEach((z, j) => { const v = R[j] ? hopOut(z.hops[k], R[j]) : 0n; if (v > 0n) z.x = v; else z.ok = false; }); }
    const out = P.map(() => sizes.map(() => 0n)); st.forEach(z => { if (z.ok) out[z.pi][z.si] = z.x; }); return out;
  }
  const MK = new Map(), MKS = [5n * 10n ** 16n, 5n * 10n ** 17n];
  async function mkt(a, qtoks) {   /* -> {hops, outs (0.05 / 0.5 BNB), toks} the market's best path, or null; kept 60 s */
    const c = MK.get(a); if (c && Date.now() - c.t < 60000) return c.v;
    let kerr = false; const keys = (await infAll(a).catch(() => { kerr = true; return []; })).map(x => x.key), W = low(C.WBNB);
    const Q = [...new Set([...qtoks, ...keys.flatMap(k => [k[0], k[1]])].filter(Boolean).map(natW).filter(t => t !== a && t !== W))];
    const hubs = [...new Set([...STB, ...HUBX, ...Q])].filter(t => t !== a), P = [[W, a], ...hubs.map(h => [W, h, a])];
    for (const q of Q) if (!STB.includes(q)) for (const s2 of STB) P.push([W, s2, q, a]);
    const cur = P.map(p => ({ p, x: 25n * 10n ** 16n, hops: [], ok: true }));
    for (let k = 0; k < 3; k++) { const act = cur.filter(z => z.ok && k < z.p.length - 1); if (!act.length) break;
      const B = await hopsBest(act.map(z => ({ i: z.p[k], o: z.p[k + 1], x: z.x })), keys);
      act.forEach((z, j) => { if (!B[j]) z.ok = false; else { z.x = B[j].out; z.hops.push(B[j].h); } }); }
    const ok = cur.filter(z => z.ok).sort((x, y) => (y.x > x.x ? 1 : y.x < x.x ? -1 : 0)).slice(0, 6); let v = null;
    if (ok.length) {
      const O = await hopsEval(ok, MKS), best = MKS.map((_, s) => O.reduce((m, o) => o[s] > m ? o[s] : m, 0n)); let pick = -1, sc = -1;
      ok.forEach((z, i) => { const r = Math.min(...MKS.map((_, s) => best[s] > 0n ? Number(O[i][s] * 10000n / best[s]) : 0)); if (r > sc) { sc = r; pick = i; } });
      if (pick >= 0 && O[pick].every(o => o > 0n)) v = { hops: ok[pick].hops, outs: O[pick], toks: ok[pick].p };
    }
    MK.set(a, { v, t: Date.now() - (kerr || !v ? 50000 : 0) }); return v;   /* a miss or a failed pool scan: asked again after 10 s */
  }
  const pathName = m => 'PancakeSwap ' + [...new Set(m.hops.map(h => h.k === 'v2' ? 'V2' : h.k === 'v3' ? 'V3' : 'Infinity'))].join(' + ') +
    (m.toks.length > 2 ? ' via ' + m.toks.slice(1, -1).map(t => STN[t] || t.slice(0, 6)).join(' + ') : '');
  /* 3.42.7 (owner 1207 "speed up the price too": a path's quote was 2-3 node calls one after another, ~455 ms on 0xd4bc..7777): the whole
     path in ONE eth_call. PathQ (source + build: extension/pathq/PathQ.sol, solc 0.8.24, paris) is never deployed: the call's state
     override puts its code at PQA for that one read. It makes the same hop calls as below (hopCall), each fed the previous hop's output,
     and answers the last one (0 when a hop fails). Anything but one 32-byte word (a node that refuses or ignores the override
     answers an empty 0x) or a 0 -> hop by hop as before; 3 misses in a row = off for 10 min. */
  const PQA = '0x00000000000000000000000000000000005a4b51', PQC = '0x608060405234801561001057600080fd5b50600036606082808080806100258782610448565b9450945094509450945060005b855181101561025a57600085828151811061004f5761004f610568565b60200260200101519050600085838151811061006d5761006d610568565b6020026020010151905081518160206100869190610594565b11156100b6576040805160006020820152016040516020818303038152906040529850505050505050505061027e565b83816020840101526000808985815181106100d3576100d3610568565b60200260200101516001600160a01b0316846040516100f291906105ad565b6000604051808303816000865af19150503d806000811461012f576040519150601f19603f3d011682016040523d82523d6000602084013e610134565b606091505b5091509150811580610147575060208151105b15610178576040805160006020820152016040516020818303038152906040529a505050505050505050505061027e565b600060001988878151811061018f5761018f610568565b6020026020010151146101bb578786815181106101ae576101ae610568565b60200260200101516101d5565b6001602083516101cb91906105dc565b6101d591906105fe565b82519091506101e5826001610594565b6101f0906020610611565b1115610224576040805160006020820152015b6040516020818303038152906040529b50505050505050505050505061027e565b6020810260208301015196508660000361024957604080516000602082015201610203565b505060019093019250610032915050565b50604080516020810183905201604051602081830303815290604052955050505050505b915050805190602001f35b634e487b7160e01b600052604160045260246000fd5b604051601f8201601f1916810167ffffffffffffffff811182821017156102c8576102c8610289565b604052919050565b600067ffffffffffffffff8211156102ea576102ea610289565b5060051b60200190565b6000601f83601f84011261030757600080fd5b8235602061031c610317836102d0565b61029f565b82815260059290921b8501810191818101908784111561033b57600080fd5b8287015b848110156103d257803567ffffffffffffffff808211156103605760008081fd5b818a0191508a603f8301126103755760008081fd5b8582013560408282111561038b5761038b610289565b61039c828b01601f1916890161029f565b92508183528c818386010111156103b35760008081fd5b818185018985013750600090820187015284525091830191830161033f565b50979650505050505050565b600082601f8301126103ef57600080fd5b813560206103ff610317836102d0565b8083825260208201915060208460051b87010193508684111561042157600080fd5b602086015b8481101561043d5780358352918301918301610426565b509695505050505050565b600080600080600060a0868803121561046057600080fd5b853567ffffffffffffffff8082111561047857600080fd5b818801915088601f83011261048c57600080fd5b8135602061049c610317836102d0565b82815260059290921b8401810191818101908c8411156104bb57600080fd5b948201945b838610156104ef5785356001600160a01b03811681146104e05760008081fd5b825294820194908201906104c0565b9950508901359250508082111561050557600080fd5b61051189838a016102f4565b9550604088013591508082111561052757600080fd5b61053389838a016103de565b9450606088013591508082111561054957600080fd5b50610556888289016103de565b95989497509295608001359392505050565b634e487b7160e01b600052603260045260246000fd5b634e487b7160e01b600052601160045260246000fd5b808201808211156105a7576105a761057e565b92915050565b6000825160005b818110156105ce57602081860181015185830152016105b4565b506000920191825250919050565b6000826105f957634e487b7160e01b600052601260045260246000fd5b500490565b818103818111156105a7576105a761057e565b80820281158282048414176105a7576105a761057e56fea2646970667358221220c7c9d475804fc048ad5421c89fdf8ac649ed5d3b197b8160c6399425708f90a764736f6c63430008180033';
  const PQ = { miss: 0, off: 0 }, PQS = 0x5a4b51c0ffee5a4b51c0ffee12345n;   /* the amount's placeholder: found in each hop's call data */
  function pqParams(r, side, amt) {
    if (Date.now() < PQ.off) return null; const H = side === 'buy' ? r.hops : r.hops.slice().reverse().map(revHop), w = PQS.toString(16).padStart(64, '0'), to = [], data = [], at = [], wd = [];
    for (const h of H) { const c = hopCall(h, PQS)[1][0], hex = c.data.slice(10), i = hex.indexOf(w);
      if (i < 0 || i % 64 || hex.indexOf(w, i + 64) >= 0) return null;
      to.push(c.to); data.push(c.data.replace(w, '0'.repeat(64))); at.push(BigInt(4 + i / 2)); wd.push(h.k === 'v2' ? MAXU : 0n); }
    return [{ to: PQA, data: '0x' + E.call('f(address[],bytes[],uint256[],uint256[],uint256)', [to, data, at, wd, amt]).slice(10) }, 'latest', { [PQA]: { code: PQC } }];
  }
  async function pathQuote(r, side, amt, urls) {
    const pq = pqParams(r, side, amt);
    if (pq) { let ok = false; try { const res = await rpc('eth_call', pq, urls);
        if (typeof res === 'string' && res.length === 66) { ok = true; PQ.miss = 0; const v = BigInt(res); if (v > 0n) return v; } } catch (e) {}
      if (!ok && ++PQ.miss >= 3) { PQ.off = Date.now() + 600000; PQ.miss = 0; } }
    let x = amt; const H = side === 'buy' ? r.hops : r.hops.slice().reverse().map(revHop);
    for (const h of H) { const c = hopCall(h, x); x = hopOut(h, await rpc(c[0], c[1], urls)); if (!(x > 0n)) return 0n; }
    return x;
  }
  const URC = { V3: 0x00, V2: 0x08, WRAP: 0x0b, UNWRAP: 0x0c, INF: 0x10 }, CB = 1n << 255n, MSND = '0x0000000000000000000000000000000000000001', THIS = '0x0000000000000000000000000000000000000002';
  function pathBuild(r, side, amt, minOut, dl) {   /* Universal Router execute: each hop's command, the router holding what is in between */
    const b = side === 'buy', H = b ? r.hops : r.hops.slice().reverse().map(revHop), W = low(C.WBNB), cmds = [], ins = [], put = (c, x) => { cmds.push(c); ins.push(x); };
    const erc = b && !!r.base;   /* 3.34.0: a buy paid in a stablecoin (r.base): its first hop takes it from you through Permit2, as a sell takes the coin */
    let hold = b ? (erc ? low(r.base) : ZERO) : low(r.token);   /* a buy starts with your BNB in the router (msg.value) */
    H.forEach((h, j) => {
      const last = j === H.length - 1, user = (!b || erc) && j === 0;   /* a sell's first hop takes the coin from you through Permit2 */
      const need = h.k === 'inf' ? low(h.zfo ? h.key[0] : h.key[1]) : h.i, outC = h.k === 'inf' ? low(h.zfo ? h.key[1] : h.key[0]) : h.o;
      if (!user) { if (hold === ZERO && need === W) put(URC.WRAP, encA('address,uint256', [THIS, CB])); else if (hold === W && need === ZERO) put(URC.UNWRAP, encA('address,uint256', [THIS, 0n])); }
      const toYou = last && (b || outC !== W), rcp = toYou ? MSND : THIS, min = last && toYou ? minOut : 0n, ain = user ? amt : CB;
      if (h.k === 'v2') put(URC.V2, encA('address,uint256,uint256,address[],bool', [rcp, ain, min, [h.i, h.o], user]));
      else if (h.k === 'v3') put(URC.V3, encA('address,uint256,uint256,bytes,bool', [rcp, ain, min, '0x' + h.i.slice(2) + h.fee.toString(16).padStart(6, '0') + h.o.slice(2), user]));
      else { const sw = encA('(' + KEYT + ',bool,uint128,uint128,bytes)', [[h.key, h.zfo, user ? amt : 0n, min, '0x']]), op = low(h.key[3]) === INF.BIN ? '1c' : '06';
        put(URC.INF, encA('bytes,bytes[]', user ? ['0x' + op + '0c0e', [sw, encA('address,uint256', [need, amt]), encA('address,address,uint256', [outC, rcp, 0n])]]
          : ['0x0b' + op + '0e', [encA('address,uint256,bool', [need, CB, false]), sw, encA('address,address,uint256', [outC, rcp, 0n])]])); }
      hold = outC;
    });
    if (!b && hold === W) put(URC.UNWRAP, encA('address,uint256', [MSND, minOut]));
    const data = E.call('execute(bytes,bytes[],uint256)', ['0x' + cmds.map(c => c.toString(16).padStart(2, '0')).join(''), ins, BigInt(dl)]);
    return erc ? { to: INF.UR, value: 0n, data, gk: 'path_buy', spender: INF.P2, amt, p2: true, ptok: low(r.base) }
      : b ? { to: INF.UR, value: amt, data, gk: 'path_buy' } : { to: INF.UR, value: 0n, data, gk: 'path_sell', spender: INF.P2, amt, p2: true };
  }
  async function infP2Ok(token, me, amt) {   /* Permit2 lets the router take this coin: amount and expiry */
    const w = words(await rpc('eth_call', [{ to: INF.P2, data: E.call('allowance(address,address,address)', [me, token, INF.UR]) }, 'latest']));
    return w.length >= 2 && w[0] >= amt && Number(w[1]) > Date.now() / 1000 + 600;
  }
  const P2APP = (token) => ({ to: INF.P2, value: 0n, data: E.call('approve(address,address,uint160,uint48)', [token, INF.UR, (1n << 160n) - 1n, (1n << 48n) - 1n]), gk: 'approve' });

  /* ---------- the coin: which venue trades it ---------- */
  const RC = new Map();   /* token -> {route, ...} for 20 s */
  /* 3.42.5 (owner 1207: "the balance and the position load slowly"): a coin's first venue lookup takes ~5 s on a roundabout market (0xd4bc..7777
     via FXIon), and the position read, the ParaSwap watch, the hotkeys' prep and a trade each started their OWN lookup at once. One lookup per
     coin now; everyone asking meanwhile waits for that one (a fresh refresh and the cached answers are as before) */
  const RCP = new Map();
  function route(token, fresh) {
    const a = low(token), c = RC.get(a), age = c ? Date.now() - c.t : 1e12;
    if (fresh || age < 20000 || (age < 120000 && ROUTES.includes(c.route))) return routeX(token, fresh);
    let p = RCP.get(a); if (!p) { p = routeX(token, false).finally(() => { if (RCP.get(a) === p) RCP.delete(a); }); RCP.set(a, p); } return p;
  }
  async function routeX(token, fresh) {
    const a = low(token), c = RC.get(a); if (c && !fresh && Date.now() - c.t < 20000) return c;
    if (c && !fresh && Date.now() - c.t < 120000 && ROUTES.includes(c.route)) { if (!c.rf) { c.rf = 1; route(token, true).catch(() => {}).finally(() => { c.rf = 0; }); } return c; }   /* 3.30.2 */
    const fees = [100, 500, 2500, 10000];
    const R = await batch([
      ec(C.HELPER, E.call('getTokenInfo(address)', [a])), ec(C.FLAP, E.call('getTokenV5(address)', [a])), ec(C.V2F, E.call('getPair(address,address)', [a, C.WBNB])),
      ...fees.map(f => ec(C.V3F, E.call('getPool(address,address,uint24)', [a, C.WBNB, f]))), ec(a, E.call('decimals()', [])), ec(a, E.call('totalSupply()', [])), ec(a, E.call('symbol()', []))]);
    const dec = R[7] ? Number(words(R[7])[0]) : 18, supply = R[8] ? words(R[8])[0] : 0n;
    let out = null, coinQuote = null, deadRt = null;   /* 3.32.3: a router path whose round trip failed */
    const four = words(R[0]);
    if (four.length >= 12 && four[1] !== 0n) {
      const quote = wAddr(four[2]); if (quote !== ZERO) coinQuote = quote;
      /* 3.14.2: a four.meme coin quoted in another token (USDT, USD1, ...) is bought / sold for BNB through four.meme's Helper3 (buyWithEth /
         sellForEth, HAKI 'four_x'); its curve price is in that token */
      if (!four[11]) out = quote === ZERO ? { route: 'four', venue: 'four.meme', price: Number(four[3]) / 1e18, progress: four[10] ? Number(four[9]) / Number(four[10]) : 0 }
        : { route: 'four_x', venue: 'four.meme', quote, progress: four[10] ? Number(four[9]) / Number(four[10]) : 0 };
    }
    const flap = words(R[1]);
    if (flap.length >= 11 && wAddr(flap[9]) !== ZERO && !coinQuote) coinQuote = wAddr(flap[9]);
    const onCurve = !!out || (flap.length >= 11 && (flap[0] === 1n || flap[0] === 2n || flap[0] === 3n));
    const mktP = onCurve ? null : mkt(a, [coinQuote].filter(Boolean)).catch(() => null);   /* 3.32.0: asked at once, beside the venue lookups below */
    if (!out && flap.length >= 11 && (flap[0] === 1n || flap[0] === 2n || flap[0] === 3n)) {
      if (wAddr(flap[9]) === ZERO) out = { route: 'flap', venue: 'Flap', price: Number(flap[3]) / 1e18, progress: flap[8] ? Number(flap[2]) / Number(flap[8]) : 0 };
      else { const p = await ofRoute(a, wAddr(flap[9]));   /* 3.29.38: quoted in another token: through the swap router's path (3.31.2: or one built; 3.32.3: the better of the two, round trip checked) */
        out = p && !p.dead ? { route: 'openfour', venue: 'Flap', paths: p, progress: flap[8] ? Number(flap[2]) / Number(flap[8]) : 0 } : p ? { route: 'unsupported', venue: 'Flap', why: deadWhy(p.rt) } : { route: 'unsupported', why: 'Flap coin on its curve, quoted in another token, with no trades through the swap router yet' }; }
    }
    if (!out) {   /* PancakeSwap: the deeper of the V2 pair and the V3 pools, by the WBNB they hold */
      const pools = []; const pair = R[2] && wAddr(words(R[2])[0]);
      if (pair && pair !== ZERO) pools.push({ route: 'pancake_v2', pool: pair });
      fees.forEach((f, i) => { const p = R[3 + i] && wAddr(words(R[3 + i])[0]); if (p && p !== ZERO) pools.push({ route: 'pancake_v3', pool: p, fee: f }); });
      if (pools.length) {
        const B = await batch(pools.map(p => ec(C.WBNB, E.call('balanceOf(address)', [p.pool]))));
        pools.forEach((p, i) => { p.wbnb = B[i] ? words(B[i])[0] : 0n; });
        pools.sort((x, y) => (y.wbnb > x.wbnb ? 1 : y.wbnb < x.wbnb ? -1 : 0));
        if (pools[0].wbnb > 10n ** 17n) out = Object.assign({ venue: pools[0].route === 'pancake_v2' ? 'PancakeSwap V2' : 'PancakeSwap V3' }, pools[0]);   /* >= 0.1 BNB in it */
      }
      /* 3.31.0: PancakeSwap Infinity when no V2 / V3 pool holds 5 BNB; with a smaller V2 / V3 pool, the better of the two for 0.05 BNB */
      if (!out || out.wbnb < 5n * 10n ** 18n) { const ip = await infPool(a).catch(() => null);
        if (ip) { let take = !out; if (out) { const q2 = 5n * 10n ** 16n; const [qi, qp] = await Promise.all([infQuote(ip.key, 'buy', q2).catch(() => 0n), quote(Object.assign({ token: a }, out), 'buy', q2).catch(() => 0n)]); take = qi > qp; }
          if (take) out = { route: 'infinity', venue: 'PancakeSwap Infinity' + (ip.bin ? ' Bin' : ''), key: ip.key, pool: ip.id }; } }
      /* 3.14.2 (owner 1122, MengLan: a Flap coin paired with FXIon on PancakeSwap): no real BNB pool -> PancakeSwap V2 through the coin's own
         quote token (or USDT / USD1): BNB -> quote -> coin and back (HAKI 'pancake_v2q') */
      if (!out) {
        const Q = [...new Set([coinQuote, '0x55d398326f99059ff775485246999027b3197955', '0x8d0d000ee44948fc98c9b98a4fa4921476f08b0d'].filter(Boolean).map(low))];
        const P2 = await batch(Q.flatMap(q => [ec(C.V2F, E.call('getPair(address,address)', [a, q])), ec(C.V2F, E.call('getPair(address,address)', [q, C.WBNB]))]));
        const cand = Q.map((q, i) => ({ q, p1: P2[2 * i] && wAddr(words(P2[2 * i])[0]), p2: P2[2 * i + 1] && wAddr(words(P2[2 * i + 1])[0]) })).filter(x => x.p1 && x.p1 !== ZERO && x.p2 && x.p2 !== ZERO);
        if (cand.length) {
          /* 3.31.4 (owner 1201, 0xb647..7777 quoted in EWYB: every sell made a wick to -40 % on the chart, avg sold 29.5K vs 45-50K): the
             EWYB -> WBNB leg went through a V2 pair holding 0.015 BNB (0.15M tokens: 0.0085 BNB vs 0.0200 BNB through USDT). The quote
             token's own WBNB pair must hold >= 2 BNB, else this route is not used */
          const B = await batch(cand.flatMap(x => [ec(x.q, E.call('balanceOf(address)', [x.p1])), ec(C.WBNB, E.call('balanceOf(address)', [x.p2]))]));
          cand.forEach((x, i) => { x.liq = B[2 * i] ? words(B[2 * i])[0] : 0n; x.w2 = B[2 * i + 1] ? words(B[2 * i + 1])[0] : 0n; });
          const deep = cand.filter(x => x.w2 >= 2n * 10n ** 18n); deep.sort((x, y) => (y.liq > x.liq ? 1 : y.liq < x.liq ? -1 : 0)); cand.length = 0; cand.push(...deep);
          if (cand.length && cand[0].liq > 0n) { const S = await rpc('eth_call', [{ to: cand[0].q, data: E.call('symbol()', []) }, 'latest']).catch(() => '');
            let qs = ''; try { const n = Number(BigInt('0x' + S.slice(66, 130))); qs = new TextDecoder().decode(E.hexToBytes('0x' + S.slice(130, 130 + n * 2))); } catch (_) {}
            out = { route: 'pancake_v2q', venue: 'PancakeSwap V2 via ' + (qs || 'its pair token'), quote: cand[0].q, pool: cand[0].p1 }; }
        }
      }
    }
    /* 3.31.4: a small PancakeSwap pool (< 5 BNB) or a route through another token is checked against the path real trades of this coin take
       through four.meme's router; the better 0.05 BNB buy wins */
    if (out && (out.route === 'pancake_v2q' || ((out.route === 'pancake_v2' || out.route === 'pancake_v3') && out.wbnb < 5n * 10n ** 18n))) {
      const p0 = await ofRoute(a, null), p = p0 && !p0.dead ? p0 : null;   /* 3.32.3: round trip checked */
      if (p) { const q2 = 5n * 10n ** 16n, alt = { route: 'openfour', venue: 'four.meme router', paths: p, token: a };
        const [qa, qo] = await Promise.all([ofQuote(alt, 'buy', q2, ZERO).catch(() => 0n), quote(Object.assign({ token: a }, out), 'buy', q2).catch(() => 0n)]);
        if (qa > qo) out = { route: 'openfour', venue: 'PancakeSwap (router path)', paths: p }; }
    }
    if (!out) { const p0 = await ofRoute(a, null), p = p0 && !p0.dead ? p0 : null; if (p0 && p0.dead) deadRt = p0.rt; if (p) out = { route: 'openfour', venue: p.buy.some(s => s[0] === 6) ? 'Flap' : p.buy.some(s => s[0] === 26) ? 'four.meme' : p.buy.some(s => s[0] === 9) ? 'OpenFour' : 'PancakeSwap (router path)', paths: p }; }   /* 3.29.35 */
    /* 3.32.0: a PancakeSwap venue (or a router path ending on PancakeSwap, or none) is checked against the market's best path; the path
       is taken when this venue is >= 1.5 % short at 0.05 or 0.5 BNB and the path is not > 0.5 % short at the other */
    /* A thin or roundabout venue (none, through another token's V2 pair, a V2 / V3 pool under 5 BNB) waits for this check; a deep one is
       used at once on a first look and checked right after in the background (a coin opens as fast as before), every refresh waits */
    let later = null;
    if (!out || ['pancake_v2', 'pancake_v2q', 'pancake_v3', 'infinity'].includes(out.route) || (out.route === 'openfour' && /router path/.test(out.venue || ''))) {
      const better = async o => { const m = await (mktP || mkt(a, [coinQuote].filter(Boolean))).catch(() => null); if (!m) return o;
        const cur = o ? await Promise.all(MKS.map(x => quote(Object.assign({ token: a }, o), 'buy', x).catch(() => 0n))) : MKS.map(() => 0n);
        const short = MKS.some((_, i) => cur[i] * 1000n < m.outs[i] * 985n), fine = MKS.every((_, i) => m.outs[i] * 1000n >= cur[i] * 995n);
        return short && fine ? { route: 'pancake_path', venue: pathName(m), hops: m.hops, was: o ? o.route : 'none' } : o; };
      const thin = !out || out.route === 'pancake_v2q' || ((out.route === 'pancake_v2' || out.route === 'pancake_v3') && !(out.wbnb >= 5n * 10n ** 18n));
      if (thin || fresh) out = await better(out); else later = better; }
    /* 3.32.0 round-trip guard (the gate saw a failed pool scan leave RIVER on a dust V3 pool: 22 % buy / 0.7 % sell): a path, a route
       through another token's V2 pair or a V2 / V3 pool under 5 BNB must give back >= 80 % when 0.05 BNB is bought and sold straight back
       at the pool's state now (a dust pool cannot; the same rule Infinity pools pass since 3.31.0), else the coin is not traded there */
    const rtNeed = o => !!o && (o.route === 'pancake_path' || o.route === 'pancake_v2q' || ((o.route === 'pancake_v2' || o.route === 'pancake_v3') && !(o.wbnb >= 5n * 10n ** 18n)));
    const rtOf = async o => { const p = 5n * 10n ** 16n, r0 = Object.assign({ token: a }, o), got = await quote(r0, 'buy', p).catch(() => 0n); if (!(got > 0n)) return 0;
      return Number((await quote(r0, 'sell', got).catch(() => 0n)) * 1000n / p) / 1000; };
    if (rtNeed(out)) { const rt = await rtOf(out); if (rt < 0.8) out = { route: 'unsupported', venue: out.venue, why: 'only a dust market found on PancakeSwap (0.05 BNB in and straight back returns ' + Math.round(rt * 100) + ' %): not traded, to keep your BNB' }; }
    if (!out) out = deadRt != null ? { route: 'unsupported', why: deadWhy(deadRt) } : { route: 'none', why: 'no BNB market found for this coin' };
    let sym = ''; try { const w = String(R[9] || ''); if (w.length > 130) { const n = Number(BigInt('0x' + w.slice(66, 130))); sym = new TextDecoder().decode(E.hexToBytes('0x' + w.slice(130, 130 + n * 2))); } } catch (_) {}
    Object.assign(out, { t: Date.now(), token: a, dec, supply, sym }); RC.set(a, out);
    if (later) later(out).then(async n => { if (n !== out && (!rtNeed(n) || await rtOf(n) >= 0.8) && RC.get(a) === out) RC.set(a, Object.assign(n, { t: out.t, token: a, dec, supply, sym })); }).catch(() => {});
    return out;
  }

  /* ---------- quotes (HAKI _qcalls / _qparse) ---------- */
  function quoteCall(r, side, amt) {
    const a = r.token;
    if (r.route === 'four' || r.route === 'four_q') return side === 'buy' ? ec(C.HELPER, E.call('tryBuy(address,uint256,uint256)', [a, 0, amt])) : ec(C.HELPER, E.call('trySell(address,uint256)', [a, amt]));   /* four_q: the curve in its own quote token (3.34.0) */
    if (r.route === 'flap') return ec(C.FLAP, E.call('quoteExactInput((address,address,uint256))', [side === 'buy' ? [ZERO, a, amt] : [a, ZERO, amt]]));
    if (r.route === 'pancake_v2') return ec(C.V2R, E.call('getAmountsOut(uint256,address[])', [amt, side === 'buy' ? [C.WBNB, a] : [a, C.WBNB]]));
    if (r.route === 'pancake_v2q') return ec(C.V2R, E.call('getAmountsOut(uint256,address[])', [amt, side === 'buy' ? [C.WBNB, r.quote, a] : [a, r.quote, C.WBNB]]));
    if (r.route === 'pancake_v3') return ec(C.V3Q, E.call('quoteExactInputSingle((address,address,uint256,uint24,uint160))', [[side === 'buy' ? C.WBNB : a, side === 'buy' ? a : C.WBNB, amt, r.fee, 0]]));
    return null;
  }
  function quoteParse(r, side, res) {
    const w = words(res); if (!w.length) return 0n;
    if (r.route === 'four' || r.route === 'four_q') return side === 'buy' ? w[2] : (w[2] > w[3] ? w[2] - w[3] : 0n);
    if (r.route === 'pancake_v2' || r.route === 'pancake_v2q') return w[w.length - 1];
    return w[0];
  }
  async function quote(r, side, amt, urls) {
    if (r.route === 'openfour') return ofQuote(r, side, amt, r.me, urls);
    if (r.route === 'pancake_path') return pathQuote(r, side, amt, urls);   /* 3.32.0 */
    if (r.route === 'infinity') return infQuote(r.key, side, amt, urls);   /* 3.31.0 */
    if (r.route === 'four_x') {   /* BNB -> quote on PancakeSwap V2, then the curve (Helper3 tryBuy / trySell); sells the other way */
      if (side === 'buy') { const q = await rpc('eth_call', [{ to: C.V2R, data: E.call('getAmountsOut(uint256,address[])', [amt, [C.WBNB, r.quote]]) }, 'latest'], urls), qw = words(q); const qa = qw[qw.length - 1] || 0n;
        const t = words(await rpc('eth_call', [{ to: C.HELPER, data: E.call('tryBuy(address,uint256,uint256)', [r.token, 0, qa]) }, 'latest'], urls)); return t[2] || 0n; }
      const t = words(await rpc('eth_call', [{ to: C.HELPER, data: E.call('trySell(address,uint256)', [r.token, amt]) }, 'latest'], urls)), qa = t.length > 3 && t[2] > t[3] ? t[2] - t[3] : 0n; if (!qa) return 0n;
      const q = words(await rpc('eth_call', [{ to: C.V2R, data: E.call('getAmountsOut(uint256,address[])', [qa, [r.quote, C.WBNB]]) }, 'latest'], urls)); return q[q.length - 1] || 0n;
    }
    const c = quoteCall(r, side, amt); if (!c) throw new Error(r.why || 'no route'); return quoteParse(r, side, await rpc(c[0], c[1], urls));
  }
  /* 3.26.1 security (audit 1122): the minimum a trade accepts is set from the quote. One lying node could quote low and so lower that
     minimum (room for a sandwich). The quote is asked of two different nodes and the HIGHER one is used (the stricter minimum); when
     they differ by more than 3 % a third node decides (the middle one of three). */
  const from = i => [READ[i % READ.length], ...READ.filter((_, j) => j !== i % READ.length)];
  async function quoteSafe(r, side, amt) {
    if (READ.length < 2) return quote(r, side, amt);
    /* 3.42.3: still two nodes' answers (the higher one counts), but a node 400 ms behind the first answer is not waited for: a third one is
       asked and the first two answers count (was: both of the first two, however long one took) */
    const q = i => quote(r, side, amt, from(RI + i)).then(v => v != null && v > 0n ? v : null, () => null);
    const L = await new Promise(res => { const got = []; let asked = 0, back = 0, t3 = null;
      const go = i => { asked++; q(i).then(v => { back++; if (v != null) got.push(v);
        if (got.length >= 2) { clearTimeout(t3); return res(got.slice(0, 2)); }
        if (asked < 3 && READ.length > 2) { if (back === asked) { clearTimeout(t3); go(2); } else if (got.length === 1 && !t3) t3 = setTimeout(() => { if (asked < 3 && got.length < 2) go(2); }, 400); return; }
        if (back === asked) { clearTimeout(t3); res(got); } }); };
      go(0); go(1); });
    if (!L.length) return quote(r, side, amt); if (L.length === 1) return L[0];
    const hi = L[0] > L[1] ? L[0] : L[1], lo = L[0] > L[1] ? L[1] : L[0];
    if (hi - lo > hi * 3n / 100n) { const q3 = await quote(r, side, amt, from(RI + 2)).catch(() => null); if (q3 != null && q3 > 0n) { const s = [lo, hi, q3].sort((x, y) => x < y ? -1 : x > y ? 1 : 0); return s[1]; } }
    return hi;
  }

  /* ---------- the transaction (HAKI build) ---------- */
  function build(r, side, amt, minOut, me) {
    const a = r.token, dl = Math.floor(Date.now() / 1000) + 90;
    if (r.route === 'infinity') { const b = side === 'buy', p0 = encA('(' + KEYT + ',bool,uint128,uint128,bytes)', [[r.key, b, amt, minOut, '0x']]);   /* 3.31.0 */
      const inp = encA('bytes,bytes[]', [low(r.key[3]) === INF.BIN ? '0x1c0c0f' : '0x060c0f', [p0, encA('address,uint256', [b ? ZERO : a, amt]), encA('address,uint256', [b ? a : ZERO, minOut])]]);
      const data = E.call('execute(bytes,bytes[],uint256)', ['0x10', [inp], BigInt(dl)]);
      return b ? { to: INF.UR, value: amt, data, gk: 'inf_buy' } : { to: INF.UR, value: 0n, data, gk: 'inf_sell', spender: INF.P2, amt, p2: true }; }
    if (r.route === 'pancake_path') return pathBuild(r, side, amt, minOut, dl);   /* 3.32.0 */
    if (r.route === 'openfour') return side === 'buy' ? { to: OF.R, value: amt, data: E.call(OFSIG, [r.paths.buy, ZERO, amt, minOut, BigInt(dl)]), gk: 'of_buy' }
      : { to: OF.R, value: 0n, data: E.call(OFSIG, [r.paths.sell, ZERO, amt, minOut, BigInt(dl)]), gk: 'of_sell', spender: OF.R, amt };
    if (side === 'buy') {
      if (r.route === 'four') return { to: C.TM2, value: amt, data: E.call('buyTokenAMAP(address,uint256,uint256)', [a, amt, minOut]), gk: 'four_buy' };
      /* 3.34.0: a four.meme coin quoted in USDT / USD1 bought with that very coin: TokenManager2 takes it (approved once), no BNB on the way */
      if (r.route === 'four_q') return { to: C.TM2, value: 0n, data: E.call('buyTokenAMAP(address,uint256,uint256)', [a, amt, minOut]), gk: 'four_q_buy', spender: C.TM2, amt, ptok: low(r.base) };
      if (r.route === 'flap') return { to: C.FLAP, value: amt, data: E.call('swapExactInput((address,address,uint256,uint256,bytes))', [[ZERO, a, amt, minOut, '0x']]), gk: 'flap_buy' };
      if (r.route === 'pancake_v2') return { to: C.V2R, value: amt, data: E.call('swapExactETHForTokensSupportingFeeOnTransferTokens(uint256,address[],address,uint256)', [minOut, [C.WBNB, a], me, dl]), gk: 'v2_buy' };
      if (r.route === 'pancake_v2q') return { to: C.V2R, value: amt, data: E.call('swapExactETHForTokensSupportingFeeOnTransferTokens(uint256,address[],address,uint256)', [minOut, [C.WBNB, r.quote, a], me, dl]), gk: 'v2_buy' };
      if (r.route === 'four_x') return { to: C.HELPER, value: amt, data: E.call('buyWithEth(uint256,address,address,uint256,uint256)', [0, a, me, amt, minOut]), gk: 'four_x_buy' };
      if (r.route === 'pancake_v3') { const inner = E.call('exactInputSingle((address,address,uint24,address,uint256,uint256,uint160))', [[C.WBNB, a, r.fee, me, amt, minOut, 0]]);
        return { to: C.SR, value: amt, data: E.call('multicall(uint256,bytes[])', [dl, [inner]]), gk: 'v3_buy' }; }
    } else {
      if (r.route === 'four' || r.route === 'four_q') { amt = amt / 10n ** 9n * 10n ** 9n;   /* four.meme takes gwei-granular amounts ('GW' revert); four_q pays out the quote token */
        return { to: C.TM2, value: 0n, data: E.call('sellToken(uint256,address,uint256,uint256,uint256,address)', [0, a, amt, minOut, 0, ZERO]), gk: r.route === 'four_q' ? 'four_q_sell' : 'four_sell', spender: C.TM2, amt }; }
      if (r.route === 'flap') return { to: C.FLAP, value: 0n, data: E.call('swapExactInput((address,address,uint256,uint256,bytes))', [[a, ZERO, amt, minOut, '0x']]), gk: 'flap_sell', spender: C.FLAP, amt };
      if (r.route === 'pancake_v2') return { to: C.V2R, value: 0n, data: E.call('swapExactTokensForETHSupportingFeeOnTransferTokens(uint256,uint256,address[],address,uint256)', [amt, minOut, [a, C.WBNB], me, dl]), gk: 'v2_sell', spender: C.V2R, amt };
      if (r.route === 'pancake_v2q') return { to: C.V2R, value: 0n, data: E.call('swapExactTokensForETHSupportingFeeOnTransferTokens(uint256,uint256,address[],address,uint256)', [amt, minOut, [a, r.quote, C.WBNB], me, dl]), gk: 'v2_sell', spender: C.V2R, amt };
      if (r.route === 'four_x') { amt = amt / 10n ** 9n * 10n ** 9n;   /* Helper3 sells to the quote on the curve, then swaps it to BNB; it pulls the tokens through TokenManager2's allowance */
        return { to: C.HELPER, value: 0n, data: E.call('sellForEth(uint256,address,uint256,uint256,uint256,address)', [0, a, amt, minOut, 0, ZERO]), gk: 'four_x_sell', spender: C.TM2, amt }; }
      if (r.route === 'pancake_v3') { const i1 = E.call('exactInputSingle((address,address,uint24,address,uint256,uint256,uint160))', [[a, C.WBNB, r.fee, '0x0000000000000000000000000000000000000002', amt, minOut, 0]]);
        const i2 = E.call('unwrapWETH9(uint256,address)', [minOut, me]);
        return { to: C.SR, value: 0n, data: E.call('multicall(uint256,bytes[])', [dl, [i1, i2]]), gk: 'v3_sell', spender: C.SR, amt }; }
    }
    throw new Error(r.why || 'this coin has no supported BNB market');
  }

  /* ---------- sending ---------- */
  const NONCE = new Map();   /* address -> next nonce we hand out (pending count from the node, then counted up locally for 30 s) */
  async function nonceOf(me) {
    const c = NONCE.get(me), pr = NREAD.get(me), n = pr && Date.now() - pr.t < 3000 ? pr.n : await nonceRead(me);
    const next = c && Date.now() - c.t < 30000 && c.n > n ? c.n : n; NONCE.set(me, { n: next + 1n, t: Date.now() }); return next;
  }
  function nonceBack(me, n) { const c = NONCE.get(me); if (c && c.n === n + 1n) NONCE.set(me, { n, t: c.t }); }
  async function gasPrice(gwei, pg) {   /* gwei: your own fixed price (Settings); pg: the preset's (3.30.3), never under the network's */
    if (gwei > 0) return BigInt(Math.round(gwei * 1e9));
    const g = BigInt(await rpc('eth_gasPrice', [])); const floor = 50000000n, cap = 10000000000n;   /* BSC's floor 0.05 gwei; 3.21.5: a lying node can not set more than 10 gwei */
    const n = g > cap ? cap : g > floor ? g : floor, p = BigInt(Math.round(Math.min(10, Math.max(0, +pg || 0)) * 1e9)); return p > n ? p : n;
  }
  async function sendRaw(raw) {   /* every private relay at once; ok when one took it */
    const one = u => fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_sendRawTransaction', params: [raw] }) })
      .then(r => r.json()).then(j => { const e = j.error && (j.error.message || JSON.stringify(j.error)); if (e && !/already known|already imported|already exist/i.test(e)) throw new Error(e); return new URL(u).host; });
    for (const u of FIRE) fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_sendRawTransaction', params: [raw] }) }).catch(() => {});
    const L = SEND.map(one);
    return new Promise((res, rej) => { let left = L.length; const errs = [];
      for (const p of L) p.then(h => res(h), e => { errs.push(String(e.message || e).slice(0, 80)); if (!--left) rej(new Error('no relay took it: ' + errs.slice(0, 3).join('; '))); }); });
  }
  async function signSend(tx, key, me, n, gp) {
    const s = await E.signTx({ nonce: n, gasPrice: gp, gasLimit: tx.gas || GAS[tx.gk] || 600000, to: tx.to, value: tx.value || 0n, data: tx.data, chainId: 56 }, key);
    const via = await sendRaw(s.raw); return { hash: s.hash, via };
  }
  async function allowance(token, me, spender) { return words(await rpc('eth_call', [{ to: token, data: E.call('allowance(address,address)', [me, spender]) }, 'latest']))[0] || 0n; }
  async function balanceOf(token, me) { return words(await rpc('eth_call', [{ to: token, data: E.call('balanceOf(address)', [me]) }, 'latest']))[0] || 0n; }
  async function bnb(me) { return BigInt(await rpc('eth_getBalance', [me, 'latest'])); }

  /* o: {side, token, bnb (buy) | pct (sell), slip %, gwei (0 = the network's), live} -> {hash, via, route, out, min} */
  /* 3.29.31 (owner 1126 "очень долго покупает": "sent in 1296 ms"): the node reads of a trade ran one after another (quote, balance, nonce;
     ~150 ms each, 350-900 ms on a cold connection). Now gas price, balance, allowance and nonce are asked at once with the quote, and the
     relays' connections are kept warm while a BNB coin is open (warm, called by position) */
  const gw9 = r => r.route === 'four' || r.route === 'four_x' || r.route === 'four_q';   /* four.meme sells: gwei-granular amounts */
  const spenderOf = r => r.route === 'infinity' || r.route === 'pancake_path' ? INF.P2 : r.route === 'openfour' ? OF.R : r.route === 'four' || r.route === 'four_x' || r.route === 'four_q' ? C.TM2 : r.route === 'flap' ? C.FLAP : r.route === 'pancake_v2' || r.route === 'pancake_v2q' ? C.V2R : r.route === 'pancake_v3' ? C.SR : null;

  /* 3.30.1 (owner 1201: "GMGN's panel reacts at once, ours waits 1-2 s before it buys"): measured, a click paid the quote from two nodes
     (150-600 ms), the nonce read (110-380 ms) and the first relay; then the landing was seen late (polls one after another every 0.2 s,
     two of the four read nodes see a block ~370 ms after publicnode). Now, while the mouse rests on a key, the trade is made ready here
     (quote from two nodes as before, gas, balance / allowance, nonce) and kept 2.5 s: the click signs (2 ms) and sends. */
  const PREP = new Map(), pk = (t, side, v, me) => low(t) + '|' + side + '|' + v + '|' + low(me || '');   /* 3.43.0: per wallet */
  const NREAD = new Map();   /* address -> {n: the node's pending count, t} */
  async function nonceRead(me) { const n = BigInt(await rpc('eth_getTransactionCount', [me, 'pending'])); NREAD.set(me, { n, t: Date.now() }); return n; }
  async function prep(o, me) {   /* {side, token, bnb | pct, gwei}; me = one address or several (3.43.0: the ticked BNB wallets, one quote for a buy) */
    const M = (Array.isArray(me) ? me : [me]).filter(Boolean), side = o.side === 'sell' ? 'sell' : 'buy', v = String(side === 'buy' ? +o.bnb : +o.pct), ks = M.map(m => pk(o.token, side, v, m));
    if (!M.length) return { err: 'no wallet' };
    if (ks.every(k => { const c = PREP.get(k); return c && Date.now() - c.t0 < 1200; })) return { ok: true, cached: true };
    const t0 = Date.now(), pg = +o.pg || 0, gw = +o.gwei || 0, bA = side === 'buy' ? BigInt(Math.round(+o.bnb * 1e18)) : 0n;
    const rP = route(o.token).then(r => { if (!ROUTES.includes(r.route)) throw new Error(r.why || 'no route'); return r; }), gpP = gasPrice(gw, pg);
    const bq = side === 'buy' ? rP.then(r => quoteSafe(Object.assign({}, r, { me: M[0] }), 'buy', bA)) : null;
    for (const x of [rP, gpP, bq]) if (x) x.catch(() => {});
    const P = M.map((m, i) => { const p = (async () => {
      const r = Object.assign({}, await rP, { me: m }), nP = nonceRead(m).catch(() => null); let amt, bal = null, al = null, have = null, est;
      if (side === 'buy') { amt = bA; [have, est] = await Promise.all([bnb(m), bq]); }
      else { const sp = spenderOf(r); [bal, al] = await Promise.all([balanceOf(r.token, m), sp ? allowance(r.token, m, sp) : null]);
        const pct = Math.max(0, Math.min(100, +o.pct || 0)); amt = pct >= 100 ? bal : bal * BigInt(Math.round(pct * 100)) / 10000n; if (!(amt > 0n)) throw new Error('none held');
        est = await quoteSafe(r, side, r.route === 'four' || r.route === 'four_x' ? amt / 10n ** 9n * 10n ** 9n : amt); }
      const gp = await gpP; await nP;
      return { amt, bal, al, have, est, gp, pg, gw, t: Date.now() };
    })(); prepPut(ks[i], t0, p); return p; });
    const R = await Promise.allSettled(P), ok = R.filter(x => x.status === 'fulfilled').length;
    return ok ? { ok: true, ready: ok, of: M.length } : { err: String((R[0].reason && R[0].reason.message) || R[0].reason || 'failed') };
  }
  /* 3.42.6 (owner 1207, "prep 302, quote 455": a click while the hotkeys' 1.8 s refresh of its key was running waited 300 ms for it, then
     quoted anew): a refresh no longer hides the answer before it; the click takes the last ready one (up to 2.5 s old, as always) at once */
  function prepPut(k, t0, p) { const o = PREP.get(k), e = { t0, p, v: o && o.v && Date.now() - o.v.t < 2500 ? o.v : null }; PREP.set(k, e);
    p.then(x => { if (PREP.get(k) === e) e.v = x; }, () => { if (PREP.get(k) === e) PREP.delete(k); }); }
  async function prepTake(token, side, v, me) {   /* the ready trade, used once; an answer still on its way is waited for (it is nearer than a new one) */
    const k = pk(token, side, String(v), me), c = PREP.get(k); if (!c) return null; PREP.delete(k);
    if (c.v && Date.now() - c.v.t < 2500) return c.v;
    if (Date.now() - c.t0 > 2500) return null;
    const x = await Promise.race([c.p.catch(() => null), new Promise(z => setTimeout(() => z(null), 300))]);   /* 3.42.3: a prep still on its way after 300 ms is not waited for */
    return x && Date.now() - x.t < 2500 ? x : null;
  }

  /* 3.31.1 (owner 1201: "горячие клавиши тоже ускорь"): a hotkey has no hover, so it paid the whole quote at the press. While a BNB coin is
     open with hotkeys on, the panel asks every ~1.8 s for its four buy keys (and the four sells when you hold the coin) to be made ready.
     The quotes of all four go in ONE batch request to each of two nodes (the same two-node rule as quoteSafe: the higher one, a node
     missing or the two > 3 % apart -> the normal quoteSafe for that amount); gas, BNB, nonce once for all. ~5 requests a cycle. */
  async function batchAt(u, P) {
    const r = await fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(P.map((p, i) => ({ jsonrpc: '2.0', id: i, method: 'eth_call', params: p }))), signal: AbortSignal.timeout(2500) });
    const j = await r.json(), o = new Array(P.length).fill(null); if (Array.isArray(j)) for (const x of j) if (x && x.id != null && x.result && !x.error) o[x.id] = x.result; return o;
  }
  async function qParams(r, side, amt) {   /* the one eth_call that quotes this trade; null = this venue needs more than one call */
    if (r.route === 'infinity') return [{ to: infQ(r.key), data: E.call('quoteExactInputSingle((' + KEYT + ',bool,uint128,bytes))', [[r.key, side === 'buy', amt, '0x']]) }, 'latest'];
    if (r.route === 'openfour') { const data = E.call(OFSIG, [side === 'buy' ? r.paths.buy : r.paths.sell, ZERO, amt, 1n, BigInt(Math.floor(Date.now() / 1000) + 120)]);
      if (side === 'buy') return [{ from: OF.QF, to: OF.R, value: '0x' + amt.toString(16), data }, 'latest', { [OF.QF]: { balance: '0x' + (10n ** 24n).toString(16) } }];
      const sk = await ofAllowSlot(r.token, r.me).catch(() => null);
      return sk ? [{ from: r.me, to: OF.R, data }, 'latest', { [r.token]: { stateDiff: { [sk]: '0x' + amt.toString(16).padStart(64, '0') } } }] : [{ from: r.me, to: OF.R, data }, 'latest']; }
    if (r.route === 'four_x') return null;
    if (r.route === 'pancake_path') return pqParams(r, side, amt);   /* 3.42.7: the hotkeys' batch quotes a path too */
    const c = quoteCall(r, side, amt); return c ? c[1] : null;
  }
  const qParse = (r, side, res) => r.route === 'infinity' || r.route === 'openfour' || r.route === 'pancake_path' ? (typeof res === 'string' && res.length === 66 ? BigInt(res) : 0n) : quoteParse(r, side, res);
  async function quoteMany(r, side, amts) {
    const P = await Promise.all(amts.map(a => qParams(r, side, a)));
    if (P.some(p => !p)) return Promise.all(amts.map(a => quoteSafe(r, side, a).catch(() => 0n)));
    const [A, B] = await Promise.all([batchAt(READ[RI % READ.length], P).catch(() => []), batchAt(READ[(RI + 1) % READ.length], P).catch(() => [])]);
    return Promise.all(amts.map(async (a, i) => { const L = [A[i], B[i]].filter(Boolean).map(x => qParse(r, side, x)).filter(x => x > 0n);
      if (L.length < 2) return quoteSafe(r, side, a).catch(() => 0n);
      const hi = L[0] > L[1] ? L[0] : L[1], lo = L[0] > L[1] ? L[1] : L[0]; return hi - lo > hi * 3n / 100n ? quoteSafe(r, side, a).catch(() => 0n) : hi; }));
  }
  async function prepAll(o, me) {   /* {token, buys: [BNB], sells: [%], gwei, pg} -> the same ready trades prep() makes, all at once; me = one address or
       several (3.43.0: the ticked BNB wallets; the buy quotes and the gas price once for all, each wallet its BNB, nonce and own sells) */
    const M = (Array.isArray(me) ? me : [me]).filter(Boolean); if (!M.length) return { err: 'no wallet' };
    const r0 = await route(o.token); if (!ROUTES.includes(r0.route)) return { err: r0.why || 'no route' };
    const t0 = Date.now(), pg = +o.pg || 0, gw = +o.gwei || 0, four = r0.route === 'four' || r0.route === 'four_x', gP = gasPrice(gw, pg); gP.catch(() => {});
    const B = (o.buys || []).slice(0, 4).map(v => +v).filter(v => v > 0), S = (o.sells || []).slice(0, 4).map(v => +v).filter(v => v > 0 && v <= 100);
    const bA = B.map(v => BigInt(Math.round(v * 1e18))), bQ = B.length ? quoteMany(Object.assign({}, r0, { me: M[0] }), 'buy', bA) : Promise.resolve([]); bQ.catch(() => {});
    const L = [];
    for (const m of M) {
      const r = Object.assign({}, r0, { me: m }), base = Promise.all([gP, bnb(m), nonceRead(m).catch(() => null)]); base.catch(() => {});
      const sp = spenderOf(r), sP = S.length ? Promise.all([balanceOf(r.token, m), sp ? allowance(r.token, m, sp) : null]).then(async ([bal, al]) => {
        const amts = S.map(p => p >= 100 ? bal : bal * BigInt(Math.round(p * 100)) / 10000n), qa = amts.map(a => four ? a / 10n ** 9n * 10n ** 9n : a);
        const q = bal > 0n ? await quoteMany(r, 'sell', qa.map(a => a > 0n ? a : 1n)) : amts.map(() => 0n); return { bal, al, amts, q }; }) : null;
      if (sP) sP.catch(() => {});
      const put = (side, v, f) => { const k = pk(o.token, side, String(v), m), p = f(); prepPut(k, t0, p); return p; };
      L.push(...B.map((v, i) => put('buy', v, async () => { const [[gp, have], q] = await Promise.all([base, bQ]); if (!(q[i] > 0n)) throw new Error('no quote'); return { amt: bA[i], bal: null, al: null, have, est: q[i], gp, pg, gw, t: Date.now() }; })),
        ...S.map((v, i) => put('sell', v, async () => { const [[gp], s] = await Promise.all([base, sP]); if (!(s.amts[i] > 0n) || !(s.q[i] > 0n)) throw new Error('none held'); return { amt: s.amts[i], bal: s.bal, al: s.al, have: null, est: s.q[i], gp, pg, gw, t: Date.now() }; })));
    }
    const R = await Promise.allSettled(L); return { ok: true, ready: R.filter(x => x.status === 'fulfilled').length, of: L.length };
  }
  function prepDrop(token, me) { const p = low(token) + '|', e = '|' + low(me || ''); for (const k of [...PREP.keys()]) if (k.startsWith(p) && (!me || k.endsWith(e))) PREP.delete(k); }   /* 3.43.0: only this wallet's */
  let warmT = 0;
  /* 3.29.33 (owner 1126 "бнб покупки и продажи очень медленные"): the quote is asked of TWO nodes (security, 3.26.1) and the panel's
     polling kept only one of them warm: the other paid a new connection (350-900 ms) on every click. Every read node is kept warm too. */
  function warm() { if (Date.now() - warmT < 15000) return; warmT = Date.now();
    for (const u of [...SEND, ...FIRE]) fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}' }).catch(() => {});
    for (const u of READ) fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"jsonrpc":"2.0","id":1,"method":"eth_blockNumber","params":[]}' }).catch(() => {}); }
  /* 3.34.0: o.rt = the route to use (a stablecoin path, four_q) instead of the coin's own; o.wei = a buy's exact amount in (BNB or, with
     rt.base, the stablecoin); o.amt = a sell's exact amount of the token (else o.pct); o.chk(amt) -> the output the coin's BNB market
     gives for the same money: the trade's own quote must be >= 97 % of it or nothing is sent */
  async function trade(o, key, me) {
    const T0 = Date.now(), r = Object.assign({}, o.rt || await route(o.token));   /* 3.43.0: a copy: r.me below is this wallet's */
    if (!ROUTES.includes(r.route) && r.route !== 'four_q') throw new Error(r.why || 'no BNB market for this coin');
    const TM = { route: Date.now() - T0 }; let TL = Date.now(); const lap = k => { const n = Date.now(); TM[k] = n - TL; TL = n; };   /* 3.42.3: where the ms went, shown when the quote is slow */
    r.me = me;
    const slip = Math.max(0.1, Math.min(100, +o.slip || 15)) / 100, buy = o.side === 'buy', live = o.live !== false, inTok = buy && r.base ? low(r.base) : null, sp = buy && !inTok ? null : spenderOf(r);
    const pc = live && !o.rt ? await prepTake(o.token, buy ? 'buy' : 'sell', buy ? +o.bnb : +o.pct, me) : null; if (!o.rt) prepDrop(o.token, me); lap('prep');   /* 3.30.1 */
    const gpP = pc && pc.pg === (+o.pg || 0) && pc.gw === (+o.gwei || 0) ? Promise.resolve(pc.gp) : gasPrice(+o.gwei || 0, +o.pg || 0), haveP = buy ? (inTok ? balanceOf(inTok, me) : pc ? Promise.resolve(pc.have) : bnb(me)) : null, feeP = inTok ? bnb(me) : null, alP = sp && live ? (pc && pc.al != null ? Promise.resolve(pc.al) : allowance(inTok || r.token, me, sp)) : null, nP = live ? nonceOf(me) : null;
    for (const p of [gpP, haveP, feeP, alP, nP]) if (p) p.catch(() => {});
    let held = null, used = false;   /* held: a nonce taken and not sent yet (handed back when the trade stops); used: nP's nonce went out */
    try {
      let amt, sbal = null;
      if (buy) { amt = o.wei != null ? BigInt(o.wei) : BigInt(Math.round(+o.bnb * 1e18)); if (!(amt > 0n)) throw new Error('amount must be above 0'); }
      else { sbal = await balanceOf(r.token, me);
        if (o.amt != null) { amt = BigInt(o.amt); if (sbal < amt) throw new Error('not enough ' + (BST[low(r.token)] || r.sym || 'tokens') + ': ' + (Number(sbal) / 1e18).toFixed(2) + ', this needs ' + (Number(amt) / 1e18).toFixed(2)); }
        else { const pct = Math.max(0, Math.min(100, +o.pct || 0)); amt = pct >= 100 ? sbal : sbal * BigInt(Math.round(pct * 100)) / 10000n; }
        if (!(amt > 0n)) throw new Error('you hold none of this token'); lap('bal'); }
      const ready = pc && pc.amt === amt && (buy || pc.bal === sbal);   /* a sell: only when the balance is still the one it was made for */
      /* 3.37.1: ParaSwap really gave more on this side lately: its price for this exact trade is asked next to Strike's own quote */
      const pw = !o.rt && !r.base ? PSWS.get(low(r.token)) : null, sd = buy ? 'buy' : 'sell';
      const psP = live && pw && Date.now() - pw.t < 30000 && pw[sd] >= 1.005 ? pswPrice(low(r.token), sd, amt, r.dec || 18, me, 1500).catch(() => null) : null;   /* ParaSwap stuck = Strike's own route after 1.5 s */
      /* 3.32.3: a quote the venue refuses (SPL: a PancakeSwap V3 pool on the way is at its price limit = empty on that side) drops this
         coin's venue, so the next press looks it up again and goes around that pool */
      const qP = ready ? Promise.resolve(pc.est) : quoteSafe(r, o.side, !buy && gw9(r) ? amt / 10n ** 9n * 10n ** 9n : amt).catch(e => {
        const a = low(o.token); RC.delete(a); OFB.delete(a); MK.delete(a); const m = String(e.message || e);
        throw new Error(/\bSPL\b|execution reverted/.test(m) ? 'a pool on this coin\'s path is empty on that side right now (' + m.slice(0, 60) + '): nothing sent, the route is looked up again, press once more' : m); });
      const ckP = o.chk ? o.chk(amt).catch(() => null) : null;
      const [est, gp] = await Promise.all([qP, gpP]); lap(ready ? 'ready' : 'quote');
      if (!(est > 0n)) throw new Error('no quote for this trade: not sent');   /* HAKI minout_guard: never trade with no minimum */
      if (ckP) { const ref = await ckP; if (!(ref > 0n)) throw new Error('could not check this trade against the coin\'s BNB market: not sent, press once more');
        if (est * 1000n < ref * 970n) throw new Error('this way gives ' + (Number(est * 1000n / ref) / 10).toFixed(1) + ' % of what the BNB market gives for the same money: not sent, to keep your money'); }
      if (ckP) lap('check');
      let pmiss = null;
      if (psP) {   /* 3.37.1: ParaSwap when its call, simulated, REALLY gives >= 0.3 % more for this very trade (see pswTx / pswReal) */
        const pz = await psP;
        if (pz && pz.out * 1000n >= est * 1003n) {
          let ptx = null, g = 0, al = null, pmin = slip >= 1 ? 1n : pz.out * BigInt(Math.round((1 - slip) * 10000)) / 10000n; if (!(pmin > 0n)) pmin = 1n;
          try {
            ptx = await pswTx(sd, low(r.token), amt, pmin, pz, r.dec || 18, me);
            const [rl, a0] = await Promise.all([pswReal(sd, low(r.token), ptx, me, amt), buy ? null : allowance(r.token, me, AUG)]); al = a0;
            /* its extra gas (over ~200k of Strike's own trade) counts against it: a buy against the BNB in, a sell against the BNB out */
            g = rl.gas; const xb = BigInt(Math.max(0, g - 200000)) * gp * 10000n / (buy ? amt : est > 0n ? est : 1n);
            if (!(rl.out * 10000n >= est * (10030n + xb))) throw new Error('really gives ' + (Number(rl.out * 1000n / est) / 10).toFixed(1) + ' % of Strike\'s route (quoted ' + (Number(pz.out * 1000n / est) / 10).toFixed(1) + ' %, its extra gas ' + (Number(xb) / 100).toFixed(2) + ' %)');
            const gl = Math.max(250000, Math.ceil(g * 1.3));
            if (buy) { const have = await haveP; if (have < amt + gp * BigInt(gl)) throw new Error('not enough BNB for ParaSwap\'s gas'); }
            ptx.gas = gl; pz.real = rl.out;
          } catch (e) { ptx = null; pmiss = String(e.message || e).slice(0, 90); }
          if (ptx) {
            lap('paraswap'); const out = { route: 'paraswap', venue: 'ParaSwap: ' + pz.how, out: pz.real.toString(), quoted: pz.out.toString(), min: pmin.toString(), dec: r.dec, tq: Date.now() - T0, tm: TM, own: est.toString(), ownVenue: r.venue };
            let n = await nP; held = n;
            /* a sell lets Augustus take exactly this amount (never an open-ended approval to a third-party router), right before it */
            if (!buy && al < amt) { out.approve = await signSend({ to: r.token, value: 0n, data: E.call('approve(address,uint256)', [AUG, amt]), gk: 'approve' }, key, me, n, gp); held = null; used = true; n = await nonceOf(me); held = n; }
            try { Object.assign(out, await signSend(ptx, key, me, n, gp)); }
            catch (e) { if (!/nonce too low|nonce.{0,20}(low|used)|already been used/i.test(String(e.message))) throw e;
              NREAD.delete(me); NONCE.delete(me); held = null; n = await nonceOf(me); held = n; Object.assign(out, await signSend(ptx, key, me, n, gp)); }
            held = null; used = true; out.ready = !!pc;
            if (buy) preApprove(r, key, me, gp).catch(() => {});   /* Strike's own route ready for the sell, as after its own buys */
            return out;
          }
        }
      }
      if (psP) lap('paraswap');
      const min = slip >= 1 ? 1n : est * BigInt(Math.round((1 - slip) * 10000)) / 10000n;
      const tx = build(r, o.side, amt, min > 0n ? min : 1n, me);
      if (buy && inTok) { const [have, fb] = await Promise.all([haveP, feeP]), fee = gp * BigInt(GAS[tx.gk]);
        if (have < amt) throw new Error('not enough ' + (BST[inTok] || 'stablecoin') + ': ' + (Number(have) / 1e18).toFixed(2) + ', this needs ' + (Number(amt) / 1e18).toFixed(2));
        if (fb < fee) throw new Error('not enough BNB for the network fee: ' + (Number(fb) / 1e18).toFixed(5) + ', this needs about ' + (Number(fee) / 1e18).toFixed(5)); }
      else if (buy) { const have = await haveP; const need = amt + gp * BigInt(GAS[tx.gk]); if (have < need) throw new Error('not enough BNB: ' + (Number(have) / 1e18).toFixed(4) + ', this needs about ' + (Number(need) / 1e18).toFixed(4)); }
      if (!live) {
        const sim = await rpc('eth_estimateGas', [{ from: me, to: tx.to, value: '0x' + tx.value.toString(16), data: tx.data }]).then(g => ({ ok: true, gas: Number(BigInt(g)) }), e => ({ ok: false, err: String(e.message).slice(0, 160) }));
        return { sent: false, route: r.route, venue: r.venue, out: est.toString(), min: min.toString(), sim };
      }
      const out = { route: r.route, venue: r.venue, out: est.toString(), min: min.toString(), dec: r.dec, tq: Date.now() - T0, tm: TM };   /* 3.29.33: ms to the quote */
      if (pmiss) out.psw = 'ParaSwap not used: ' + pmiss;   /* 3.37.1 */
      let n = await nP; held = n;
      const atok = tx.ptok || r.token;   /* 3.34.0: a buy paid in a stablecoin approves that coin */
      if (tx.spender && (await alP) < tx.amt) {   /* first sell on this venue: approve, then the sell right behind it */
        out.approve = await signSend({ to: atok, value: 0n, data: E.call('approve(address,uint256)', [tx.spender, MAXU]), gk: 'approve' }, key, me, n, gp);
        held = null; used = true; n = await nonceOf(me); held = n;
      }
      if (tx.p2 && !(await infP2Ok(atok, me, tx.amt).catch(() => false))) {   /* 3.31.0 Infinity: Permit2 lets the router take the coin, once */
        out.approve2 = await signSend(P2APP(atok), key, me, n, gp); held = null; used = true; n = await nonceOf(me); held = n;
      }
      try { Object.assign(out, await signSend(tx, key, me, n, gp)); }
      catch (e) { if (!/nonce too low|nonce.{0,20}(low|used)|already been used/i.test(String(e.message))) throw e;   /* 3.30.1: a nonce read ahead went stale (a tx from elsewhere): once more with a fresh one */
        NREAD.delete(me); NONCE.delete(me); held = null; n = await nonceOf(me); held = n; Object.assign(out, await signSend(tx, key, me, n, gp)); }
      held = null; used = true; out.ready = !!pc;
      if (buy) preApprove(r, key, me, gp).catch(() => {});   /* so the first sell needs no approval */
      return out;
    } catch (e) { if (held != null) nonceBack(me, held); else if (nP && !used) { const k = await nP.catch(() => null); if (k != null) nonceBack(me, k); } throw e; }
  }
  /* ---------- 3.34.0 trading in USDT / USD1 (owner 1205: "trade in stablecoins for BNB and SOL", Axiom's switch next to Buy) ----------
     A buy spends that many dollars of the stablecoin, a sell pays out in it. Three ways, the shortest the coin allows:
     - PancakeSwap venues (V2, V2 via a token, V3, Infinity, a path): ONE transaction through the Infinity Universal Router: the stablecoin's
       own BNB pool in front of the coin's hops (or the path's own hop, when it already goes BNB -> USDT -> ...), Permit2 takes the stablecoin;
     - a four.meme coin on its curve quoted in this very stablecoin: ONE transaction, TokenManager2 takes the stablecoin (approved once);
     - the rest (four.meme / Flap curves in BNB, the router paths): TWO: the stablecoin -> BNB, then the BNB buy as always (a sell: the BNB
       sell as always, then that BNB -> the stablecoin). Every step keeps the guards of a BNB trade.
     Each one is checked against the coin's BNB market at the BNB price: < 97 % = nothing is sent. All three coins have 18 decimals here. */
  const BST = { '0x55d398326f99059ff775485246999027b3197955': 'USDT', '0x8d0d000ee44948fc98c9b98a4fa4921476f08b0d': 'USD1', '0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d': 'USDC' };   /* 3.38.0: + USDC (owner 1206, "like GMGN"); keep USDT first: stLeg's way round goes through the first other one */
  function coinHops(r) {   /* a PancakeSwap venue as hops BNB -> coin; null for the curves and router paths */
    const W = low(C.WBNB), a = low(r.token);
    if (r.route === 'pancake_path') return r.hops;
    if (r.route === 'pancake_v2') return [{ k: 'v2', i: W, o: a }];
    if (r.route === 'pancake_v2q') return [{ k: 'v2', i: W, o: low(r.quote) }, { k: 'v2', i: low(r.quote), o: a }];
    if (r.route === 'pancake_v3') return [{ k: 'v3', i: W, o: a, fee: r.fee }];
    if (r.route === 'infinity') return [{ k: 'inf', key: r.key, zfo: true, i: W, o: a }];   /* a native-BNB pool: BNB is currency0 */
    return null;
  }
  const SLEG = new Map();
  /* the stablecoin's best way to and from BNB (hops BNB -> base), kept 60 s: its own pools (V2 / V3, best by quote) or through the other
     stablecoin (USD1's V2 pair takes 0.25 %, USD1 -> USDT -> BNB on 0.01 % V3 pools ~0.02 %, measured 1205); 1 BNB must bring >= 97 % of
     the BNB price */
  async function stLeg(base) {
    const c = SLEG.get(base); if (c && Date.now() - c.t < 60000) return c.v;
    const W = low(C.WBNB), x = 10n ** 18n, via = Object.keys(BST).find(t => t !== base);
    const [px, B] = await Promise.all([bnbUsd().catch(() => null), hopsBest([{ i: W, o: base, x }, { i: W, o: via, x }], [])]);
    let best = B[0] ? { hops: [B[0].h], out: B[0].out } : null;
    if (B[1]) { const [B2] = await hopsBest([{ i: via, o: base, x: B[1].out }], []).catch(() => [null]); if (B2 && (!best || B2.out > best.out)) best = { hops: [B[1].h, B2.h], out: B2.out }; }
    if (!best || !(px > 0)) throw new Error('no ' + BST[base] + ' / BNB market found on PancakeSwap right now: not sent');
    const got = Number(best.out) / 1e18; if (got < px * 0.97) throw new Error('PancakeSwap gives $' + got.toFixed(0) + ' of ' + BST[base] + ' for 1 BNB (BNB is $' + px.toFixed(0) + '): not sent, to keep your money');
    const v = { hops: best.hops }; SLEG.set(base, { v, t: Date.now() }); return v;
  }
  async function legBnb(hash, me) {   /* the BNB a stablecoin -> BNB swap paid you: the router's WBNB unwrap in its receipt (else the wallet's move + gas) */
    const r = await rpc('eth_getTransactionReceipt', [hash], RCPT).catch(() => null), WD = '0x7fcf532c15f0a6db0bd6d0e038bea71d30d808c7d98cb3bf7268a95bf5081b65', ur = '0x' + low(INF.UR).slice(2).padStart(64, '0');
    let s = 0n; for (const l of (r && r.logs) || []) if (low(l.address) === low(C.WBNB) && l.topics && l.topics[0] === WD && low(l.topics[1]) === ur) s += BigInt(l.data);
    if (s > 0n) return s;
    const mv = await bnbMoved(hash, me).catch(() => null); return mv ? BigInt(mv.moved) + BigInt(mv.gas) : 0n;
  }
  async function stMoved(hash, me, base) {   /* the stablecoin a transaction moved for you: {in, out} in $ (its Transfer logs) */
    const r = await rpc('eth_getTransactionReceipt', [hash], RCPT).catch(() => null); if (!r) return null;
    const pad = '0x' + low(me).slice(2).padStart(64, '0'); let i = 0n, o = 0n;
    for (const l of r.logs || []) if (low(l.address) === low(base) && l.topics && l.topics[0] === TRT && l.topics.length >= 3) { const v = BigInt(l.data); if (low(l.topics[2]) === pad) i += v; if (low(l.topics[1]) === pad) o += v; }
    return { in: Number(i) / 1e18, out: Number(o) / 1e18, st: r.status === '0x1' ? 'confirmed' : 'failed' };
  }
  async function stRoute(r, base) {   /* the ONE-transaction route of this coin in this stablecoin, or null (two steps) */
    const sym = BST[base], W = low(C.WBNB);
    if (r.route === 'four_x' && low(r.quote) === base) return Object.assign({}, r, { route: 'four_q', venue: 'four.meme in ' + sym, base });
    const H = coinHops(r); if (!H) return null;
    const own = H.length > 1 && low(H[0].i) === W && low(H[0].o) === base, hops = own ? H.slice(1) : [...(await stLeg(base)).hops.slice().reverse().map(revHop), ...H];
    return { route: 'pancake_path', venue: r.venue + ' in ' + sym, hops, token: r.token, dec: r.dec, supply: r.supply, sym: r.sym, base };
  }
  async function tradeS(o, key, me) {   /* {side, token, usd (buy) | pct (sell), base, slip, gwei, pg, live} -> trade()'s answer + {base, sym, steps, px, ...} */
    const base = low(o.base), sym = BST[base]; if (!sym) throw new Error('unknown currency for this trade');
    const [rR, px] = await Promise.all([route(o.token), bnbUsd().catch(() => null)]), r = Object.assign({}, rR); if (!ROUTES.includes(r.route)) throw new Error(r.why || 'no BNB market for this coin');
    if (!(px > 0)) throw new Error('no BNB price right now: not sent, press once more');
    r.me = me;
    const buy = o.side === 'buy', wei = buy ? BigInt(Math.round(+o.usd * 1e6)) * 10n ** 12n : null, pW = BigInt(Math.round(px * 1e6)) * 10n ** 12n;
    if (buy && !(wei > 0n)) throw new Error('amount must be above 0');
    const com = { slip: o.slip, gwei: o.gwei, pg: o.pg, live: o.live }, tag = x => Object.assign(x, { base, sym, px });
    /* the coin's own BNB market for the same money: a buy's $ at the BNB price, a sell's BNB back at that price in $ */
    const chk = async amt => buy ? quote(r, 'buy', amt * 10n ** 18n / pW) : (await quote(r, 'sell', gw9(r) ? amt / 10n ** 9n * 10n ** 9n : amt)) * pW / 10n ** 18n;
    const rs = await stRoute(r, base);
    if (rs) return tag(Object.assign(await trade(Object.assign({}, com, { side: o.side, token: r.token, rt: rs, wei, pct: o.pct, chk }), key, me), { steps: 1 }));
    /* two steps: the stablecoin leg on its BNB pool, slippage at most 2 %, checked at the BNB price (>= 97 %) */
    const leg = await stLeg(base), rl = { route: 'pancake_path', venue: 'PancakeSwap ' + sym, hops: leg.hops, token: base, dec: 18, supply: 0n, sym };
    const sl = Math.min(+o.slip || 15, 2), toB = async amt => amt * 10n ** 18n / pW, toU = async amt => amt * pW / 10n ** 18n;
    if (buy) {
      const r1 = await trade(Object.assign({}, com, { side: 'sell', token: base, rt: rl, amt: wei, slip: sl, chk: toB }), key, me);
      if (r1.sent === false) return tag(Object.assign(r1, { steps: 2 }));   /* test mode: the first step only */
      const c1 = await waitRc(r1.hash, 30000);
      if (c1.st !== 'confirmed') throw new Error(sym + ' → BNB ' + (c1.st === 'failed' ? 'failed on chain' : 'not seen landed in 30 s (check BscScan)') + ': the coin was not bought');
      const got = await legBnb(r1.hash, me);
      if (!(got > 0n)) throw new Error(sym + ' → BNB landed but its BNB could not be read: the coin was not bought, the BNB is in your wallet');
      let r2; try { r2 = await trade(Object.assign({}, com, { side: 'buy', token: o.token, wei: got }), key, me); }
      catch (e) { throw new Error(sym + ' → BNB done (' + (Number(got) / 1e18).toFixed(4) + ' BNB is in your wallet), the buy failed: ' + String((e && e.message) || e)); }
      return tag(Object.assign(r2, { steps: 2, hash1: r1.hash, gas1: c1.gas, bnbIn: got.toString(), venue: r2.venue + ' (' + sym + ' → BNB first)' }));
    }
    const r1 = await trade(Object.assign({}, com, { side: 'sell', token: o.token, pct: o.pct }), key, me);
    if (r1.sent === false) return tag(Object.assign(r1, { steps: 2 }));
    const c1 = await waitRc(r1.hash, 30000);
    if (c1.st !== 'confirmed') { if (c1.st === 'failed') throw new Error('the sell failed on chain'); return Object.assign(r1, { px, warn: 'the sell is not seen landed in 30 s: its BNB stays BNB' }); }
    const mv = await bnbMoved(r1.hash, me).catch(() => null), q1 = BigInt(r1.out || 0); let got = mv ? BigInt(mv.moved) + BigInt(mv.gas) : 0n;
    if (q1 > 0n && got > q1 * 3n / 2n) got = q1;   /* something else moved the wallet in that block: no more than the sell's quote */
    /* the coin is sold whatever comes next: a failed second step is told, the sell is booked in BNB (no stablecoin fields) */
    if (!(got > 0n)) return Object.assign(r1, { px, landed: c1, warn: 'sold; its BNB could not be read, so it stays BNB' });
    try { const r2 = await trade(Object.assign({}, com, { side: 'buy', token: base, rt: rl, wei: got, slip: sl, chk: toU }), key, me);
      return tag(Object.assign(r2, { steps: 2, hash1: r1.hash, gas1: c1.gas, bnbOut: got.toString(), venue: r1.venue + ' (then BNB → ' + sym + ')' })); }
    catch (e) { return Object.assign(r1, { px, landed: c1, warn: 'sold for ' + (Number(got) / 1e18).toFixed(4) + ' BNB; BNB → ' + sym + ' failed (' + String((e && e.message) || e).slice(0, 120) + '): it stays BNB' }); }
  }
  /* 3.29.31: buys this wallet made on a coin that the panel never booked (3.14.0-3.29.30: the 'confirmed' reply carried a BigInt Chrome can
     not pass, so no buy was ever booked): the coin's Transfer logs to your address over the last ~4.5 h (publicnode: under 10,000 blocks a
     query), each one's transaction sent by your wallet with BNB = a buy of that much BNB. Sells are not rebuilt (their BNB comes back inside
     the call): when there was one, nothing is filled in. */
  async function buysOf(token, me) {
    const T = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', pad = '0x' + low(me).slice(2).padStart(64, '0'), U = ['https://bsc-rpc.publicnode.com'], hx = v => '0x' + v.toString(16);
    const top = parseInt(await rpc('eth_blockNumber', [], U), 16), ins = new Set(); let sells = 0;
    for (let k = 0; k < 4; k++) { const hi = top - k * 9000, lo = hi - 8999;
      const [a, b] = await Promise.all([rpc('eth_getLogs', [{ address: token, fromBlock: hx(lo), toBlock: hx(hi), topics: [T, null, pad] }], U), rpc('eth_getLogs', [{ address: token, fromBlock: hx(lo), toBlock: hx(hi), topics: [T, pad] }], U)]);
      for (const l of a || []) ins.add(l.transactionHash); sells += (b || []).length; }
    if (sells) return { sells, nb: 0, in: 0 };
    let bin = 0, nb = 0;
    for (const h of ins) { const t = await rpc('eth_getTransactionByHash', [h]).catch(() => null); if (t && low(t.from) === low(me) && BigInt(t.value || 0) > 0n) { bin += Number(BigInt(t.value)) / 1e18; nb++; } }
    return { in: bin, nb, sells: 0 };
  }
  /* 3.43.10 (owner 1210: Strike said Bought 0.751 BNB, +84.7 %; the host said 1.392 BNB, ~0 %: his first buy of the coin, $291 USDC worth
     ~0.64 BNB, went through the host's smart-wallet contract, sent by its relayer, so the panel never booked it). The coin's trades made
     from your wallets anywhere else: the coin's Transfer logs to / from each wallet in [from, to]; a transaction is skipped when the
     panel booked it (skip = its hashes) or, for a coin booked before 3.43.10 (mine), when your wallet sent it itself (those were the
     panel's). The rest: the addresses whose coin moved the other way (not your wallets, not the coin itself, not a burn) are the market;
     WBNB / USDT / USDC / USD1 that went into them (a buy) or came out of them (a sell) is the price; none = the BNB your wallet moved in
     that block; none either = valued by the panel at the price now. A move with no market (your own wallets, a gift) is not a trade. */
  async function outsideOf(token, mes, from, to, skip, own, mine) {
    const T = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', U = ['https://bsc-rpc.publicnode.com'], hx = v => '0x' + v.toString(16);
    const tk = low(token), OWN = new Set([...(own || []), ...mes].map(low)), SK = new Set([...(skip || [])].map(low)), DEAD = new Set(['0x0000000000000000000000000000000000000000', '0x000000000000000000000000000000000000dead']);
    const BASE = { [low(C.WBNB)]: 'bnb' }; for (const k of Object.keys(BST)) BASE[k] = 'usd';
    const hs = new Map();
    for (const me of mes) { const pad = '0x' + low(me).slice(2).padStart(64, '0');
      for (let hi = to; hi >= from; hi -= 9000) { const lo = Math.max(from, hi - 8999);
        const [a, b] = await Promise.all([rpc('eth_getLogs', [{ address: token, fromBlock: hx(lo), toBlock: hx(hi), topics: [T, null, pad] }], U), rpc('eth_getLogs', [{ address: token, fromBlock: hx(lo), toBlock: hx(hi), topics: [T, pad] }], U)]);
        for (const l of [...(a || []), ...(b || [])]) { const h = low(l.transactionHash); if (!SK.has(h) && !hs.has(h)) hs.set(h, { me: low(me), block: parseInt(l.blockNumber, 16) }); } } }
    const items = [];
    for (const [h, o] of hs) {
      const [tx, rc] = await Promise.all([rpc('eth_getTransactionByHash', [h], U), rpc('eth_getTransactionReceipt', [h], U)]).catch(() => [null, null]);
      if (!tx || !rc) { items.push({ hash: h, retry: true }); continue; }
      if (rc.status !== '0x1') { items.push({ hash: h, skip: 'failed' }); continue; }
      if (mine && OWN.has(low(tx.from))) { items.push({ hash: h, skip: 'yours' }); continue; }
      const D = new Map(), add = (m, k, v) => m.set(k, (m.get(k) || 0n) + v);
      for (const l of rc.logs) if (low(l.address) === tk && l.topics[0] === T && l.topics.length === 3) { const f = '0x' + l.topics[1].slice(26), t = '0x' + l.topics[2].slice(26), v = BigInt(l.data); add(D, f, -v); add(D, t, v); }
      const dW = D.get(o.me) || 0n; if (dW === 0n) { items.push({ hash: h, skip: 'no change' }); continue; }
      const buy = dW > 0n, mk = [...D].filter(([k, v]) => v !== 0n && (v > 0n) !== buy && !OWN.has(k) && k !== tk && !DEAD.has(k)).map(x => x[0]);
      if (!mk.length) { items.push({ hash: h, skip: 'transfer' }); continue; }
      const M = new Set(mk); let wb = 0n, us = 0n;
      for (const l of rc.logs) { const kind = BASE[low(l.address)]; if (!kind || l.topics[0] !== T || l.topics.length !== 3) continue;
        const f = '0x' + l.topics[1].slice(26), t = '0x' + l.topics[2].slice(26), v = BigInt(l.data), d = (M.has(t) ? v : 0n) - (M.has(f) ? v : 0n);
        if (kind === 'bnb') wb += d; else us += d; }
      if (!buy) { wb = -wb; us = -us; }
      let bnb = wb > 0n ? Number(wb) / 1e18 : 0, usd = us > 0n ? Number(us) / 1e18 : 0;
      if (!bnb && !usd) { const m = await bnbMoved(h, o.me).catch(() => null); const mv = m && m.moved != null ? Number(BigInt(m.moved)) / 1e18 : 0;
        if (buy && mv < 0) bnb = -mv; else if (!buy && mv > 0) bnb = mv; }
      items.push({ hash: h, side: buy ? 'buy' : 'sell', raw: (buy ? dW : -dW).toString(), bnb: bnb || null, usd: usd || null, block: o.block, by: low(tx.from) });
    }
    return { to, items };
  }
  /* ---- 3.29.34 Sell dust (owner 1126: "300+ coins of dust on BNB, they must be sold"). Most of it is tokenized stocks and big coins
     (Ondo stocks, DOGE, ASTER...) with no four.meme / Flap / WBNB pool, so it is sold through ParaSwap (api.paraswap.io, free, finds a
     pool on any BNB Chain exchange). The wallet's coin list comes from Moralis (free key in Settings): no free node lists an address's
     coins any more (checked 1126: 11 public nodes, BscScan / Etherscan paid for BNB Chain, Ankr needs a key).
     One coin at a time: ParaSwap price -> skipped if it brings less than twice its gas -> approve ParaSwap's Augustus (once per coin, waits
     for its block) -> the swap is simulated (eth_estimateGas) -> sent -> waits for its block. Signed only when ParaSwap's call goes to
     Augustus v6.2 itself, sends no BNB and names your wallet as the receiver. ---- */
  const AUG = '0x6a000f20005980200259b80c5102003040001068', NATIVE = '0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE', PSW = 'https://api.paraswap.io';
  async function holdings(me, key) {
    const out = []; let cursor = '';
    for (let i = 0; i < 30; i++) {
      const r = await fetch('https://deep-index.moralis.io/api/v2.2/wallets/' + me + '/tokens?chain=bsc&limit=100' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''), { headers: { 'X-API-Key': key, accept: 'application/json' } });
      const j = await r.json().catch(() => null);
      if (!r.ok || !j) throw new Error('Moralis: ' + String((j && (j.message || j.error)) || ('HTTP ' + r.status)).slice(0, 140));
      for (const t of j.result || []) { if (t.native_token || !/^0x[0-9a-fA-F]{40}$/.test(String(t.token_address || ''))) continue; let raw = 0n; try { raw = BigInt(t.balance || 0); } catch (_) {}
        if (raw > 0n) out.push({ token: low(t.token_address), sym: String(t.symbol || '').slice(0, 16), dec: +t.decimals || 18, raw: raw.toString(), usd: +t.usd_value || 0, spam: !!t.possible_spam }); }
      cursor = j.cursor || ''; if (!cursor) break;
    }
    return out;
  }
  async function waitRc(hash, ms = 25000) { for (const t0 = Date.now(); Date.now() - t0 < ms;) { await new Promise(z => setTimeout(z, 350)); const r = await receipt(hash).catch(() => null); if (r && r.st !== 'pending') return r; } return { st: 'pending' }; }
  async function dustSell(token, me, key, slipBps, maxBnb) {
    const t = low(token); if (!/^0x[0-9a-f]{40}$/.test(t)) return { skip: 'bad address' };
    const [raw, d0] = await Promise.all([balanceOf(t, me), rpc('eth_call', [{ to: t, data: E.call('decimals()', []) }, 'latest']).catch(() => null)]);
    if (!(raw > 0n)) return { skip: 'none left' };
    const dec = d0 ? Number(words(d0)[0] || 18n) : 18;
    const pr = await fetch(PSW + '/prices?srcToken=' + t + '&srcDecimals=' + dec + '&destToken=' + NATIVE + '&destDecimals=18&amount=' + raw + '&network=56&side=SELL&version=6.2&userAddress=' + me);
    const pj = await pr.json().catch(() => null), R = pj && pj.priceRoute;
    if (!R) return { skip: 'no market' + (pj && pj.error ? ' (' + String(pj.error).slice(0, 60) + ')' : '') };
    if (low(R.contractAddress) !== AUG || low(R.tokenTransferProxy) !== AUG) return { skip: 'ParaSwap named another contract: not used' };
    const out = BigInt(R.destAmount || 0), bnbOut = Number(out) / 1e18;
    if (maxBnb > 0 && bnbOut > maxBnb) return { skip: 'worth more than your dust limit', bnb: bnbOut };
    const [gp, al] = await Promise.all([gasPrice(0), allowance(t, me, AUG)]), need = al < raw;
    if (out < gp * (BigInt(R.gasCost || 300000) + (need ? 60000n : 0n)) * 2n) return { skip: 'worth less than the gas', bnb: bnbOut };
    const res = { bnb: bnbOut };
    if (need) { const n0 = await nonceOf(me); let a;
      try { a = await signSend({ to: t, value: 0n, data: E.call('approve(address,uint256)', [AUG, MAXU]), gk: 'approve' }, key, me, n0, gp); } catch (e) { nonceBack(me, n0); return { skip: 'approve not sent: ' + String(e.message).slice(0, 80) }; }
      const ar = await waitRc(a.hash); if (ar.st !== 'confirmed') return { skip: 'approve ' + ar.st, approve: a.hash }; res.approve = a.hash; }
    const bj = await (await fetch(PSW + '/transactions/56?ignoreChecks=true&ignoreGasEstimate=true', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ srcToken: t, srcDecimals: dec, destToken: NATIVE, destDecimals: 18, srcAmount: R.srcAmount, slippage: Math.max(50, Math.min(5000, slipBps)), priceRoute: R, userAddress: me, receiver: me }) })).json().catch(() => null);
    if (!bj || low(bj.to) !== AUG || BigInt(bj.value || 0) !== 0n || !String(bj.data || '').toLowerCase().includes(low(me).slice(2))) return Object.assign(res, { skip: 'ParaSwap built an unexpected call: not signed' });
    const g = await rpc('eth_estimateGas', [{ from: me, to: AUG, value: '0x0', data: bj.data }]).then(x => Number(BigInt(x)), e => ({ err: String(e.message).slice(0, 80) }));
    if (typeof g !== 'number') return Object.assign(res, { skip: 'the sell would fail (' + g.err + ')' });
    const n = await nonceOf(me); let s;
    try { s = await signSend({ to: AUG, value: 0n, data: bj.data, gas: Math.ceil(g * 1.3) }, key, me, n, gp); } catch (e) { nonceBack(me, n); return Object.assign(res, { skip: 'not sent: ' + String(e.message).slice(0, 80) }); }
    const sr = await waitRc(s.hash); return Object.assign(res, { hash: s.hash, st: sr.st, ok: sr.st === 'confirmed' });
  }
  /* ---------- 3.37.1 ParaSwap only when it REALLY gives more (owner 1206 "почини маршрут EVAA, чтобы был не хуже ParaSwap") ----------
     The 3.37.0 gate noted EVAA 0xaa03..28c1: ParaSwap QUOTED 112.5 % of Strike for a 0.05 BNB buy (lunarbase BNB -> USDT, then a small
     Uniswap v4 pool showing EVAA 18 % under the market). Its call, simulated: 0 EVAA came out (the pool keeps it; with any minimum Augustus
     reverts InsufficientReturnAmount); at 0.5 BNB 89 % of its own quote, under Strike's route. So a ParaSwap QUOTE is never trusted: only
     what its very call gives in a simulation of the current block (eth_simulateV1: the coin / BNB that reaches your wallet) is compared.
     ParaSwap answers in ~0.6 s (+0.3 s to build, +0.15 s to simulate): too slow for every press. While a coin is open its position poll
     looks every 8 s at your smallest and biggest buy keys and (held) half the coin: ParaSwap's quote beside Strike's own, and when the quote is >= 0.5 %
     better, its call simulated. A press on a side where ParaSwap REALLY gave >= 0.5 % more in the last 30 s builds ParaSwap's call for that
     exact trade next to Strike's own quote and simulates it; it is sent only when it really gives >= 0.3 % more than Strike's quote, else
     Strike's own route as before (no wait on the other coins). Signed only when it is Augustus v6.2's swapExactAmountIn of exactly this
     trade, word by word: your BNB / the coin in, the coin / BNB out, this amount, OUR minimum out (the preset's slippage under the quote:
     Augustus reverts below it), your wallet as the receiver, the BNB sent = a buy's amount (0 for a sell). A sell lets Augustus take
     exactly its amount, approved right before it (simulated with it): no open-ended approval to a third-party router is ever left. */
  const PSWS = new Map(), PSWT = new Map(), SWIN = '0xe3ead59e', MC3 = '0xca11bde05977b3631167028862be2a173976ca11';   /* coin -> {buy, sell: real ParaSwap / Strike, t}; coin -> last look */
  async function pswPrice(token, side, amt, dec, me, ms) {
    const [s, d] = side === 'buy' ? [NATIVE, token] : [token, NATIVE];
    const j = await (await fetch(PSW + '/prices?srcToken=' + s + '&srcDecimals=' + (side === 'buy' ? 18 : dec) + '&destToken=' + d + '&destDecimals=' + (side === 'buy' ? dec : 18) + '&amount=' + amt
      + '&side=SELL&network=56&version=6.2&includeContractMethods=swapExactAmountIn' + (me ? '&userAddress=' + me : ''), { signal: AbortSignal.timeout(ms || 2500) })).json();
    const R = j && j.priceRoute; if (!R || low(R.contractAddress) !== AUG || low(R.tokenTransferProxy) !== AUG || R.contractMethod !== 'swapExactAmountIn') return null;
    if (String(R.srcAmount) !== String(amt) || low(R.srcToken) !== low(s) || low(R.destToken) !== low(d)) return null;
    const out = BigInt(R.destAmount || 0); if (!(out > 0n)) return null;
    return { out, R, how: (R.bestRoute || []).map(b => (b.swaps || []).map(z => (z.swapExchanges || []).map(e => e.exchange).join('+')).join('>')).join(' | ') };
  }
  async function pswTx(side, token, amt, min, ps, dec, me) {   /* ParaSwap's call for this exact trade, checked word by word, else an error */
    const buy = side === 'buy', [s, d] = buy ? [NATIVE, token] : [token, NATIVE];
    const bj = await (await fetch(PSW + '/transactions/56?ignoreChecks=true&ignoreGasEstimate=true', { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(1500),
      body: JSON.stringify({ srcToken: s, srcDecimals: buy ? 18 : dec, destToken: d, destDecimals: buy ? dec : 18, srcAmount: amt.toString(), destAmount: min.toString(), priceRoute: ps.R, userAddress: me, receiver: me }) })).json();
    const data = String((bj && bj.data) || '').toLowerCase(), w = i => data.slice(10 + i * 64, 74 + i * 64), N = v => BigInt(v).toString(16).padStart(64, '0'), A = x => low(x).slice(2).padStart(64, '0');
    if (!bj || low(bj.to) !== AUG || data.slice(0, 10) !== SWIN) throw new Error('ParaSwap built another call');
    if (BigInt(bj.value || 0) !== (buy ? amt : 0n)) throw new Error('ParaSwap asked for other BNB');
    /* swapExactAmountIn(executor, (srcToken, destToken, fromAmount, toAmount = the minimum, quotedAmount, metadata, beneficiary), ...) */
    if (w(1) !== A(s) || w(2) !== A(d) || w(3) !== N(amt) || w(4) !== N(min) || w(7) !== A(me)) throw new Error('ParaSwap\'s call is not this trade');
    return { to: AUG, value: buy ? amt : 0n, data: bj.data };
  }
  async function pswReal(side, token, ptx, me, amt) {   /* what ParaSwap's call really gives you, simulated on the current block: {out, gas} */
    const buy = side === 'buy', bal = buy ? { from: me, to: token, data: E.call('balanceOf(address)', [me]) } : { from: me, to: MC3, data: E.call('getEthBalance(address)', [me]) };
    const calls = [bal]; if (!buy) calls.push({ from: me, to: token, data: E.call('approve(address,uint256)', [AUG, MAXU]) });
    const at = calls.length; calls.push({ from: me, to: AUG, value: '0x' + ptx.value.toString(16), data: ptx.data, gas: '0x2dc6c0' }, bal);
    const ov = buy ? { [me]: { balance: '0x' + (amt + 10n ** 18n).toString(16) } } : {};   /* a buy: the BNB it spends, whatever the wallet holds now */
    const res = await rpc('eth_simulateV1', [{ blockStateCalls: [{ stateOverrides: ov, calls }], validation: false }, 'latest']);
    const C = Array.isArray(res) && res[0] && res[0].calls; if (!C || C.length !== calls.length) throw new Error('no simulation');
    if (C[at].status !== '0x1') return { out: 0n, gas: 0 };
    const d = BigInt(C[at + 1].returnData) - BigInt(C[0].returnData);   /* a sell: BNB in (no gas is charged in this simulation) */
    return { out: d > 0n ? d : 0n, gas: parseInt(C[at].gasUsed, 16) || 0 };
  }
  async function pswLook(a, side, amt, d, own, me) {   /* ParaSwap's real output / Strike's quote for one trade, or null */
    if (!(own > 0n)) return null; const pz = await pswPrice(a, side, amt, d, me, 4000).catch(() => null); if (!pz) return null;
    if (pz.out * 1000n < own * 1005n) return Number(pz.out * 10000n / own) / 10000;   /* even its quote is not better: no need to simulate */
    const ptx = await pswTx(side, a, amt, 1n, pz, d, me).catch(() => null); if (!ptx) return null;
    const rl = await pswReal(side, a, ptx, me, amt).catch(() => null); return rl ? Number(rl.out * 10000n / own) / 10000 : null;
  }
  async function pswWatch(token, bnbAmts, held, me) {   /* the position poll, every 8 s per coin: does ParaSwap REALLY give more than Strike here? */
    const B = [...new Set((Array.isArray(bnbAmts) ? bnbAmts : [bnbAmts]).map(Number).filter(v => v > 0))].sort((p, q) => p - q), a = low(token);
    if (!B.length || !/^0x[0-9a-f]{40}$/.test(low(me)) || Date.now() - (PSWT.get(a) || 0) < 8000) return null; PSWT.set(a, Date.now());
    const r = await route(a); if (!ROUTES.includes(r.route)) return null;
    const d = r.dec || 18, o = { t: Date.now() }, X = (B.length > 1 ? [B[0], B[B.length - 1]] : B).map(v => BigInt(Math.round(v * 1e18)));   /* the smallest and the biggest key */
    const h0 = BigInt(held || 0) / 2n, h = gw9(r) ? h0 / 10n ** 9n * 10n ** 9n : h0, rq = Object.assign({}, r, { me });
    const look = (side, x) => quoteSafe(rq, side, x).catch(() => 0n).then(q => pswLook(a, side, x, d, q, me)).catch(() => null);
    const [bs, s] = await Promise.all([Promise.all(X.map(x => look('buy', x))), h > 0n ? look('sell', h) : null]);
    const bb = bs.filter(v => v != null); if (bb.length) o.buy = Math.max(...bb); if (s != null) o.sell = s;
    PSWS.set(a, o); if (PSWS.size > 50) PSWS.delete(PSWS.keys().next().value);
    return o;
  }

  /* ---------- 3.29.39 Bridge back (owner 1126 "сделай чтоб и с бнб можно было на сол"): BNB from your BSC wallet -> SOL on Solana ----------
     Relay (api.relay.link, the same provider as the SOL -> BNB bridge). Its quote is ONE call of Relay's depository on BNB Chain
     (0x4cd00e.., Relay's /chains: protocol v2 depository; not a proxy): depositNative(depositor = your wallet, id = the request), value = your
     amount, and Relay's solver pays the SOL on Solana within seconds (a failed fill refunds the depositor). The recipient is tied to the request
     off-chain, so the quote must name your Solana recipient, SOL on Solana and your wallet as the sender, and nothing is signed unless the
     call is exactly that deposit: Relay's depository, chain 56, your amount, your wallet as the depositor, the quote's own request id. */
  const RELAY = 'https://api.relay.link', RDEPO = '0x4cd00e387622c35bddb9b4c962c136462338bc31', SOLCH = 792703809, SOLNAT = '11111111111111111111111111111111';
  async function bridgeQuote(me, to, wei) {
    to = String(to || '').trim(); if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(to)) throw new Error('type a Solana address');
    if (!(wei >= 10n ** 15n)) throw new Error('at least 0.001 BNB');
    const r = await fetch(RELAY + '/quote', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ user: me, originChainId: 56,
      destinationChainId: SOLCH, originCurrency: ZERO, destinationCurrency: SOLNAT, recipient: to, tradeType: 'EXACT_INPUT', amount: wei.toString() }) });
    const j = await r.json().catch(() => null);
    if (!r.ok || !j || !Array.isArray(j.steps)) throw new Error('Relay: ' + String((j && (j.message || j.error)) || ('HTTP ' + r.status)).slice(0, 160));
    const d = j.details || {}, out = d.currencyOut || {}, cur = out.currency || {};
    if (low(d.sender) !== low(me) || d.recipient !== to || +cur.chainId !== SOLCH || cur.address !== SOLNAT) throw new Error('Relay answered for another recipient or coin: not used');
    const st = j.steps.filter(s => s.kind === 'transaction');
    if (j.steps.length !== 1 || st.length !== 1 || (st[0].items || []).length !== 1) throw new Error('Relay offered a route of ' + j.steps.length + ' steps: not used');
    /* the deposit's id is Relay's v2 order id; the order itself must pay only your recipient, in SOL on Solana, with no calls, and refund only
       your wallet (or your recipient) */
    const x = (st[0].items[0] || {}).data || {}, id = low(st[0].requestId || ''), v2 = (j.protocol || {}).v2 || {}, od = v2.orderData || {}, oid = low(v2.orderId || '');
    const o = od.output || {}, P = o.payments || [], I = od.inputs || [], R = (I[0] || {}).refunds || [], pay = (I[0] || {}).payment || {};
    let val = -1n, amt = -2n; try { val = BigInt(x.value || 0); amt = BigInt(pay.amount || 0); } catch (_) {}
    const ok = /^0x[0-9a-f]{64}$/.test(id) && /^0x[0-9a-f]{64}$/.test(oid) && low(x.to) === RDEPO && +x.chainId === 56 && val === wei
      && low(x.data) === '0x49290c1c' + low(me).slice(2).padStart(64, '0') + oid.slice(2)
      && low((v2.paymentDetails || {}).depository) === RDEPO && I.length === 1 && pay.chainId === 'bnb' && low(pay.currency) === ZERO && amt === wei
      && o.chainId === 'solana' && P.length === 1 && P[0].recipient === to && P[0].currency === SOLNAT && !(o.calls || []).length
      && R.length >= 1 && R.every(f => (f.chainId === 'bnb' && low(f.recipient) === low(me)) || (f.chainId === 'solana' && f.recipient === to));
    if (!ok) throw new Error('the Relay route is not the plain BNB deposit HAKI knows: not signed');
    return { id, tx: { to: RDEPO, value: wei, data: low(x.data) }, bnb: Number(wei) / 1e18, to, sol: +out.amountFormatted || 0, usd: +out.amountUsd || 0,
      impact: +((d.totalImpact || {}).percent) || 0, secs: +d.timeEstimate || 0, fee: (+((j.fees || {}).relayer || {}).amount || 0) / 1e18 };
  }
  async function bridgeSend(q, key, me) {
    const [gp, g] = await Promise.all([gasPrice(0), rpc('eth_estimateGas', [{ from: me, to: q.tx.to, value: '0x' + q.tx.value.toString(16), data: q.tx.data }])]);
    const n = await nonceOf(me); let s;
    try { s = await signSend({ to: q.tx.to, value: q.tx.value, data: q.tx.data, gas: Math.ceil(Number(BigInt(g)) * 1.3) }, key, me, n, gp); } catch (e) { nonceBack(me, n); throw e; }
    const rc = await waitRc(s.hash, 15000); return { hash: s.hash, st: rc.st };
  }
  async function preApprove(r, key, me, gp) {
    const spender = spenderOf(r); if (!spender) return;
    await new Promise(s => setTimeout(s, 4000));
    if ((await allowance(r.token, me, spender)) <= MAXU / 2n) { const n = await nonceOf(me);
      try { await signSend({ to: r.token, value: 0n, data: E.call('approve(address,uint256)', [spender, MAXU]), gk: 'approve' }, key, me, n, gp); } catch (e) { nonceBack(me, n); return; } }
    if ((r.route === 'infinity' || r.route === 'pancake_path') && !(await infP2Ok(r.token, me, 1n << 128n).catch(() => true))) { const n = await nonceOf(me);   /* 3.31.0, 3.32.0 */
      try { await signSend(P2APP(r.token), key, me, n, gp); } catch (e) { nonceBack(me, n); } }
  }
  const RCPT = [READ[0], READ[3], READ[1], READ[2]];   /* 3.30.1: publicnode sees a block ~370 ms before bnbchain / defibit (measured 1201) */
  /* 3.31.3 (owner 1201, 纳尼 0x6c7b..7777: Strike -4 % / -$2.23 while GMGN +3 %; chain: 0.1 BNB in, 0.10407 back): a sell was booked at the
     quote made BEFORE it was sent (ready on hover / hotkey up to 2.5 s; the coin rose 8 % meanwhile), not at what came back. What really
     moved = the wallet's BNB after the trade's block minus before it (its gas already inside); publicnode keeps that state (the others
     answer 'missing trie node' after ~128 blocks), the others are asked next. */
  async function bnbMoved(hash, me) {
    const r = await rpc('eth_getTransactionReceipt', [hash], RCPT).catch(() => null); if (!r) return null; const b = parseInt(r.blockNumber, 16), hx = v => '0x' + v.toString(16);
    const [a1, a0] = await Promise.all([rpc('eth_getBalance', [me, hx(b)], RCPT), rpc('eth_getBalance', [me, hx(b - 1)], RCPT)]);
    return { moved: (BigInt(a1) - BigInt(a0)).toString(), gas: (BigInt(r.gasUsed) * BigInt(r.effectiveGasPrice || 0)).toString(), block: b };
  }
  async function receipt(hash) { const r = await rpc('eth_getTransactionReceipt', [hash], RCPT).catch(e => { if (/archive/i.test(String(e.message))) return null; throw e; });   /* publicnode answers a not-yet-mined hash with an 'Archive requests' error = still pending */
    return r ? { st: r.status === '0x1' ? 'confirmed' : 'failed', block: parseInt(r.blockNumber, 16), gas: Number(BigInt(r.gasUsed) * BigInt(r.effectiveGasPrice || 0)) / 1e18 } : { st: 'pending' }; }   /* 3.29.31: gas in BNB as a number (a BigInt can not travel to the page: the panel never heard 'confirmed') */

  /* ---------- the position: tokens held, their BNB value now (a small sell quote scaled up: the price, not the price impact), market cap ---------- */
  const BU = { v: null, t: 0 }, PXL = new Map();   /* 3.31.6: token -> last price read {px, t} */
  async function bnbUsd() {   /* $ per BNB: PancakeSwap V2 WBNB -> USDT (18 decimals on BNB Chain), kept 60 s */
    if (BU.v && Date.now() - BU.t < 60000) return BU.v;
    const w = words(await rpc('eth_call', [{ to: C.V2R, data: E.call('getAmountsOut(uint256,address[])', [10n ** 18n, [C.WBNB, '0x55d398326f99059fF775485246999027B3197955']]) }, 'latest']));
    const v = Number(w[w.length - 1] || 0n) / 1e18; if (v > 1 && v < 100000) { BU.v = v; BU.t = Date.now(); } return BU.v;
  }
  async function position(token, me) {
    /* 3.29.37 (owner 1126 "pnl долго обновляется, не переходит в доллары"): a four.meme / Flap coin was valued at the price inside the
       venue lookup, which is kept 20 s, so the PnL moved every 20 s; its price is now read fresh on every poll (one call, beside the
       balance). The BNB price in $ (PancakeSwap WBNB -> USDT, kept 60 s) goes back too, so a click on the PnL shows dollars. */
    warm();
    /* 3.42.5: the coin's venue not known yet (its first lookup, ~5 s on a roundabout market): the tokens held, the BNB balance (bg) and the
       last price seen (up to 10 min) come back at once, marked partial; the panel shows the value as soon as the venue answers */
    const a0 = low(token), rP = route(token); rP.catch(() => {});
    const r0 = await Promise.race([rP, new Promise(z => setTimeout(() => z(null), 350))]);
    if (!r0) {
      const [raw, R, usd] = await Promise.all([balanceOf(a0, me), batch([ec(a0, E.call('decimals()', [])), ec(a0, E.call('totalSupply()', [])), ec(a0, E.call('symbol()', []))]), bnbUsd().catch(() => null)]);
      const dec = R[0] ? Number(words(R[0])[0]) : 18, sup = R[1] ? words(R[1])[0] : 0n; let sym = '';
      try { const w = String(R[2] || ''); if (w.length > 130) { const n = Number(BigInt('0x' + w.slice(66, 130))); sym = new TextDecoder().decode(E.hexToBytes('0x' + w.slice(130, 130 + n * 2))); } } catch (_) {}
      const pl = PXL.get(a0), px = pl && Date.now() - pl.t < 600000 ? pl.px : 0, ui = Number(raw) / 10 ** dec;
      return { token: a0, route: '', venue: '', sym, dec, raw: raw.toString(), ui, value_bnb: ui * px, mc_bnb: px * Number(sup) / 10 ** dec, price: px, usd, partial: true };
    }
    const r = Object.assign({}, r0); r.me = me;
    const fpx = r.route === 'four' ? rpc('eth_call', [{ to: C.HELPER, data: E.call('getTokenInfo(address)', [r.token]) }, 'latest']).then(h => { const w = words(h); return w.length >= 12 && w[1] !== 0n ? Number(w[3]) / 1e18 : 0; }).catch(() => 0)
      : r.route === 'flap' ? rpc('eth_call', [{ to: C.FLAP, data: E.call('getTokenV5(address)', [r.token]) }, 'latest']).then(h => { const w = words(h); return w.length >= 11 ? Number(w[3]) / 1e18 : 0; }).catch(() => 0) : Promise.resolve(0);
    const [raw, fresh, usd] = await Promise.all([balanceOf(r.token, me), fpx, bnbUsd().catch(() => null)]);
    let px = fresh || 0;   /* BNB per whole token */
    /* 3.31.6 (owner 1201, ミルミ 0x6af3..7777 quoted in EWJB: PnL -100 %, Holding 0 with 9.69M held): one failed read of the router's
       price (a throw) skipped the second way too, and the price became 0. Each way is tried on its own now; when none answers, the last
       price read for this coin (up to 90 s old) is kept */
    if (r.route === 'openfour') try { const probe = 10n ** 15n, got = await ofQuote(r, 'buy', probe, me); if (got > 0n) px = 0.001 / (Number(got) / 10 ** r.dec); } catch (_) {}
    try {
      if (!px && (r.route === 'four' || r.route === 'flap')) px = r.price || 0;
      if (!px && ROUTES.includes(r.route)) { const unit = 10n ** BigInt(r.dec), probe = raw > 0n ? raw / 50n || raw : unit; const out = await quote(r, 'sell', r.route === 'four' || r.route === 'four_x' ? probe / 10n ** 9n * 10n ** 9n || 10n ** 9n : probe); px = Number(out) / 1e18 / (Number(probe) / 10 ** r.dec); }
    } catch (_) {}
    const pl = PXL.get(r.token); if (px > 0 && isFinite(px)) PXL.set(r.token, { px, t: Date.now() }); else if (pl && Date.now() - pl.t < 90000) px = pl.px;
    const ui = Number(raw) / 10 ** r.dec;
    return { token: r.token, route: r.route, venue: r.venue, why: r.why, sym: r.sym, dec: r.dec, raw: raw.toString(), ui, value_bnb: ui * px, mc_bnb: px * Number(r.supply) / 10 ** r.dec, price: px, usd };
  }

  /* ---------- 3.43.0 (owner 1208 "несколько bnb кошельков как на солане"): several BNB wallets ---------- */
  const LRAW = new Map(), LBNB = new Map();   /* token|wallet -> {v, t}, wallet -> {v, t}: the last balance read, kept 60 s when a read fails (no flash of a smaller holding) */
  async function balMany(token, M) {   /* one batch: the coin held by each address (null = unknown) */
    const t = low(token), R = M.length ? await batch(M.map(m => ec(t, E.call('balanceOf(address)', [m])))).catch(() => M.map(() => null)) : [];
    return M.map((m, i) => { const k = t + '|' + low(m), x = R[i]; if (typeof x === 'string' && x.length >= 66) { const v = words(x)[0] || 0n; LRAW.set(k, { v, t: Date.now() }); return v; }
      const l = LRAW.get(k); return l && Date.now() - l.t < 60000 ? l.v : null; });
  }
  async function bnbMany(M) {   /* one batch: the BNB of each address in wei (null = unknown) */
    const R = M.length ? await batch(M.map(m => ['eth_getBalance', [m, 'latest']])).catch(() => M.map(() => null)) : [];
    return M.map((m, i) => { const x = R[i]; if (typeof x === 'string' && /^0x[0-9a-f]+$/i.test(x)) { const v = BigInt(x); LBNB.set(low(m), { v, t: Date.now() }); return v; }
      const l = LBNB.get(low(m)); return l && Date.now() - l.t < 60000 ? l.v : null; });
  }
  /* 3.43.2: the BNB / coin of each address from the panel's last read when it is under `age` ms old (a split buy does not wait at the click) */
  async function bnbKnown(M, age) { const t = Date.now(), C = M.map(m => LBNB.get(low(m))); return C.every(x => x && t - x.t < age) ? C.map(x => x.v) : bnbMany(M); }
  async function balKnown(token, M, age) { const t = Date.now(), C = M.map(m => LRAW.get(low(token) + '|' + low(m))); return C.every(x => x && t - x.t < age) ? C.map(x => x.v) : balMany(token, M); }
  async function positionMany(token, mes) {   /* the coin held by all the ticked wallets, valued at the one price position() reads for the first */
    const M = (mes || []).filter(Boolean); if (M.length < 2) return position(token, M[0]);
    const [p, O] = await Promise.all([position(token, M[0]), balMany(token, M.slice(1))]);
    const r0 = BigInt(p.raw || '0'); LRAW.set(low(token) + '|' + low(M[0]), { v: r0, t: Date.now() });
    const raws = [r0, ...O.map(v => v == null ? 0n : v)], tot = raws.reduce((x, v) => x + v, 0n), ui = Number(tot) / 10 ** (p.dec || 18);
    return Object.assign(p, { raw: tot.toString(), ui, value_bnb: ui * (p.price || 0), raws: raws.map(String), miss: O.filter(v => v == null).length });
  }
  const META = new Map();
  async function meta(token) {   /* {dec, sym} of a coin, kept */
    const t = low(token), c = META.get(t); if (c) return c;
    const R = await batch([ec(t, E.call('decimals()', [])), ec(t, E.call('symbol()', []))]); let sym = '';
    try { const w = String(R[1] || ''); if (w.length > 130) { const n = Number(BigInt('0x' + w.slice(66, 130))); sym = new TextDecoder().decode(E.hexToBytes('0x' + w.slice(130, 130 + n * 2))); } } catch (_) {}
    const x = { dec: R[0] ? Number(words(R[0])[0]) : 18, sym: sym.slice(0, 16) }; if (R[0]) META.set(t, x); return x;
  }
  const gasNow = () => gasPrice(0, 0);
  /* Split / Consolidate between your own BNB wallets. A coin is first tried at your address by TokProbe (extension/pathq/TokProbe.sol, never
     deployed: an eth_call state override puts its code at your address for that one read): it sends the amount and says what the receiver
     really got. A coin that blocks transfers (four.meme before it lists), takes a tax on them or can not be checked is not moved. */
  const TPC = '0x608060405234801561001057600080fd5b50600036606082808061002385826103bd565b925092509250600080846001600160a01b03166370a082318560405160240161005b91906001600160a01b0391909116815260200190565b6040516020818303038152906040529060e01b6020820180516001600160e01b03838183161783525050505060405161009491906103f9565b600060405180830381855afa9150503d80600081146100cf576040519150601f19603f3d011682016040523d82523d6000602084013e6100d4565b606091505b50915091508115806100e7575060208151105b1561012457600080604051602001610109929190918252602082015260400190565b60405160208183030381529060405295505050505050610396565b604080516001600160a01b038681166024830152604480830187905283518084039091018152606490920183526020820180516001600160e01b031663a9059cbb60e01b179052915160009283929089169161018091906103f9565b6000604051808303816000865af19150503d80600081146101bd576040519150601f19603f3d011682016040523d82523d6000602084013e6101c2565b606091505b50915091508115806101f2575060208151101580156101f25750808060200190518101906101f09190610428565b155b1561023157600080604051602001610214929190918252602082015260400190565b604051602081830303815290604052975050505050505050610396565b604080516001600160a01b0388811660248084019190915283518084039091018152604490920183526020820180516001600160e01b03166370a0823160e01b17905291516000928392908b169161028991906103f9565b600060405180830381855afa9150503d80600081146102c4576040519150601f19603f3d011682016040523d82523d6000602084013e6102c9565b606091505b50915091508115806102dc575060208151105b1561031d576000806040516020016102fe929190918252602082015260400190565b6040516020818303038152906040529950505050505050505050610396565b6000858060200190518101906103339190610428565b905060008280602001905181019061034b9190610428565b9050600182821161035d576000610367565b6103678383610441565b6040805160208101939093528201526060016040516020818303038152906040529b5050505050505050505050505b915050805190602001f35b80356001600160a01b03811681146103b857600080fd5b919050565b6000806000606084860312156103d257600080fd5b6103db846103a1565b92506103e9602085016103a1565b9150604084013590509250925092565b6000825160005b8181101561041a5760208186018101518583015201610400565b506000920191825250919050565b60006020828403121561043a57600080fd5b5051919050565b8181038181111561046257634e487b7160e01b600052601160045260246000fd5b9291505056fea2646970667358221220e60be094bb268a8c266f5f64a1cf9e3b9d11db07e24c62db27878353cd5e1bb364736f6c63430008180033';
  async function tokProbe(token, me, to, raw) {
    const res = await rpc('eth_call', [{ to: me, data: '0x' + E.call('f(address,address,uint256)', [low(token), low(to), raw]).slice(10) }, 'latest', { [me]: { code: TPC } }]).catch(() => null);
    const w = words(res); if (w.length < 2 || w[0] !== 1n) return { ok: false };
    return { ok: true, got: w[1] };
  }
  async function xfer(o, key, me) {   /* {to, wei | all} BNB, or {token, to, raw}; -> {hash, st, wei?} once it is in a block (25 s) */
    const to = low(o.to); if (!/^0x[0-9a-f]{40}$/.test(to) || to === low(me)) throw new Error('bad receiver');
    const gp = await gasPrice(0, 0); let tx, wei = null;
    const allW = async () => BigInt(await rpc('eth_getBalance', [me, 'pending']).catch(() => rpc('eth_getBalance', [me, 'latest']))) - 21000n * gp;   /* 3.43.6 */
    if (o.token) {
      const raw = BigInt(o.raw); if (!(raw > 0n)) throw new Error('nothing to move');
      const pr = await tokProbe(o.token, me, to, raw); if (!pr.ok) throw new Error('this coin can not be moved now (it blocks transfers or could not be checked): not sent');
      if (pr.got * 1000n < raw * 999n) throw new Error('this coin takes ' + (Number((raw - pr.got) * 10000n / raw) / 100) + ' % on every transfer: not sent');
      const data = E.call('transfer(address,uint256)', [to, raw]), g = await rpc('eth_estimateGas', [{ from: me, to: low(o.token), data }]).catch(e => { throw new Error('this coin can not be moved now (' + String(e.message || e).slice(0, 60) + ')'); });
      tx = { to: low(o.token), value: 0n, data, gas: Math.ceil(Number(BigInt(g)) * 1.3) };
    } else {
      /* 3.43.6 (owner 1209: BNB Consolidate "0/1 transfers landed" right after the coin was moved): "all" read the balance at 'latest' from one
         node, a block behind = the coin transfer's fee not taken off yet = value + fee over the balance. Now 'pending', and once more on that refusal */
      wei = o.all ? await allW() : BigInt(o.wei); if (!(wei > 0n)) throw new Error('too little BNB to move');
      tx = { to, value: wei, data: '0x', gas: 21000 };
    }
    const n = await nonceOf(me); let s; try { s = await signSend(tx, key, me, n, gp); } catch (e) {
      if (!(o.all && /insufficient funds|gas \* price|exceeds balance/i.test(String(e && e.message)))) { nonceBack(me, n); throw e; }
      await new Promise(z => setTimeout(z, 1500)); wei = await allW(); if (!(wei > 0n)) { nonceBack(me, n); throw new Error('too little BNB to move'); }
      tx = Object.assign({}, tx, { value: wei }); try { s = await signSend(tx, key, me, n, gp); } catch (e2) { nonceBack(me, n); throw e2; }
    }
    const rc = await waitRc(s.hash); return { hash: s.hash, st: rc.st, wei: wei != null ? wei.toString() : null };
  }
  return { balMany, bnbMany, bnbKnown, balKnown, positionMany, meta, gasNow, tokProbe, xfer, PQ, pqParams, pswWatch, pswPrice, pswTx, PSWS, AUG, C, GAS, ROUTES, BST, rpc, batch, route, quote, quoteCall, quoteParse, quoteSafe, build, trade, tradeS, stRoute, stMoved, coinHops, stLeg, pathQuote, pathBuild, prep, prepAll, receipt, bnbMoved, position, balanceOf, bnb, sendRaw, allowance, buysOf, outsideOf, holdings, dustSell, ofPaths, ofQuote, OF, bnbUsd, bridgeQuote, bridgeSend };
})();
if (typeof module !== 'undefined') module.exports = BSC;
