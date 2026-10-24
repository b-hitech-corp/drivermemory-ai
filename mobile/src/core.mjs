/** DriverMemory phone pilot. No network access, vehicle commands, or validated risk scoring. */
export const SCHEMA = 'drivermemory.phone-trip/1';
export const CONSENT_VERSION = '2026-09-09';
export const MAX_SAMPLES = 10000;
const finite = x => typeof x === 'number' && Number.isFinite(x);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const modes = ['human', 'driver_assist', 'ads', 'unknown'];
const goodFix = s => finite(s.speed_mps) && s.speed_mps >= 0 && s.speed_mps <= 85 && finite(s.accuracy_m) && s.accuracy_m >= 0 && s.accuracy_m <= 20;
export const PREFLIGHT_DWELL_MS = 3000;
const preflightFix = s => (s.speed_mps == null || (finite(s.speed_mps) && s.speed_mps >= 0 && s.speed_mps <= 85))
  && finite(s.accuracy_m) && s.accuracy_m >= 0 && s.accuracy_m <= 35;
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
  if (t.mounting != null && (t.mounting.fixed !== true || t.mounting.confirmation !== 'driver_self_reported_before_trip')) throw new Error('Invalid phone mounting confirmation.');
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
    if (s.imu_window != null) {
      const w = s.imu_window;
      if (!finite(w.started_at_ms) || !finite(w.ended_at_ms) || w.started_at_ms < 0 || w.ended_at_ms < w.started_at_ms
        || !Number.isInteger(w.accel_samples) || w.accel_samples < 0 || w.accel_samples > 1000
        || !Number.isInteger(w.gyro_samples) || w.gyro_samples < 0 || w.gyro_samples > 1000
        || !finite(w.accel_peak_mps2) || w.accel_peak_mps2 < 0 || w.accel_peak_mps2 > 200
        || !finite(w.gyro_peak_rad_s) || w.gyro_peak_rad_s < 0 || w.gyro_peak_rad_s > 100) throw new Error('Invalid IMU summary window.');
    }
  }
  return t;
}

export function newTrip(id, time, mode = 'human', fixedMount = false) {
  if (!uuid.test(id) || !finite(time) || time < 0 || !modes.includes(mode)) throw new Error('Invalid new-trip arguments.');
  return { schema: SCHEMA, trip_id: id, demo: false, role: 'driver', driving_mode: mode,
    started_at_ms: time, ended_at_ms: time, consent: { telemetry: true, version: CONSENT_VERSION },
    mounting: fixedMount ? { fixed: true, confirmation: 'driver_self_reported_before_trip' } : null,
    samples: [], annotations: [], interruption: null };
}

/** Movement indicates only a POSSIBLE trip. A stationary fix does not prove parking. */
export class MotionGate {
  constructor() { this.movingSince = null; this.stillSince = null; this.stillFixes = 0; this.candidate = false; this.lastTime = -1; this.lastMotionAt = null; }
  motion(time, accelerationMagnitude, rotationMagnitude) {
    if (finite(time) && ((finite(accelerationMagnitude) && accelerationMagnitude > 0.6) || (finite(rotationMagnitude) && rotationMagnitude > 0.15))) {
      this.candidate = true;
      this.lastMotionAt = time;
      this.stillSince = null;
      this.stillFixes = 0;
    }
  }
  update(s, now = Date.now()) {
    if (!s || !finite(s.t_ms) || s.t_ms <= this.lastTime || s.t_ms > now + 1000 || now - s.t_ms > 5000 || !preflightFix(s)) {
      this.stillSince = null; this.stillFixes = 0; this.movingSince = null;
      return { candidate: this.candidate, canConfirm: false, moving: null };
    }
    if (s.t_ms - this.lastTime > 5000) { this.stillSince = null; this.stillFixes = 0; this.movingSince = null; }
    this.lastTime = s.t_ms;
    if (finite(s.speed_mps) && s.speed_mps >= 4.5) {
      this.movingSince ??= s.t_ms;
      if (s.t_ms - this.movingSince >= 8000) this.candidate = true;
    } else this.movingSince = null;
    const phoneRecentlyMoved = this.lastMotionAt !== null && now - this.lastMotionAt < 1500;
    const moving = finite(s.speed_mps) ? s.speed_mps > 0.8 : null;
    if (!moving && !phoneRecentlyMoved) {
      this.stillSince ??= s.t_ms;
      this.stillFixes += 1;
    } else {
      this.stillSince = null;
      this.stillFixes = 0;
    }
    return { candidate: this.candidate,
      canConfirm: this.stillSince !== null && this.stillFixes >= 2 && s.t_ms - this.stillSince >= PREFLIGHT_DWELL_MS,
      moving };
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
    out.push({ t_ms: b.t_ms, speed_mps: b.speed_mps, longitudinal, lateral, dt,
      accuracy_m: Math.max(a.accuracy_m, b.accuracy_m) });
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

/** Provisional trip feedback from high-quality GNSS intervals, not an insurance or safety score. */
export function drivingInsights(t) {
  const summary = summarize(t);
  const rows = intervals(t).filter(row => row.accuracy_m <= 10);
  const samplesByTime = new Map(t.samples.map(sample => [sample.t_ms, sample]));
  const vectorMagnitude = vector => vector ? Math.hypot(vector.x, vector.y, vector.z) : null;
  const durationMinutes = summary.duration_seconds / 60;
  const coverage = t.samples.length > 1 ? rows.length / (t.samples.length - 1) : 0;
  const gaps = [];
  if (t.role !== 'driver' || t.driving_mode !== 'human') gaps.push('Only confirmed human driving can be scored.');
  if (rows.length < 60) gaps.push('At least 60 reliable GPS intervals are needed.');
  if (coverage < 0.6) gaps.push('Reliable GPS coverage is below 60%.');
  if (summary.duration_seconds < 60) gaps.push('The trip is shorter than one minute.');

  const events = [];
  const lastByType = new Map();
  for (const row of rows) {
    const candidates = [
      ['hard_braking', -row.longitudinal, 3],
      ['rapid_acceleration', row.longitudinal, 3],
      ['sharp_corner', row.lateral == null ? -Infinity : Math.abs(row.lateral), 3],
    ];
    for (const [type, magnitude, threshold] of candidates) {
      if (magnitude < threshold || row.t_ms - (lastByType.get(type) ?? -Infinity) < 6000) continue;
      lastByType.set(type, row.t_ms);
      const sample = samplesByTime.get(row.t_ms);
      const phoneAccel = sample?.imu_window?.accel_peak_mps2 ?? vectorMagnitude(sample?.accel_phone_mps2);
      const phoneGyro = sample?.imu_window?.gyro_peak_rad_s ?? vectorMagnitude(sample?.gyro_phone_rad_s);
      events.push({ type, t_ms: row.t_ms, estimated_mps2: Number(magnitude.toFixed(2)),
        evidence: 'phone_gnss_estimate', confidence: 'provisional',
        phone_accel_mps2: phoneAccel == null ? null : Number(phoneAccel.toFixed(2)),
        phone_gyro_rad_s: phoneGyro == null ? null : Number(phoneGyro.toFixed(3)) });
    }
  }

  const p90 = values => percentile(values, 0.9);
  const component = (values, reference) => {
    const value = p90(values);
    return value == null ? null : Math.round(Math.max(0, Math.min(100, 100 - Math.max(0, value - reference) * 20)));
  };
  const braking = component(rows.filter(row => row.longitudinal < 0).map(row => -row.longitudinal), 2);
  const acceleration = component(rows.filter(row => row.longitudinal > 0).map(row => row.longitudinal), 2);
  const corneringRows = rows.filter(row => row.lateral != null);
  const cornering = corneringRows.length >= 20 ? component(corneringRows.map(row => Math.abs(row.lateral)), 2) : null;
  if (cornering === null) gaps.push('Not enough reliable course data for cornering.');
  const available = [braking, acceleration, cornering].filter(value => value != null);
  if (t.mounting?.fixed !== true) gaps.push('A fixed phone mount was not confirmed before the trip.');
  const eligible = t.role === 'driver' && t.driving_mode === 'human' && t.mounting?.fixed === true
    && rows.length >= 60 && coverage >= 0.6 && summary.duration_seconds >= 60
    && available.length >= 2;
  const eventRate = durationMinutes > 0 ? events.length / durationMinutes * 10 : 0;
  const score = eligible ? Math.round(Math.max(0, Math.min(100,
    available.reduce((sum, value) => sum + value, 0) / available.length - Math.min(25, eventRate * 3)))) : null;
  return { score, label: 'Provisional driving smoothness', components: { braking, acceleration, cornering },
    events, reliable_intervals: rows.length, reliable_coverage: Number(coverage.toFixed(3)),
    motion_samples: t.samples.reduce((total, sample) => total + (sample.imu_window?.accel_samples ?? (sample.accel_phone_mps2 ? 1 : 0)), 0),
    gyro_samples: t.samples.reduce((total, sample) => total + (sample.imu_window?.gyro_samples ?? (sample.gyro_phone_rad_s ? 1 : 0)), 0),
    data_gaps: gaps, methodology: 'Phone GPS speed/course estimates; p90 thresholds and event penalties are pilot heuristics, not validated safety or insurance measures.' };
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
    mounting: t.mounting ? { fixed: true, confirmation: 'driver_self_reported_before_trip' } : null,
    interruption: t.interruption || null, samples: t.samples.map(s => ({ t_ms: s.t_ms, speed_mps: s.speed_mps ?? null,
      accuracy_m: s.accuracy_m ?? null, heading_deg: s.heading_deg ?? null,
      accel_phone_mps2: s.accel_phone_mps2 ? { x: s.accel_phone_mps2.x, y: s.accel_phone_mps2.y, z: s.accel_phone_mps2.z } : null,
      gyro_phone_rad_s: s.gyro_phone_rad_s ? { x: s.gyro_phone_rad_s.x, y: s.gyro_phone_rad_s.y, z: s.gyro_phone_rad_s.z } : null,
      imu_window: s.imu_window ? { started_at_ms: s.imu_window.started_at_ms, ended_at_ms: s.imu_window.ended_at_ms,
        accel_samples: s.imu_window.accel_samples, gyro_samples: s.imu_window.gyro_samples,
        accel_peak_mps2: s.imu_window.accel_peak_mps2, gyro_peak_rad_s: s.imu_window.gyro_peak_rad_s } : null })),
    annotations: (t.annotations || []).map(a => ({ offset_seconds: a.offset_seconds, signal_color: a.signal_color, source: 'manual_review', lane_relevance: 'unverified', driving_decision: 'unassessed' })),
    clip: t.clip ? { started_at_ms: t.clip.started_at_ms, ended_at_ms: t.clip.ended_at_ms, sync: 'approximate_device_clock', video_included: false } : null };
}

export function demoTrip() {
  const t0 = Date.UTC(2026, 8, 9, 12), t = newTrip('b8bb580b-18a3-4328-a3dc-772012e07140', t0, 'human', true);
  t.demo = true;
  t.samples = Array.from({ length: 180 }, (_, i) => ({ t_ms: t0 + i * 1000,
    speed_mps: Math.max(0, 11 + 3 * Math.sin(i / 12)), accuracy_m: 5, heading_deg: (90 + i * 0.3) % 360,
    accel_phone_mps2: { x: 0.02, y: 0.1, z: 0.01 }, gyro_phone_rad_s: { x: 0, y: 0, z: 0.005 } }));
  t.ended_at_ms = t.samples.at(-1).t_ms;
  return t;
}
