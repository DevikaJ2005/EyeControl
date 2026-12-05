/**
 * EyeControl Background Service Worker (Manifest V3)
 * Bridges gaze tracking coordinates, grid settings, and scrolling commands
 * to active content scripts on YouTube, India Today, etc.
 */

let latestGazeData = null;
let lastGazeTime = 0;
let gazeFrequencyHz = 0;
let frameCount = 0;
let lastFpsUpdateTime = performance.now();
let owner = null;
let ownershipRevision = 0;
let gazeSource = null;
const workerSession = crypto.randomUUID();
const localOwnership = new Map();

function isEyeControlPage(url) {
  try {
    const page = new URL(url);
    return page.protocol === 'http:' && page.hostname === 'localhost' && ['5173', '5174'].includes(page.port);
  } catch { return false; }
}

const targetHosts = chrome.runtime.getManifest().content_scripts
  .flatMap(script=>script.js.includes('content.js') ? script.matches : [])
  .map(pattern=>pattern.split('/')[2].replace(/^\*\./,''));
function isSupportedTarget(url) {
  try {
    const {protocol,hostname} = new URL(url);
    return (protocol === 'http:' || protocol === 'https:') &&
      targetHosts.some(host=>hostname === host || hostname.endsWith('.'+host));
  } catch { return false; }
}

function revokeOwnership() {
  ownershipRevision++;
  if (owner !== null) chrome.tabs.sendMessage(owner, {type:'GAZE_CONTROL_REVOKED'}).catch(()=>{});
  owner = null;
}

function notifyLocal(tabId, allowed) {
  if (!tabId || localOwnership.get(tabId) === allowed) return;
  localOwnership.set(tabId, allowed);
  chrome.tabs.sendMessage(tabId,{type:'EYECONTROL_LOCAL_OWNERSHIP',allowed}).catch(()=>{
    if (localOwnership.get(tabId) === allowed) localOwnership.delete(tabId);
  });
}

function refreshLocal(tabId) {
  const revision = ownershipRevision;
  chrome.windows.getLastFocused({populate:true}).then(win=>{
    const tab = win.tabs?.find(item=>item.id===tabId);
    if (revision === ownershipRevision && (localOwnership.has(tabId) || isEyeControlPage(tab?.url))) {
      notifyLocal(tabId, !!win.focused && !!tab?.active && isEyeControlPage(tab.url));
    }
  }).catch(()=>{if(localOwnership.has(tabId)) notifyLocal(tabId,false);});
}

chrome.tabs.onActivated.addListener(({tabId}) => {
  revokeOwnership();
  for (const source of localOwnership.keys()) if (source !== tabId) notifyLocal(source,false);
  if (gazeSource?.tabId && gazeSource.tabId !== tabId) notifyLocal(gazeSource.tabId,false);
  refreshLocal(tabId);
});
chrome.windows.onFocusChanged.addListener(()=>{
  revokeOwnership();
  for (const source of localOwnership.keys()) {
    notifyLocal(source,false);
    refreshLocal(source);
  }
});
chrome.tabs.onRemoved.addListener(tabId=>{
  localOwnership.delete(tabId);
  if (owner===tabId || gazeSource?.tabId===tabId) revokeOwnership();
  if (gazeSource?.tabId===tabId) gazeSource=null;
});

function acceptGaze(message, sender) {
  const tab = sender.tab;
  const payload = message.payload;
  if (!tab?.id || !isEyeControlPage(sender.url) || sender.frameId > 0 ||
      !Number.isFinite(payload?.timestamp) || Math.abs(Date.now()-payload.timestamp) > 300 ||
      typeof payload.controlSession !== 'string') return false;
  const changedSource = gazeSource && (gazeSource.tabId !== tab.id || gazeSource.session !== payload.controlSession);
  if (changedSource && !tab.active && Date.now()-gazeSource.timestamp < 500) return false;
  if (changedSource) revokeOwnership();
  if (!changedSource && gazeSource && payload.timestamp <= gazeSource.timestamp) return false;
  gazeSource = {tabId:tab.id, session:payload.controlSession, timestamp:payload.timestamp};
  recordGazeUpdate(payload);
  relayGazeToActiveTab(payload, tab.id);
  return true;
}

let settings = {
  dwellTimeMs: 1000,
  gracePeriodMs: 450,
  navigationMode: 'manual',
  gridRows: 3,
  gridCols: 3,
  debugMode: false,
  scrollPixelsPerSecond: 115,
  scrollThresholdMs: 650,
  magneticSnap: true,
  soundFeedback: true,
  highlightElements: true,
  isPaused: false,
};
const settingsReady = chrome.storage.local.get('eyecontrol_settings').then(({eyecontrol_settings})=>{
  if (eyecontrol_settings) settings = {...settings,...eyecontrol_settings};
}).catch(()=>{});

// Calculate gaze stream update frequency
function recordGazeUpdate(payload) {
  latestGazeData = payload;
  frameCount++;
  const now = performance.now();
  const elapsed = now - lastFpsUpdateTime;
  if (elapsed >= 1000) {
    gazeFrequencyHz = Math.round((frameCount * 1000) / elapsed);
    frameCount = 0;
    lastFpsUpdateTime = now;
  }
}

// 1. External messages from localhost:5173 / localhost:5174
chrome.runtime.onMessageExternal.addListener((message, sender, sendResponse) => {
  if (message.type === 'EYECONTROL_GAZE_UPDATE') {
    sendResponse({ status: acceptGaze(message,sender) ? 'relayed' : 'ignored', hz: gazeFrequencyHz });
    return true;
  }

  if (message.type === 'EYECONTROL_PING') {
    sendResponse({ status: 'connected', version: '1.1.0', settings, hz: gazeFrequencyHz });
    return true;
  }

  if (message.type === 'EYECONTROL_SETTINGS_SYNC') {
    if (message.payload) {
      settings = { ...settings, ...message.payload };
      broadcastSettings();
    }
    sendResponse({ status: 'settings_updated', settings });
    return true;
  }
});

// 2. Internal messages (from bridge_injector.js, popup, sidepanel, content.js)
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === 'EYECONTROL_REQUEST_LOCAL_OWNERSHIP' && isEyeControlPage(sender.url) && sender.tab?.id) {
    localOwnership.delete(sender.tab.id);
    refreshLocal(sender.tab.id);
    return;
  }
  if (message.type === 'EYECONTROL_GAZE_UPDATE') {
    sendResponse({ status: acceptGaze(message,sender) ? 'relayed' : 'ignored', hz: gazeFrequencyHz });
    return true;
  }

  if (message.type === 'GET_STATUS') {
    settingsReady.then(()=>chrome.tabs.query({ active: true, currentWindow: true })).then(tabs => {
      const activeTabUrl = tabs && tabs[0] ? tabs[0].url : 'Unknown';
      sendResponse({
        hasGazeData: latestGazeData !== null,
        latestGazeData,
        gazeFrequencyHz,
        settings,
        activeTabUrl,
      });
    });
    return true;
  }

  if (message.type === 'RETURN_TO_EYECONTROL' && sender.tab?.id === owner && gazeSource) {
    const sourceId = gazeSource.tabId;
    const externalId = sender.tab.id;
    (async () => {
      try {
        const source = await chrome.tabs.get(sourceId);
        if (!isEyeControlPage(source.url) || !Number.isInteger(source.windowId) || sourceId === externalId) throw Error();
        revokeOwnership();
        await chrome.windows.update(source.windowId, {focused:true});
        await chrome.tabs.update(source.id, {active:true});
        if (settings.closeExternalOnReturn === true) await chrome.tabs.remove(externalId);
        sendResponse({returned:true});
      } catch { sendResponse({returned:false}); }
    })();
    return true;
  }

  if (message.type === 'UPDATE_SETTINGS' || message.type === 'EYECONTROL_SETTINGS_SYNC') {
    settingsReady.then(()=>{
      if (message.payload) {
        settings = { ...settings, ...message.payload };
        chrome.storage.local.set({ eyecontrol_settings: settings });
        broadcastSettings();
      }
      sendResponse({ success: true, settings });
    });
    return true;
  }
});

// Relay gaze data to active tab
function relayGazeToActiveTab(gazePayload, sourceId) {
  const revision = ownershipRevision;
  chrome.windows.getLastFocused({populate:true}).then(win => {
    const tab = win.focused && win.tabs?.find(item=>item.active);
    if (revision !== ownershipRevision || gazeSource?.tabId !== sourceId ||
        gazePayload.controlSession !== gazeSource.session || Date.now()-gazePayload.timestamp > 300) return;
    notifyLocal(sourceId,tab?.id === sourceId);
    if (tab?.id && tab.id !== sourceId && isSupportedTarget(tab.url)) {
      if (owner !== null && owner !== tab.id) revokeOwnership();
      owner = tab.id;
      chrome.tabs.sendMessage(tab.id, {
        type: 'GAZE_POINT_UPDATE',
        payload: gazePayload,
        ownership: `${workerSession}:${ownershipRevision}`,
        hz: gazeFrequencyHz,
        settings: settings,
      }).catch(() => {
        // Active tab may not have content script (e.g. chrome://)
      });
    }
  }).catch(()=>{});
}

function broadcastSettings() {
  chrome.tabs.query({}, (tabs) => {
    tabs.forEach((tab) => {
      if (tab.id) {
        chrome.tabs.sendMessage(tab.id, {
          type: 'SETTINGS_CHANGED',
          settings,
        }).catch(() => {});
      }
    });
  });
}
