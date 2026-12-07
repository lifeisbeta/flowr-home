// Pure mapping between Flowr and HomeKit, kept apart so it can be unit tested.
export const INTENSITIES = ['low', 'medium', 'high', 'max'];

// HomeKit RotationSpeed 0-100 <-> Flowr intensity. 0 means "off" in HomeKit.
export function intensityToSpeed(intensity) {
  const i = INTENSITIES.indexOf(intensity);
  return i < 0 ? 50 : (i + 1) * 25;
}
export function speedToIntensity(speed) {
  const s = Math.max(1, Math.min(100, Number(speed) || 0));
  return INTENSITIES[Math.min(3, Math.ceil(s / 25) - 1)];
}

// CurrentAirPurifierState: 0 inactive, 1 idle, 2 purifying.
export function currentState(d) {
  if (!d.enabled || d.away || !d.online) return 0;
  return d.heating ? 2 : 1;
}

export function tileName(d) {
  return (d.scent || d.name || 'Flowr').slice(0, 64);
}

export function fillPercent(d) {
  return Math.max(0, Math.min(100, Math.round((Number(d.fill) || 0) * 100)));
}
