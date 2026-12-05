globalThis.eyeControlAcceptsGaze = (payload, now, previousTimestamp) => {
  if (!payload || ![payload.x, payload.y, payload.timestamp].every(Number.isFinite)) return false;
  if (payload.timestamp <= previousTimestamp || now - payload.timestamp > 300 || payload.timestamp - now > 100) return false;
  const confidence = payload.confidence;
  return typeof confidence === 'number'
    ? Number.isFinite(confidence) && confidence >= 0.65
    : confidence?.isReliable === true && !confidence.isBlinking && !confidence.isFaceLost &&
      !confidence.isOutOfBounds && !confidence.isPoseExtreme;
};

globalThis.eyeControlReturnGesture = function () {
  let lastOpen = -Infinity, closedAt = null, lastClosed = -Infinity, count = 0, lastCompletion = -Infinity;
  const reset = () => {
    lastOpen = -Infinity; closedAt = null; lastClosed = -Infinity; count = 0; lastCompletion = -Infinity;
  };
  return {
    reset,
    update(mode, state, now) {
      if ((mode !== 'five' && mode !== 'long') || state === 'invalid') { reset(); return {}; }
      if (now-lastCompletion > 1000 && closedAt === null) count = 0;
      if (state === 'closed') {
        if (closedAt === null && now-lastOpen <= 200) closedAt = now;
        else if (closedAt !== null && now-lastClosed > 220) reset();
        lastClosed = now;
        return {suppress:true};
      }
      lastOpen = now;
      if (closedAt !== null) {
        const duration = now-closedAt;
        const observed = now-lastClosed <= 220 && duration <= 1900;
        closedAt = null;
        if (mode === 'long' && observed && duration >= 1100) { reset(); return {returnHome:true}; }
        if (mode === 'five') {
          count = observed && duration >= 320 ? count+1 : 0;
          lastCompletion = now;
          if (count >= 5) { reset(); return {returnHome:true}; }
        }
      }
      return count ? {suppress:true,count} : {};
    },
  };
};
