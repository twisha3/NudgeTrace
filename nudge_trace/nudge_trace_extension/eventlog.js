/* Nudge Trace - local event log (IndexedDB). Used by the service worker (importScripts) and report.html.
 * PRIVACY: stores only what the schema below lists. No URLs, no page text (unless the user opted in to
 * short snippets), no personal or payment data. Nothing here ever leaves the device.
 *
 * scans    { scan_id, ts, domain, mode: "manual"|"live", risk_pct, risk_level, n_findings, ext_version }
 * findings { id (auto), scan_id, ts, domain, mode, rule_id, pattern, severity, confidence, score, ext_version, text? }
 *   domain  = hostname without "www." (not eTLD+1: no public-suffix list is bundled; see plan, limitations)
 *   text    = present only if the user switched on "include short text snippets" (<= 90 chars)
 */
(function (g) {
  "use strict";
  const DB_NAME = "nudge_trace_log", DB_VER = 1;

  function open() {
    return new Promise((resolve, reject) => {
      const r = indexedDB.open(DB_NAME, DB_VER);
      r.onupgradeneeded = () => {
        const db = r.result;
        const s = db.createObjectStore("scans", { keyPath: "scan_id" });
        s.createIndex("ts", "ts"); s.createIndex("domain", "domain");
        const f = db.createObjectStore("findings", { keyPath: "id", autoIncrement: true });
        f.createIndex("scan_id", "scan_id"); f.createIndex("ts", "ts"); f.createIndex("domain", "domain");
      };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  }
  function done(tx) { return new Promise((res, rej) => { tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error); }); }
  function all(store) { return new Promise((res, rej) => { const q = store.getAll(); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); }); }

  const Log = {
    async addScan(scan, findings) {
      const db = await open();
      const tx = db.transaction(["scans", "findings"], "readwrite");
      tx.objectStore("scans").put(scan);
      const fs = tx.objectStore("findings");
      (findings || []).forEach(f => fs.add(Object.assign({ scan_id: scan.scan_id, ts: scan.ts, domain: scan.domain, mode: scan.mode, ext_version: scan.ext_version }, f)));
      await done(tx); db.close();
    },
    async getAll() {
      const db = await open();
      const tx = db.transaction(["scans", "findings"], "readonly");
      const out = { scans: await all(tx.objectStore("scans")), findings: await all(tx.objectStore("findings")) };
      db.close(); return out;
    },
    async count() { const a = await this.getAll(); return { scans: a.scans.length, findings: a.findings.length }; },
    async clearAll() {
      const db = await open();
      const tx = db.transaction(["scans", "findings"], "readwrite");
      tx.objectStore("scans").clear(); tx.objectStore("findings").clear();
      await done(tx); db.close();
    },
    // Retention: drop anything older than maxAgeDays, and keep at most maxScans newest scans.
    async prune(maxAgeDays, maxScans) {
      maxAgeDays = maxAgeDays || 365; maxScans = maxScans || 20000;
      const a = await this.getAll();
      const cutoff = Date.now() - maxAgeDays * 86400000;
      let keep = a.scans.filter(s => s.ts >= cutoff).sort((x, y) => y.ts - x.ts).slice(0, maxScans);
      const keepIds = new Set(keep.map(s => s.scan_id));
      const db = await open();
      const tx = db.transaction(["scans", "findings"], "readwrite");
      a.scans.forEach(s => { if (!keepIds.has(s.scan_id)) tx.objectStore("scans").delete(s.scan_id); });
      a.findings.forEach(f => { if (!keepIds.has(f.scan_id)) tx.objectStore("findings").delete(f.id); });
      await done(tx); db.close();
    }
  };
  g.NTLog = Log;
})(typeof self !== "undefined" ? self : window);
