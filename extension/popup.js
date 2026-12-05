/**
 * EyeControl Extension Popup Script
 */

document.addEventListener('DOMContentLoaded', () => {
  const dwellSelect = document.getElementById('dwell-duration-select');
  const navModeSelect = document.getElementById('nav-mode-select');
  const gridSizeSelect = document.getElementById('grid-size-select');
  const anchor = document.getElementById('anchor-check');
  const rate = document.getElementById('scroll-rate');
  const delay = document.getElementById('scroll-delay');
  const closeOnReturn = document.getElementById('return-close-check');
  const gesture = document.getElementById('return-gesture');
  const debugCheck = document.getElementById('debug-mode-check');
  const snapCheck = document.getElementById('magnetic-snap-check');
  const soundCheck = document.getElementById('sound-feedback-check');

  const bridgeStatus = document.getElementById('bridge-status');
  const hzVal = document.getElementById('hz-val');
  const activeTabVal = document.getElementById('active-tab-val');

  // Load current settings & status from background worker
  chrome.runtime.sendMessage({ type: 'GET_STATUS' }, (res) => {
    if (res && res.settings) {
      if (dwellSelect) dwellSelect.value = String(res.settings.dwellTimeMs || 900);
      if (navModeSelect) navModeSelect.value = res.settings.navigationMode || 'manual';
      gridSizeSelect.value = res.settings.adaptiveGrid ? 'adaptive' :
        res.settings.gridCols === 3 && res.settings.gridRows === 2 ? '3x2' : String(res.settings.gridCols || 3);
      anchor.checked = !!res.settings.gridAnchor;
      closeOnReturn.checked = !!res.settings.closeExternalOnReturn;
      gesture.value = res.settings.returnGesture || 'off';
      rate.value = res.settings.scrollPixelsPerSecond || 115;
      delay.value = res.settings.scrollThresholdMs || 650;
      if (debugCheck) debugCheck.checked = !!res.settings.debugMode;
      if (snapCheck) snapCheck.checked = res.settings.magneticSnap !== false;
      if (soundCheck) soundCheck.checked = res.settings.soundFeedback !== false;
    }
    if (bridgeStatus) {
      bridgeStatus.textContent = res && res.hasGazeData ? 'Streaming Gaze' : 'Awaiting EyeControl';
      bridgeStatus.style.color = res && res.hasGazeData ? '#16A34A' : '#D97706';
    }
    if (hzVal) {
      hzVal.textContent = `${res?.gazeFrequencyHz || 0} Hz`;
    }
    if (activeTabVal && res?.activeTabUrl) {
      try {
        const u = new URL(res.activeTabUrl);
        activeTabVal.textContent = u.hostname;
      } catch {
        activeTabVal.textContent = res.activeTabUrl;
      }
    }
  });

  const saveSettings = () => {
    const payload = {
      dwellTimeMs: Number(dwellSelect.value),
      navigationMode: navModeSelect.value,
      gridCols: Number(gridSizeSelect.value) || 3,
      gridRows: Number(gridSizeSelect.value) || 2,
      adaptiveGrid: gridSizeSelect.value === 'adaptive',
      gridAnchor: anchor.checked,
      closeExternalOnReturn: closeOnReturn.checked,
      returnGesture: gesture.value,
      scrollPixelsPerSecond: Math.max(40,Math.min(260,Number(rate.value)||115)),
      scrollThresholdMs: Math.max(350,Math.min(1500,Number(delay.value)||650)),
      debugMode: debugCheck.checked,
      magneticSnap: snapCheck.checked,
      soundFeedback: soundCheck.checked,
    };
    chrome.runtime.sendMessage({ type: 'UPDATE_SETTINGS', payload });
  };

  dwellSelect?.addEventListener('change', saveSettings);
  navModeSelect?.addEventListener('change', saveSettings);
  gridSizeSelect?.addEventListener('change', saveSettings);
  for (const element of [anchor, rate, delay, closeOnReturn, gesture]) element.addEventListener('change', saveSettings);
  debugCheck?.addEventListener('change', saveSettings);
  snapCheck?.addEventListener('change', saveSettings);
  soundCheck?.addEventListener('change', saveSettings);
});
