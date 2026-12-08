/* Nudge Trace - time spent per website (service worker; loaded by background.js via importScripts, after finance_core.js).
 *
 * OPT-IN: runs only when ALL of these are true: the terms are accepted, "Track time spent on each website" is switched on in Settings
 * (or in the report), and the browser's optional "tabs" permission has been granted (it is what lets the worker see the active tab's address).
 * WHAT IS STORED: the website name (host without "www.") and milliseconds per calendar day. Never the page address, title or content.
 * WHAT COUNTS: the active tab of the focused browser window, while the computer is not idle (2 min) or locked. Private windows are skipped.
 * HOW: one function, ntTimeTick(), closes the segment that was running (at most MAX_GAP_MS) and opens a new one for whatever is active now.
 * It runs on every tab/window/idle event and once a minute from an alarm, so a service-worker restart or a sleeping laptop cannot inflate the time.
 */
"use strict";

const NT_TIME_ALARM = "nt-time-tick";
let ntTimeQueue = Promise.resolve();
function ntTimeLock(fn) { const r = ntTimeQueue.then(fn, fn); ntTimeQueue = r.catch(() => {}); return r; }

async function ntTimeEnabled() {
  try {
    const st = (await chrome.storage.local.get(NT.KEYS.settings))[NT.KEYS.settings] || {};
    if (st.trackTime !== true || !(await ntConsentOk())) return false;
    return await chrome.permissions.contains({ permissions: ["tabs"] });
  } catch (e) { return false; }
}
async function ntTimeCurrent() {   // website name of what the user is looking at right now, or ""
  try {
    const w = await chrome.windows.getLastFocused({ populate: true });
    if (!w || !w.focused || w.incognito || (w.type && w.type !== "normal")) return "";
    if (chrome.idle && chrome.idle.queryState) { const s = await chrome.idle.queryState(120); if (s !== "active") return ""; }
    const t = (w.tabs || []).find(x => x.active);
    return t && t.url ? NTFinance.domainOfUrl(t.url) : "";
  } catch (e) { return ""; }
}
async function ntTimeLoad(uid) { return NTFinance.normaliseTime((await chrome.storage.local.get(NTFinance.keyFor(NT.KEYS.time, uid)))[NTFinance.keyFor(NT.KEYS.time, uid)]); }

function ntTimeTick() {
  return ntTimeLock(async () => {
    const now = Date.now();
    const act = (await chrome.storage.local.get(NT.KEYS.timeActive))[NT.KEYS.timeActive];
    if (act && act.domain && act.since <= now) {       // close the running segment
      const store = await ntTimeLoad(null);
      NTFinance.addTime(store, act.domain, now - act.since, now);
      await chrome.storage.local.set({ [NTFinance.keyFor(NT.KEYS.time, null)]: store });
    }
    const cur = (await ntTimeEnabled()) ? await ntTimeCurrent() : "";
    if (cur) await chrome.storage.local.set({ [NT.KEYS.timeActive]: { domain: cur, since: now } });
    else await chrome.storage.local.remove(NT.KEYS.timeActive);
  }).catch(() => {});
}
async function ntTimePrune() {
  const g = await chrome.storage.local.get(null), now = Date.now(), out = {};
  Object.keys(g).forEach(k => { if (k === NT.KEYS.time || k.indexOf(NT.KEYS.time + ":") === 0) out[k] = NTFinance.pruneTime(NTFinance.normaliseTime(g[k]), now, NT.RETENTION_DAYS); });
  if (Object.keys(out).length) await chrome.storage.local.set(out);
}
async function ntTimeClear() {   // "Clear history": drops all time data on this device and stops the running segment
  const g = await chrome.storage.local.get(null);
  const keys = Object.keys(g).filter(k => k === NT.KEYS.time || k.indexOf(NT.KEYS.time + ":") === 0);
  await chrome.storage.local.remove(keys.concat([NT.KEYS.timeActive]));
}

// Listeners are registered at top level (required for a service worker). Every one funnels into ntTimeTick().
try { chrome.tabs.onActivated.addListener(() => ntTimeTick()); } catch (e) {}
try { chrome.tabs.onRemoved.addListener(() => ntTimeTick()); } catch (e) {}
try { chrome.tabs.onUpdated.addListener((id, info) => { if (info.url || info.status === "complete") ntTimeTick(); }); } catch (e) {}
try { chrome.windows.onFocusChanged.addListener(() => ntTimeTick()); } catch (e) {}
try { if (chrome.idle) { chrome.idle.setDetectionInterval(120); chrome.idle.onStateChanged.addListener(() => ntTimeTick()); } } catch (e) {}
try { chrome.alarms.onAlarm.addListener(a => { if (a && a.name === NT_TIME_ALARM) ntTimeTick(); }); } catch (e) {}
try {   // switching tracking on/off or granting the permission takes effect immediately
  chrome.storage.onChanged.addListener((ch, area) => { if (area === "local" && ch[NT.KEYS.settings]) ntTimeTick(); });
  chrome.permissions.onAdded.addListener(() => ntTimeTick());
  chrome.permissions.onRemoved.addListener(() => ntTimeTick());
} catch (e) {}
function ntTimeSetupAlarm() {   // create only if missing: re-creating on every worker wake-up would keep pushing the alarm back
  try { chrome.alarms.get(NT_TIME_ALARM, a => { if (!a) chrome.alarms.create(NT_TIME_ALARM, { periodInMinutes: 1 }); }); } catch (e) {}
}
ntTimeSetupAlarm();
try { chrome.runtime.onInstalled.addListener(() => { ntTimeSetupAlarm(); ntTimeTick(); }); chrome.runtime.onStartup.addListener(() => { ntTimeSetupAlarm(); ntTimeTick(); }); } catch (e) {}
