/** DriverMemory phone pilot. No network access, vehicle commands, or risk scoring. */
export const SCHEMA = 'drivermemory.phone-trip/1';
export const CONSENT_VERSION = '2026-09-09';
export const MAX_SAMPLES = 10000;
const finite = x => typeof x === 'number' && Number.isFinite(x);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const modes = ['human', 'driver_assist', 'ads', 'unknown'];
const goodFix = s => finite(s.speed_mps) && s.speed_mps >= 0 && s.speed_mps <= 85 && finite(s.accuracy_m) && s.accuracy_m >= 0 && s.accuracy_m <= 20;
const percentile = (values, p) => {
  if (!values.length) return null;
  const a = [...values].sort((x, y) => x - y);
  return Number(a[Math.min(a.length - 1, Math.floor(p * (a.length - 1)))].toFixed(3));
};

export function validateTrip(t) {
  if (!t || t.schema !== SCHEMA || !uuid.test(t.trip_id || '')) throw new Error('Unsupported trip format or invalid trip ID.');
  if (!['driver', 'passenger', 'unconfirmed'].includes(t.role) || !modes.includes(t.driving_mode)) throw new Error('Invalid driver attribution.');
  if (typeof t.demo !== 'boolean') throw new Error('An explicit demo flag is required.');
  if (!t.consent || t.consent.telemetry !== true || t.consent.version !== CONSENT_VERSION) throw new Error('An explicit, supported telemetry consent receipt is required.');
  if (!Array.isArray(t.samples) || t.samples.length > MAX_SAMPLES) throw new Error('Trip sample limit exceeded.');
  if (!finite(t.started_at_ms) || !finite(t.ended_at_ms) || t.started_at_ms < 0 || t.ended_at_ms < t.started_at_ms || t.ended_at_ms - t.started_at_ms > 14400000) throw new Error('Invalid trip time range (maximum four hours).');
  let last = -1;
  for (const s of t.samples) {
    if (!s || !finite(s.t_ms) || s.t_ms <= last || s.t_ms < t.started_at_ms || s.t_ms > t.ended_at_ms) throw new Error('Samples must have unique, ordered timestamps within the trip.');
    last = s.t_ms;
    for (const [key, max] of [['speed_mps', 85], ['accuracy_m', 10000], ['heading_deg', 359.999999]]) {
      if (s[key] != null && (!finite(s[key]) || s[key] < 0 || s[key] > max)) throw new Error(`Invalid ${key}.`);
    }
    for (const [key, max] of [['accel_phone_mps2', 200], ['gyro_phone_rad_s', 100]]) {
      if (s[key] != null && !['x', 'y', 'z'].every(axis => finite(s[key][axis]) && Math.abs(s[key][axis]) <= max)) throw new Error(`Invalid ${key}.`);
    }
  }
  return t;
}

export function newTrip(id, time, mode = 'human') {
  if (!uuid.test(id) || !finite(time) || time < 0 || !modes.includes(mode)) throw new Error('Invalid new-trip arguments.');
  return { schema: SCHEMA, trip_id: id, demo: false, role: 'driver', driving_mode: mode,
    started_at_ms: time, ended_at_ms: time, consent: { telemetry: true, version: CONSENT_VERSION },
    samples: [], annotations: [], interruption: null };
}

/** Movement indicates only a POSSIBLE trip. A stationary fix does not prove parking. */
export class MotionGate {
  constructor() { this.movingSince = null; this.stillSince = null; this.candidate = false; this.lastTime = -1; }
  motion(time, accelerationMagnitude, rotationMagnitude) {
    if (finite(time) && ((finite(accelerationMagnitude) && accelerationMagnitude > 0.6) || (finite(rotationMagnitude) && rotationMagnitude > 0.15))) this.candidate = true;
  }
  update(s, now = Date.now()) {
    if (!s || !finite(s.t_ms) || s.t_ms <= this.lastTime || s.t_ms > now + 1000 || now - s.t_ms > 5000 || !goodFix(s)) {
      this.stillSince = null; this.movingSince = null;
      return { candidate: this.candidate, canConfirm: false, moving: null };
    }
    if (s.t_ms - this.lastTime > 5000) { this.stillSince = null; this.movingSince = null; }
    this.lastTime = s.t_ms;
    if (s.speed_mps >= 4.5) {
      this.movingSince ??= s.t_ms;
      if (s.t_ms - this.movingSince >= 8000) this.candidate = true;
    } else this.movingSince = null;
    if (s.speed_mps <= 0.5) this.stillSince ??= s.t_ms;
    else this.stillSince = null;
    return { candidate: this.candidate, canConfirm: this.stillSince !== null && s.t_ms - this.stillSince >= 8000, moving: s.speed_mps > 0.5 };
  }
}

/** GNSS-derived estimates, NOT pedal readings or calibrated vehicle-frame IMU. */
export function intervals(t) {
  validateTrip(t);
  if (t.role !== 'driver' || t.driving_mode !== 'human') return [];
  const out = [];
  for (let i = 1; i < t.samples.length; i++) {
    const a = t.samples[i - 1], b = t.samples[i], dt = (b.t_ms - a.t_ms) / 1000;
    if (!goodFix(a) || !goodFix(b) || dt < 0.5 || dt > 5) continue;
    const longitudinal = (b.speed_mps - a.speed_mps) / dt;
    if (Math.abs(longitudinal) > 12) continue;
    let lateral = null;
    if (Math.min(a.speed_mps, b.speed_mps) >= 4.5 && finite(a.heading_deg) && finite(b.heading_deg)) {
      const turn = ((b.heading_deg - a.heading_deg + 540) % 360) - 180;
      const estimate = ((a.speed_mps + b.speed_mps) / 2) * turn * Math.PI / 180 / dt;
      if (Math.abs(turn / dt) <= 35 && Math.abs(estimate) <= 12) lateral = estimate;
    }
    out.push({ t_ms: b.t_ms, speed_mps: b.speed_mps, longitudinal, lateral, dt });
  }
  return out;
}

export function summarize(t) {
  const rows = intervals(t), pos = rows.filter(r => r.longitudinal > 0).map(r => r.longitudinal);
  const neg = rows.filter(r => r.longitudinal < 0).map(r => -r.longitudinal);
  const lateral = rows.filter(r => r.lateral !== null).map(r => Math.abs(r.lateral));
  return { duration_seconds: Math.round((t.ended_at_ms - t.started_at_ms) / 1000), raw_samples: t.samples.length,
    usable_intervals: rows.length, lateral_intervals: lateral.length,
    coverage: t.samples.length > 1 ? rows.length / (t.samples.length - 1) : 0,
    mean_speed_kph: rows.length ? Number((rows.reduce((n, r) => n + r.speed_mps, 0) / rows.length * 3.6).toFixed(1)) : null,
    acceleration_p90_mps2: percentile(pos, 0.9), deceleration_p90_mps2: percentile(neg, 0.9),
    lateral_p90_mps2: percentile(lateral, 0.9), evidence_status: 'exploratory_phone_estimates_not_validated',
    data_gaps: ['No pedal/brake-pressure measurement', 'No verified driver identity or automation state',
      'No verified road/weather or traffic-light context', 'No vehicle-frame IMU calibration',
      'No insurer-approved risk model', 'No OEM control integration'] };
}

export function portableProfile(t, preferences = {}) {
  const allowed = ['gentle', 'balanced', 'responsive'];
  const pace = preferences.pace ?? 'balanced';
  if (!allowed.includes(pace)) throw new Error('Invalid comfort preference.');
  return { schema: 'drivermemory.portable-profile/1', demo: t.demo,
    observed: summarize(t), preferences: { pace, source: 'driver_selected_not_inferred' },
    compatibility: { format: 'vendor_neutral_json', connected_vehicle_brands: [], actuation_allowed: false },
    insurance_sharing: false, ready_for_insurance_use: false,
    note: 'A portable preference record, not a vehicle command or a validated driving score.' };
}

export function insurancePreview(t, explicitPreviewConsent) {
  if (explicitPreviewConsent !== true) throw new Error('Choose to preview your aggregate report first.');
  const summary = summarize(t);
  return { schema: 'drivermemory.insurance-preview/1', demo: t.demo, preview_only: true,
    recipient: null, transmission_enabled: false, discount_offer: null,
    aggregate: { usable_intervals: summary.usable_intervals, coverage: summary.coverage,
      acceleration_p90_mps2: summary.acceleration_p90_mps2, deceleration_p90_mps2: summary.deceleration_p90_mps2 },
    note: 'No partner is connected. No data is sold or sent. Future pricing outcomes could be unfavorable.' };
}

export function savingsScenario(annualPremium, assumedPercent = 10) {
  if (!finite(annualPremium) || annualPremium < 0 || annualPremium > 1000000 || !finite(assumedPercent) || assumedPercent < 0 || assumedPercent > 50) throw new Error('Enter a valid premium and an assumption between 0 and 50%.');
  const saving = Math.round(annualPremium * assumedPercent) / 100;
  return { hypothetical: true, guaranteed: false, annual_saving: saving, after: annualPremium - saving };
}

export function addSignalAnnotation(t, offsetSeconds, color = 'yellow') {
  validateTrip(t);
  const duration = t.clip ? (t.clip.ended_at_ms - t.clip.started_at_ms) / 1000 : 0;
  if (!t.clip || !finite(duration) || duration <= 0 || !finite(offsetSeconds) || offsetSeconds < 0 || offsetSeconds > duration || !['red', 'yellow', 'green', 'unknown'].includes(color)) throw new Error('Select a valid time within the recorded clip.');
  const annotation = { offset_seconds: offsetSeconds, signal_color: color, source: 'manual_review',
    confidence: null, lane_relevance: 'unverified', driving_decision: 'unassessed', sync: 'approximate_device_clock' };
  return { ...t, annotations: [...(t.annotations || []), annotation].slice(-100) };
}

/** Explicit allowlist: never export local clip paths or unexpected imported fields. */
export function exportableTrip(t) {
  validateTrip(t);
  return { schema: t.schema, trip_id: t.trip_id, demo: t.demo, role: t.role, driving_mode: t.driving_mode,
    started_at_ms: t.started_at_ms, ended_at_ms: t.ended_at_ms, consent: { telemetry: true, version: CONSENT_VERSION },
    interruption: t.interruption || null, samples: t.samples.map(s => ({ t_ms: s.t_ms, speed_mps: s.speed_mps ?? null,
      accuracy_m: s.accuracy_m ?? null, heading_deg: s.heading_deg ?? null,
      accel_phone_mps2: s.accel_phone_mps2 ? { x: s.accel_phone_mps2.x, y: s.accel_phone_mps2.y, z: s.accel_phone_mps2.z } : null,
      gyro_phone_rad_s: s.gyro_phone_rad_s ? { x: s.gyro_phone_rad_s.x, y: s.gyro_phone_rad_s.y, z: s.gyro_phone_rad_s.z } : null })),
    annotations: (t.annotations || []).map(a => ({ offset_seconds: a.offset_seconds, signal_color: a.signal_color, source: 'manual_review', lane_relevance: 'unverified', driving_decision: 'unassessed' })),
    clip: t.clip ? { started_at_ms: t.clip.started_at_ms, ended_at_ms: t.clip.ended_at_ms, sync: 'approximate_device_clock', video_included: false } : null };
}

export function demoTrip() {
  const t0 = Date.UTC(2026, 8, 9, 12), t = newTrip('b8bb580b-18a3-4328-a3dc-772012e07140', t0);
  t.demo = true;
  t.samples = Array.from({ length: 180 }, (_, i) => ({ t_ms: t0 + i * 1000,
    speed_mps: Math.max(0, 11 + 3 * Math.sin(i / 12)), accuracy_m: 5, heading_deg: (90 + i * 0.3) % 360,
    accel_phone_mps2: { x: 0.02, y: 0.1, z: 0.01 }, gyro_phone_rad_s: { x: 0, y: 0, z: 0.005 } }));
  t.ended_at_ms = t.samples.at(-1).t_ms;
  return t;
}
