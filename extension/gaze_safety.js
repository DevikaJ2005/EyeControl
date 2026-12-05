globalThis.eyeControlAcceptsGaze = (payload, now, previousTimestamp) => {
  if (!payload || ![payload.x, payload.y, payload.timestamp].every(Number.isFinite)) return false;
  if (payload.timestamp <= previousTimestamp || now - payload.timestamp > 300 || payload.timestamp - now > 100) return false;
  const confidence = payload.confidence;
  return typeof confidence === 'number'
    ? Number.isFinite(confidence) && confidence >= 0.65
    : confidence?.isReliable === true && !confidence.isBlinking && !confidence.isFaceLost &&
      !confidence.isOutOfBounds && !confidence.isPoseExtreme;
};
