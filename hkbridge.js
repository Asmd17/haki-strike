/* 3.29.40 (owner 1126: "там callout тоже добавь туда для пампфана"): HAKI's own site (hakitrade.com) has HAKI Strike's panel; its Callout box
   posts to pump.fun through this extension, because a web page can not use your pump.fun login and HAKI Strike can (the same requests as on
   Axiom). Only two things pass, nothing else: "is this coin ready for a callout" and "post / update this text". The page asks with
   window.postMessage({hkStrike: op, id, a}) and gets {hkStrikeRe: id, r} back. The worker allows only these two ops from this site. */
(() => {
  if (window.__hkBridge) return; window.__hkBridge = 1;
  const OPS = new Set(['ping', 'calloutCheck', 'callout']);
  addEventListener('message', e => {
    if (e.source !== window || e.origin !== location.origin) return;
    const d = e.data; if (!d || typeof d.hkStrike !== 'string' || !OPS.has(d.hkStrike) || !(d.id > 0)) return;
    const a = d.a || {}, coin = String(a.a || '');
    const back = r => window.postMessage({ hkStrikeRe: d.id, r }, location.origin);
    if (d.hkStrike === 'ping') { back({ ok: 1, v: chrome.runtime.getManifest().version }); return; }   /* is HAKI Strike here (answered at once, the worker is not asked) */
    if (!/^0x[0-9a-fA-F]{40}$/.test(coin)) { back({ err: 'not a BNB Chain coin address' }); return; }
    const arg = d.hkStrike === 'callout' ? { a: coin, text: String(a.text || '').slice(0, 2000), update: !!a.update } : { a: coin };
    try { chrome.runtime.sendMessage({ op: d.hkStrike, arg, site: 1 }, r => back(r || { err: (chrome.runtime.lastError || {}).message || 'no answer' })); }
    catch (_) { back({ err: 'HAKI Strike was updated: reload this page' }); }
  });
})();
