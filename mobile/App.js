import React, { useEffect, useRef, useState } from 'react';
import { AppState, SafeAreaView, ScrollView, View, Text, Pressable, Switch, TextInput, StyleSheet } from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { VideoView, useVideoPlayer } from 'expo-video';
import * as Crypto from 'expo-crypto';
import { MotionGate, newTrip, summarize, portableProfile, insurancePreview, savingsScenario, addSignalAnnotation, exportableTrip, MAX_SAMPLES } from './src/core.mjs';
import { startCapture } from './src/capture';
import { interruptsCapture } from './src/capture-session.mjs';
import { loadLatest, saveLatest, clearLocal, retainClip, discardClip, shareJSON } from './src/storage';

function Button({ title, onPress, disabled = false, secondary = false }) {
  return <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress} style={[s.button, secondary && s.secondary, disabled && s.disabled]}><Text style={s.buttonText}>{title}</Text></Pressable>;
}
function Toggle({ label, value, onChange, disabled }) {
  return <View style={s.row}><Text style={[s.body, { flex: 1 }]}>{label}</Text><Switch accessibilityLabel={label} value={value} onValueChange={onChange} disabled={disabled} /></View>;
}
function ReviewClip({ trip, onSave, onError }) {
  const player = useVideoPlayer(trip.clip.uri);
  const [offset, setOffset] = useState('0');
  return <View style={s.card}><Text style={s.h2}>Review your road clip</Text>
    <VideoView player={player} style={{ height: 210, width: '100%' }} nativeControls allowsFullscreen={false} />
    <Text style={s.muted}>Review only while parked. Light recognition is manual, not AI detection. Camera/sensor synchronization is approximate.</Text>
    <TextInput accessibilityLabel="Seconds into clip" keyboardType="decimal-pad" value={offset} onChangeText={setOffset} style={s.input} />
    <Button title="Mark yellow light at this second" secondary onPress={() => { try { onSave(addSignalAnnotation(trip, Number(offset))); } catch (e) { onError(e.message); } }} />
    <Text style={s.muted}>{trip.annotations?.length || 0} observations. No stop/go recommendation or driving judgment.</Text>
  </View>;
}

export default function App() {
  const [consent, setConsent] = useState(false), [parked, setParked] = useState(false);
  const [listening, setListening] = useState(false), [recording, setRecording] = useState(false), [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('Set up while safely parked. This is a foreground-only pilot.');
  const [error, setError] = useState(''), [fix, setFix] = useState(null), [gateState, setGateState] = useState({ canConfirm: false, candidate: false });
  const [count, setCount] = useState(0), [latest, setLatest] = useState(null), [mode, setMode] = useState('human');
  const [cameraOn, setCameraOn] = useState(false), [cameraReady, setCameraReady] = useState(false), [cameraPermission, requestCamera] = useCameraPermissions();
  const [pace, setPace] = useState('balanced'), [preview, setPreview] = useState(null), [premium, setPremium] = useState('1800');
  const [now, setNow] = useState(Date.now());
  const gate = useRef(new MotionGate()), stopCapture = useRef(null), trip = useRef(null), camera = useRef(null), clipPromise = useRef(null);
  const captureAbort = useRef(null), erasing = useRef(false);
  const captureEpoch = useRef(0), privacyEpoch = useRef(0), storageQueue = useRef(Promise.resolve()), finishing = useRef(false), mounted = useRef(true);
  const persist = action => { const next = storageQueue.current.then(action); storageQueue.current = next.catch(() => {}); return next; };
  const displayError = e => { if (mounted.current) setError(typeof e === 'string' ? e : e.message); };
  const canStart = !erasing.current && consent && parked && listening && gateState.canConfirm && fix && now - fix.t_ms <= 5000 && now >= fix.t_ms - 1000 && !busy && !recording;
  const moving = listening && (!fix || now - fix.t_ms > 5000 || fix.t_ms > now + 1000 || !gateState.canConfirm);
  const canReview = !erasing.current && parked && !recording && !busy && !moving;

  async function finish(reason = 'Trip complete', save = true) {
    if (finishing.current) return;
    finishing.current = true; captureEpoch.current++;
    captureAbort.current?.abort(); captureAbort.current = null;
    stopCapture.current?.(); stopCapture.current = null;
    const current = trip.current, epoch = privacyEpoch.current;
    trip.current = null;
    if (mounted.current) { setListening(false); setRecording(false); setParked(false); setBusy(true); setGateState({ canConfirm: false, candidate: false }); }
    try {
      if (clipPromise.current) { camera.current?.stopRecording(); await clipPromise.current; }
      if (current && save && epoch === privacyEpoch.current) {
        current.ended_at_ms = Math.min(current.started_at_ms + 14400000, Math.max(Date.now(), current.samples.at(-1)?.t_ms || current.started_at_ms));
        current.interruption = reason === 'Trip complete' ? null : reason;
        await persist(async () => { if (privacyEpoch.current === epoch) await saveLatest(current); });
        if (mounted.current && epoch === privacyEpoch.current) { setLatest(current); setPreview(null); }
      }
      if (mounted.current) { setCameraOn(false); setCameraReady(false); setStatus(reason); }
    } catch (e) { displayError(e); }
    finally { finishing.current = false; if (mounted.current) setBusy(erasing.current); }
  }

  useEffect(() => {
    mounted.current = true;
    const loadEpoch = privacyEpoch.current;
    persist(loadLatest).then(t => { if (mounted.current && privacyEpoch.current === loadEpoch) setLatest(t); }).catch(displayError);
    const timer = setInterval(() => setNow(Date.now()), 1000);
    const interrupt = event => {
      if (interruptsCapture(event, Boolean(stopCapture.current || trip.current))) {
        setParked(false); void finish(`App ${event}: capture stopped`);
      }
    };
    const subscription = AppState.addEventListener('change', interrupt);
    const blurSubscription = AppState.addEventListener('blur', () => interrupt('blur'));
    return () => { mounted.current = false; captureEpoch.current++; privacyEpoch.current++; captureAbort.current?.abort(); clearInterval(timer); subscription.remove(); blurSubscription.remove(); stopCapture.current?.(); camera.current?.stopRecording(); };
  }, []);

  async function detect() {
    if (!consent || !parked || busy || erasing.current) return;
    captureAbort.current?.abort();
    const controller = new AbortController(); captureAbort.current = controller;
    const epoch = ++captureEpoch.current; setBusy(true); setError(''); gate.current = new MotionGate();
    try {
      const stop = await startCapture({
        signal: controller.signal,
        onWarning: message => { if (captureEpoch.current === epoch) displayError(message); },
        onMotion: (time, accel, gyro) => { if (captureEpoch.current === epoch) gate.current.motion(time, accel, gyro); },
        onFix: sample => {
          if (captureEpoch.current !== epoch || !mounted.current) return;
          const time = Date.now();
          setFix(sample); setGateState(gate.current.update(sample, time));
          if (sample.speed_mps !== null && sample.speed_mps > 0.5) setParked(false);
          const t = trip.current, lastTime = t?.samples.at(-1)?.t_ms ?? -1;
          if (t && sample.t_ms >= t.started_at_ms && sample.t_ms > lastTime && sample.t_ms <= time + 1000 && time - sample.t_ms <= 5000) {
            if (t.samples.length >= MAX_SAMPLES || time - t.started_at_ms >= 4 * 3600000) { void finish('Pilot sample/time limit reached'); return; }
            t.samples.push(sample); t.ended_at_ms = Math.max(time, sample.t_ms); setCount(t.samples.length);
          }
        }
      });
      if (captureEpoch.current !== epoch || !mounted.current) { stop(); return; }
      stopCapture.current = stop; setListening(true); setStatus('Listening locally. Nothing is saved until you confirm a driver trip.');
    } catch (e) { if (e.name !== 'AbortError' && captureEpoch.current === epoch) displayError(e); }
    finally { if (mounted.current && captureEpoch.current === epoch) setBusy(false); }
  }

  function startTrip() {
    if (!canStart || erasing.current) return;
    const t = newTrip(Crypto.randomUUID(), Date.now(), mode), epoch = privacyEpoch.current;
    trip.current = t; setRecording(true); setCount(0); setError(''); setStatus('Recording locally. Keep your attention on the road.');
    if (cameraOn && cameraReady && camera.current) {
      const started = Date.now();
      const pending = (async () => {
        let rawUri = null;
        try {
          const result = await camera.current.recordAsync({ maxDuration: 30, maxFileSize: 20 * 1024 * 1024 });
          rawUri = result?.uri;
          if (!rawUri) return;
          if (privacyEpoch.current !== epoch) { await discardClip(rawUri); return; }
          const uri = await retainClip(rawUri, t.trip_id);
          if (privacyEpoch.current !== epoch) { await discardClip(uri); return; }
          t.clip = { uri, started_at_ms: started, ended_at_ms: Date.now(), sync: 'approximate_device_clock' };
        } catch (e) { if (rawUri) await discardClip(rawUri).catch(() => {}); displayError(`Camera clip unavailable: ${e.message}`); }
      })();
      clipPromise.current = pending;
      pending.finally(() => { if (clipPromise.current === pending) clipPromise.current = null; });
    }
  }

  async function erase() {
    if (erasing.current) return;
    erasing.current = true; setBusy(true);
    privacyEpoch.current++; captureAbort.current?.abort();
    setConsent(false); setCameraOn(false); setLatest(null); setPreview(null);
    try {
      await finish('Consent revoked. Capture stopped.', false);
      // An earlier finish() may already be waiting for this same camera operation.
      // Do not announce deletion while a late clip can still be arriving.
      if (clipPromise.current) await clipPromise.current;
      await persist(clearLocal);
      if (mounted.current) setStatus('Local trip, clip, and exports deleted. Files you already shared elsewhere cannot be recalled.');
    } catch (e) { displayError(e); }
    finally { erasing.current = false; if (mounted.current) setBusy(false); }
  }
  async function cameraToggle(value) {
    if (!parked || recording || moving || busy) return;
    if (!value) { setCameraOn(false); setCameraReady(false); return; }
    const epoch = privacyEpoch.current;
    const capture = captureEpoch.current;
    const permission = await requestCamera();
    if (epoch !== privacyEpoch.current || capture !== captureEpoch.current || AppState.currentState !== 'active') return;
    if (permission.granted) setCameraOn(true); else displayError('Camera permission declined. Telemetry capture still works.');
  }
  async function updateLatest(value) {
    const epoch = privacyEpoch.current;
    try { await persist(async () => { if (privacyEpoch.current === epoch) await saveLatest(value); }); if (privacyEpoch.current === epoch) { setLatest(value); setPreview(null); } }
    catch (e) { displayError(e); }
  }
  async function exportValue(value, filename) {
    if (!canReview) return;
    const epoch = privacyEpoch.current;
    try { await persist(async () => { if (privacyEpoch.current === epoch) await shareJSON(value, filename); }); } catch (e) { displayError(e); }
  }
  const stats = latest ? summarize(latest) : null;
  let saving = null; try { saving = savingsScenario(Number(premium)); } catch { /* An invalid input displays no saving. */ }

  return <SafeAreaView style={s.safe}><ScrollView contentContainerStyle={s.page}>
    <Text style={s.brand}>DRM Ai</Text><Text style={s.eyebrow}>DRIVERMEMORY / PHONE PILOT</Text>
    <Text style={s.title}>Love the drive.{ '\n' }Keep your identity.</Text>
    <Text style={s.body}>Your driving preferences, beyond one car. No autonomous control. No background recording.</Text>
    <View style={s.card}><Text style={s.h2}>{recording ? 'Focus on the road' : gateState.candidate ? 'Are you driving?' : 'Before you drive'}</Text>
      <Text style={s.body}>{status}</Text>
      {recording ? <><Text style={s.big}>{count} samples</Text><Text style={s.muted}>No interaction required. Stop only when safe. Backgrounding the app also stops capture.</Text><Button title="Stop capture" secondary onPress={() => finish()} /></> : <>
        <Toggle label="I am safely parked and the phone is secured" value={parked} onChange={setParked} disabled={busy || moving} />
        <Toggle label="Allow local motion and speed collection for my profile" value={consent} disabled={busy || listening} onChange={setConsent} />
        <Text style={s.muted}>No route coordinates, microphone, cloud upload, or insurer sharing. App-private cache is not encrypted by this app; use pilot/test data. Latest trip only; old files are cleaned on launch after 24 hours.</Text>
        <Toggle label="Optional: one silent road clip, up to 30 seconds / 20 MB" value={cameraOn} disabled={!parked || !consent || busy || moving} onChange={cameraToggle} />
        {!listening ? <Button title={busy ? 'Starting...' : 'Enable trip detection'} disabled={!consent || !parked || busy} onPress={detect} /> : <>
          <Text style={s.muted}>Motion is only a possible trip. Confirm while parked after eight seconds of reliable stationary GPS. Passenger trips never train your profile.</Text>
          <View style={s.row}>{['human', 'driver_assist', 'ads', 'unknown'].map(m => <Pressable key={m} disabled={!canStart} onPress={() => setMode(m)} style={[s.chip, mode === m && s.selected]}><Text style={s.small}>{m.replace('_', ' ')}</Text></Pressable>)}</View>
          <Button title="I am the driver - start my trip" disabled={!canStart || (cameraOn && !cameraReady)} onPress={startTrip} />
          <Button title="I am a passenger - discard detection" secondary disabled={moving || busy} onPress={() => finish('Passenger selected: no trip recorded', false)} />
          <Button title="Stop detection" secondary onPress={() => finish('Detection stopped', false)} />
        </>}
      </>}
    </View>
    {!!error && <Text accessibilityRole="alert" style={s.error}>{error}</Text>}
    {cameraOn && cameraPermission?.granted && <View style={s.card}><Text style={s.h2}>Road camera / local only</Text><CameraView ref={camera} style={{ height: 200 }} facing="back" mode="video" videoQuality="480p" mute onCameraReady={() => setCameraReady(true)} onMountError={e => { setCameraReady(false); displayError(e.message); }} /><Text style={s.muted}>Camera must face the road without obstructing your view. No traffic-light detection model is installed.</Text></View>}
    {!recording && latest && <View style={s.card}><Text style={s.eyebrow}>LATEST TRIP / {latest.role.toUpperCase()}</Text><Text style={s.h2}>Your driving passport</Text>
      <Text style={s.big}>{stats.usable_intervals} usable intervals</Text><Text style={s.body}>{Math.round(stats.coverage * 100)}% usable speed coverage. Evidence is exploratory, not a validated driver score.</Text>
      <Text style={s.muted}>Only confirmed human-driving samples inform the preview. Full behavioral embeddings are produced by the existing backend after approved import.</Text>
      <View style={s.row}>{['gentle', 'balanced', 'responsive'].map(p => <Pressable key={p} disabled={!canReview} onPress={() => setPace(p)} style={[s.chip, pace === p && s.selected]}><Text style={s.small}>{p}</Text></Pressable>)}</View>
      <Text style={s.muted}>Comfort preference is your selection, not an inferred setting. Vehicle brands are not connected.</Text>
      <Button title="Export portable profile" disabled={!canReview} onPress={() => exportValue(portableProfile(latest, { pace }), 'drivermemory-profile.json')} />
      <Button title="Export trip for the web companion" secondary disabled={!canReview} onPress={() => exportValue(exportableTrip(latest), 'drivermemory-trip.json')} />
      <Button title="This was a passenger trip - exclude it" secondary disabled={!canReview || latest.role === 'passenger'} onPress={() => updateLatest({ ...latest, role: 'passenger', driving_mode: 'unknown' })} />
    </View>}
    {latest?.clip?.uri && canReview && <ReviewClip trip={latest} onSave={updateLatest} onError={displayError} />}
    {!recording && <View style={s.card}><Text style={s.eyebrow}>OPTIONAL / NOT CONNECTED</Text><Text style={s.h2}>Your data. Your decision.</Text><Text style={s.body}>A future insurance program could exchange a limited report for a benefit. No insurer is connected, no discount is offered, and no data is sold or sent.</Text>
      <Text style={s.muted}>Future programs require a named recipient, exact fields, pricing-use disclosure, expiry, and separate revocable consent. Pricing outcomes may be unfavorable.</Text>
      <Button title="Preview aggregate report locally" secondary disabled={!latest || !canReview} onPress={() => setPreview(insurancePreview(latest, true))} />
      {preview && <Text style={s.muted}>{JSON.stringify(preview, null, 2)}</Text>}
      <Text style={s.body}>Hypothetical 10% example - not an offer</Text><TextInput accessibilityLabel="Annual insurance premium" value={premium} editable={canReview} onChangeText={setPremium} keyboardType="decimal-pad" style={s.input} />
      <Text style={s.muted}>{saving ? `$${saving.annual_saving.toFixed(2)} per year in this assumption only.` : 'Enter a valid annual premium.'}</Text>
    </View>}
    <Button title="Revoke collection and delete local data" secondary onPress={erase} />
    <Text style={s.footer}>Human driving remains the experience. DriverMemory is an advisory memory layer, never a replacement for attention or a car's safety systems.</Text>
  </ScrollView></SafeAreaView>;
}
const s = StyleSheet.create({ safe: { flex: 1, backgroundColor: '#090c10' }, page: { padding: 24, gap: 18 }, brand: { color: '#fff', fontSize: 27, fontWeight: '700', letterSpacing: 2 }, eyebrow: { color: '#79d9b1', fontSize: 10, letterSpacing: 2, marginBottom: 6 }, title: { color: '#f4f5f7', fontSize: 38, lineHeight: 43, fontWeight: '700' }, body: { color: '#ced4db', fontSize: 15, lineHeight: 23 }, muted: { color: '#a0acb9', fontSize: 12, lineHeight: 19, marginVertical: 7 }, card: { backgroundColor: '#121820', borderColor: '#25313c', borderWidth: 1, borderRadius: 20, padding: 20, gap: 10 }, h2: { color: '#fff', fontSize: 22, fontWeight: '600' }, row: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginVertical: 6 }, button: { backgroundColor: '#257858', padding: 16, borderRadius: 12, marginTop: 5 }, secondary: { backgroundColor: '#25313c' }, buttonText: { color: '#fff', fontSize: 14, fontWeight: '600', textAlign: 'center' }, disabled: { opacity: 0.38 }, big: { fontSize: 30, fontWeight: '600', color: '#fff' }, input: { borderColor: '#44515e', borderWidth: 1, padding: 13, color: '#fff', borderRadius: 9 }, chip: { padding: 9, borderColor: '#44515e', borderWidth: 1, borderRadius: 20 }, selected: { borderColor: '#79d9b1', backgroundColor: '#204c3b' }, small: { color: '#fff', fontSize: 11 }, error: { color: '#ffb6ae', lineHeight: 22 }, footer: { color: '#8e9ba9', fontSize: 12, lineHeight: 20, paddingBottom: 20 } });
