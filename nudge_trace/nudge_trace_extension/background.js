importScripts("nt_shared.js", "history_core.js", "eventlog.js", "bg_extras.js", "finance_core.js", "timetrack.js"); // v1.1: shared constants, local log, consent/live/badge helpers

chrome.action.onClicked.addListener(async (tab) => {
  if (!tab.id || tab.url.startsWith("chrome://") || tab.url.startsWith("chrome-extension://")) {
    return;
  }
  try {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      // v1.1: until the current terms are accepted only the consent card is injected, so scanning stays disabled.
      files: (await ntConsentOk()) ? NT_PANEL_FILES : NT_CONSENT_FILES
    });
  } catch (err) {
    console.error("Nudge Trace failed to inject script:", err);
  }
});
