import React, { useEffect, useRef, useState } from 'react';
import { Alert, AppState, Image, KeyboardAvoidingView, Linking, Platform, StatusBar, ScrollView, View, Text, Pressable, Switch, TextInput, StyleSheet, ImageBackground, Modal } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { CameraView, useCameraPermissions } from 'expo-camera';
import * as ImagePicker from 'expo-image-picker';
import { VideoView, useVideoPlayer } from 'expo-video';
import * as Crypto from 'expo-crypto';
import { MotionGate, newTrip, demoTrip, summarize, drivingInsights, portableProfile, addSignalAnnotation, exportableTrip, MAX_SAMPLES } from './src/core.mjs';
import { createMobileSession, deleteMobileAccount, fetchAllTrips, fetchDriverProfile, syncPhoneTrip } from './src/api.mjs';
import { deleteFirebaseUser, sendPasswordReset, signIn, signUp, updateFirebaseProfile, validIdToken } from './src/auth.mjs';
import { clearSession, loadSession, saveSession } from './src/session-store';
import { loadOnboarding, saveOnboarding } from './src/onboarding-store';
import { clearLocalProfile, loadLocalProfile, saveLocalProfile } from './src/profile-store';
import appConfig from './app.json';

// Public build-time configuration. Neither value is a secret.
const API_ORIGIN = process.env.EXPO_PUBLIC_DRIVERMEMORY_API_URL || '';
const FIREBASE_API_KEY = process.env.EXPO_PUBLIC_FIREBASE_API_KEY || '';
const APP_VERSION = appConfig?.expo?.version || null;
import { startCapture } from './src/capture';
import { interruptsCapture } from './src/capture-session.mjs';
import { mergeLocationSamples } from './src/location-sample.mjs';
import { beginBackgroundTrip, discardBackgroundTrip, endBackgroundTrip, getBackgroundLocationAccess, recoverBackgroundTrip, requestBackgroundLocationAccess } from './src/background-location';
import { saveLatest, clearLocal, listLocalTrips, markTripSyncState, pendingTrips, retainClip, discardClip, shareJSON } from './src/storage';

async function recoverInterruptedCapture() {
  const recovered = await recoverBackgroundTrip();
  if (!recovered) return;
  const trip = recovered.trip;
  trip.samples = mergeLocationSamples(recovered.samples, trip.samples || [], MAX_SAMPLES);
  if (!trip.samples.length) return;
  trip.ended_at_ms = Math.min(trip.started_at_ms + 4 * 3600000, Math.max(Date.now(), trip.samples.at(-1).t_ms));
  trip.interruption = 'Recovered after the app was closed during recording';
  await saveLatest(trip);
}

function Button({ title, onPress, disabled = false, secondary = false }) {
  return <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress} style={[s.button, secondary && s.secondary, disabled && s.disabled]}><Text style={[s.buttonText, secondary && s.secondaryText]}>{title}</Text></Pressable>;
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

const eventNames = {
  hard_braking: 'Possible hard braking',
  rapid_acceleration: 'Possible rapid acceleration',
  sharp_corner: 'Possible sharp corner',
};

function DrivingDashboard({ trip, insights, summary }) {
  return <View style={s.dashboard}>
    <View style={s.dashboardHeader}>
      <View style={{ flex: 1 }}><Text style={s.dashboardEyebrow}>{trip?.demo ? 'SYNTHETIC DEMO' : 'YOUR DRIVING MEMORY'}</Text><Text style={s.dashboardTitle}>Driving snapshot</Text>
        <Text style={s.dashboardMuted}>A descriptive estimate from phone GPS. It is not a safety or insurance rating.</Text></View>
      <View style={s.scoreRing}><Text style={s.scoreValue}>{insights?.score ?? '—'}</Text><Text style={s.scoreUnit}>/100</Text></View>
    </View>
    {trip ? <>
      <Text style={s.dashboardMuted}>{insights.score == null ? 'Score pending: more reliable human-driving evidence is needed.' : 'Provisional smoothness score for the latest trip.'}</Text>
      <View style={s.metricRow}>
        {[['Braking', insights.components.braking], ['Acceleration', insights.components.acceleration], ['Cornering', insights.components.cornering]].map(([name, value]) =>
          <View key={name} style={s.metricBox}><Text style={s.metricValue}>{insights.score == null ? '—' : value ?? '—'}</Text><Text style={s.metricName}>{name}</Text></View>)}
      </View>
      <View style={s.metricRow}>
        <View style={s.smallStat}><Text style={s.smallStatValue}>{Math.round(summary.duration_seconds / 60)} min</Text><Text style={s.dashboardMuted}>Trip time</Text></View>
        <View style={s.smallStat}><Text style={s.smallStatValue}>{Math.round(insights.reliable_coverage * 100)}%</Text><Text style={s.dashboardMuted}>Reliable GPS</Text></View>
        <View style={s.smallStat}><Text style={s.smallStatValue}>{insights.events.length}</Text><Text style={s.dashboardMuted}>Possible events</Text></View>
      </View>
      <Text style={s.dashboardMuted}>Phone sensors recorded: gyroscope {insights.gyro_samples}/{trip.samples.length}, accelerometer {insights.motion_samples}/{trip.samples.length} samples. The score uses GPS until phone mounting is calibrated.</Text>
      {!!insights.data_gaps.length && <Text style={s.dashboardMuted}>Missing evidence: {insights.data_gaps.join(' ')}</Text>}
    </> : <Text style={s.dashboardMuted}>Record and review your first trip to see measured driving insights here.</Text>}
  </View>;
}

function TripEvents({ insights }) {
  return <View style={s.card}><Text style={s.eyebrow}>LATEST TRIP</Text><Text style={s.h2}>Event timeline</Text>
    <Text style={s.muted}>Events are possible GPS-based observations. Road context, vehicle controls, and driver identity are not independently verified.</Text>
    {insights.events.length ? insights.events.slice(0, 20).map((event, index) =>
      <View key={`${event.type}-${event.t_ms}-${index}`} style={s.eventRow}>
        <View style={s.eventDot} /><View style={{ flex: 1 }}><Text style={s.eventTitle}>{eventNames[event.type]}</Text>
          <Text style={s.muted}>{new Date(event.t_ms).toLocaleTimeString()} · estimated {event.estimated_mps2} m/s²</Text>
          <Text style={s.muted}>{event.type === 'sharp_corner'
            ? event.phone_gyro_rad_s == null ? 'Phone gyro unavailable' : `Phone gyro ${event.phone_gyro_rad_s} rad/s`
            : event.phone_accel_mps2 == null ? 'Phone acceleration unavailable' : `Phone acceleration ${event.phone_accel_mps2} m/s²`}</Text></View>
      </View>) : <Text style={s.muted}>No possible hard braking, acceleration, or cornering events in reliable intervals.</Text>}
    {insights.events.length > 20 && <Text style={s.muted}>Showing the first 20 of {insights.events.length} events.</Text>}
  </View>;
}

const mainScreens = ['home', 'trips', 'insights', 'profile'];

function AppHeader({ title = 'DRM Ai', back = false, onBack, onMenu, action = '○' }) {
  return <View style={s.appHeader}>
    <Pressable accessibilityRole="button" accessibilityLabel={back ? 'Go back' : 'Open menu'} onPress={back ? onBack : onMenu} style={s.headerAction}><Text style={s.headerActionText}>{back ? '‹' : '☰'}</Text></Pressable>
    <Text style={s.headerBrand}>{title}</Text>
    <View style={s.headerAction}><Text style={s.headerActionText}>{action}</Text></View>
  </View>;
}

function NavigationDrawer({ visible, onClose, onNavigate }) {
  const items = [['home', 'Home'], ['trips', 'Trips'], ['insights', 'Insights'], ['profile', 'Profile'], ['guide', 'How to record a trip'], ['capture', 'Trip recorder']];
  return <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
    <View style={s.drawerLayer}><Pressable accessibilityLabel="Close menu" style={s.drawerScrim} onPress={onClose} />
      <View style={s.drawerPanel}><View style={s.drawerBrandRow}><View><Text style={s.drawerBrand}>DRM <Text style={s.drawerBrandBlue}>Ai</Text></Text><Text style={s.drawerCaption}>DriverMemory AI</Text></View><Pressable accessibilityRole="button" accessibilityLabel="Close menu" onPress={onClose} style={s.drawerClose}><Text style={s.drawerCloseText}>×</Text></Pressable></View>
        <Text style={s.drawerSection}>NAVIGATION</Text>{items.map(([key, label]) => <Pressable key={key} accessibilityRole="button" onPress={() => onNavigate(key)} style={s.drawerItem}><Text style={s.drawerItemText}>{label}</Text><Text style={s.drawerChevron}>›</Text></Pressable>)}
        <View style={s.drawerPrivacy}><Text style={s.drawerPrivacyTitle}>Private phone capture</Text><Text style={s.drawerPrivacyText}>Background GPS only during an active trip. No automatic insurer or vehicle sharing.</Text></View>
      </View>
    </View>
  </Modal>;
}

function BottomNav({ screen, onChange }) {
  return <View style={s.bottomNav}>{[
    ['home', '⌂', 'Home'], ['trips', '↝', 'Trips'], ['insights', '▥', 'Insights'], ['profile', '○', 'Profile'],
  ].map(([key, icon, label]) => <Pressable key={key} accessibilityRole="button" onPress={() => onChange(key)} style={s.navItem}>
    <Text style={[s.navIcon, screen === key && s.navActive]}>{icon}</Text><Text style={[s.navLabel, screen === key && s.navActive]}>{label}</Text>
  </Pressable>)}</View>;
}

function PermissionRow({ icon, title, description, value, onChange, disabled = false }) {
  return <View style={s.permissionRow}><View style={s.permissionIcon}><Text style={s.permissionIconText}>{icon}</Text></View>
    <View style={{ flex: 1 }}><Text style={s.permissionTitle}>{title}</Text><Text style={s.permissionDescription}>{description}</Text></View>
    <Switch accessibilityLabel={title} value={value} onValueChange={onChange} disabled={disabled} trackColor={{ false: '#dce3ed', true: '#83b8ff' }} thumbColor={value ? '#0878ff' : '#fff'} />
  </View>;
}

function Page({ children, screen, onChange, header = true, title, back = false, onBack, action, onMenu, menuVisible = false, onCloseMenu, onNavigate }) {
  return <SafeAreaView style={s.safe}>{header && <AppHeader title={title} back={back} onBack={onBack} onMenu={onMenu} action={action} />}
    <ScrollView contentContainerStyle={s.page}>{children}</ScrollView>
    {mainScreens.includes(screen) && <BottomNav screen={screen} onChange={onChange} />}
    <NavigationDrawer visible={menuVisible} onClose={onCloseMenu} onNavigate={onNavigate} />
  </SafeAreaView>;
}

function EmptyCard({ title, body, action, onPress }) {
  return <View style={s.emptyCard}><View style={s.emptyIcon}><Text style={s.emptyIconText}>DRM</Text></View><Text style={s.h2}>{title}</Text><Text style={[s.muted, { textAlign: 'center' }]}>{body}</Text>{action && <Button title={action} onPress={onPress} />}</View>;
}

function ProfilePhotoEditor({ uri, initials, onPick, onRemove, disabled = false }) {
  return <View style={s.photoEditor}><Pressable accessibilityRole="button" accessibilityLabel={uri ? 'Change profile photo' : 'Add profile photo'} disabled={disabled} onPress={onPick} style={s.photoEditorAvatar}>
    {uri ? <Image source={{ uri }} style={s.photoEditorImage} /> : <Text style={s.photoEditorInitials}>{initials || 'DM'}</Text>}
    <View style={s.photoEditBadge}><Text style={s.photoEditBadgeText}>+</Text></View>
  </Pressable><View style={{ flex: 1 }}><Text style={s.photoEditorTitle}>{uri ? 'Change profile photo' : 'Add a profile photo'}</Text><Text style={s.photoEditorBody}>Optional. Stored on this phone in this version.</Text>{uri && <Pressable accessibilityRole="button" disabled={disabled} onPress={onRemove}><Text style={s.photoRemoveText}>Remove photo</Text></Pressable>}</View>
  </View>;
}

function nameParts(displayName) {
  const parts = typeof displayName === 'string' ? displayName.trim().split(/\s+/).filter(Boolean) : [];
  return { firstName: parts.shift() || '', lastName: parts.join(' ') };
}

function tripDistanceKm(value) {
  if (!value?.samples?.length) return 0;
  let meters = 0;
  for (let i = 1; i < value.samples.length; i++) {
    const before = value.samples[i - 1], after = value.samples[i], seconds = (after.t_ms - before.t_ms) / 1000;
    if (seconds > 0 && seconds <= 10 && Number.isFinite(before.speed_mps) && Number.isFinite(after.speed_mps)) meters += ((before.speed_mps + after.speed_mps) / 2) * seconds;
  }
  return meters / 1000;
}

function localHistorySummary(record) {
  const trip = record.trip;
  const summary = summarize(trip);
  const insight = drivingInsights(trip);
  return {
    trip_id: trip.trip_id,
    started_at: new Date(trip.started_at_ms).toISOString(),
    ended_at: new Date(trip.ended_at_ms).toISOString(),
    duration_seconds: summary.duration_seconds,
    distance_m: Math.round(tripDistanceKm(trip) * 1000),
    status: insight.score == null ? 'insufficient_data' : 'ready',
    score: insight.score,
    components: insight.components,
    events: insight.events,
    event_count: insight.events.length,
    reliable_coverage: insight.reliable_coverage,
    raw_sample_count: trip.samples.length,
    mean_speed_kph: summary.mean_speed_kph,
    sync_status: record.syncStatus,
  };
}

function ServerDrivingDashboard({ summary }) {
  if (!summary) return <DrivingDashboard />;
  return <View style={s.dashboard}>
    <View style={s.dashboardHeader}><View style={{ flex: 1 }}><Text style={s.dashboardEyebrow}>YOUR DRIVING MEMORY</Text><Text style={s.dashboardTitle}>Driving snapshot</Text><Text style={s.dashboardMuted}>Saved securely in your DriverMemory account.</Text></View>
      <View style={s.scoreRing}><Text style={s.scoreValue}>{summary.score ?? '—'}</Text><Text style={s.scoreUnit}>/100</Text></View></View>
    <Text style={s.dashboardMuted}>{summary.score == null ? 'Score pending: more reliable driving evidence is needed.' : `Server score · ${summary.score_version || 'current model'}`}</Text>
    <View style={s.metricRow}>{[['Braking', summary.components?.braking], ['Acceleration', summary.components?.acceleration], ['Cornering', summary.components?.cornering]].map(([name, value]) =>
      <View key={name} style={s.metricBox}><Text style={s.metricValue}>{value ?? '—'}</Text><Text style={s.metricName}>{name}</Text></View>)}</View>
    <View style={s.metricRow}><View style={s.smallStat}><Text style={s.smallStatValue}>{Math.round(summary.duration_seconds / 60)} min</Text><Text style={s.dashboardMuted}>Trip time</Text></View><View style={s.smallStat}><Text style={s.smallStatValue}>{Math.round((summary.reliable_coverage || 0) * 100)}%</Text><Text style={s.dashboardMuted}>Reliable GPS</Text></View><View style={s.smallStat}><Text style={s.smallStatValue}>{summary.event_count || 0}</Text><Text style={s.dashboardMuted}>Possible events</Text></View></View>
  </View>;
}

function DriverMemoryApp() {
  const [screen, setScreen] = useState('loading'), [tripTab, setTripTab] = useState('timeline'), [drawerOpen, setDrawerOpen] = useState(false);
  const [onboardingStage, setOnboardingStage] = useState('welcome'), [guestPromptVisible, setGuestPromptVisible] = useState(true);
  const [setupCamera, setSetupCamera] = useState(false), [setupMotion, setSetupMotion] = useState(true), [setupLocation, setSetupLocation] = useState(true), [notificationsOn, setNotificationsOn] = useState(true);
  const [consent, setConsent] = useState(false), [parked, setParked] = useState(false);
  const [phoneMounted, setPhoneMounted] = useState(false);
  const [listening, setListening] = useState(false), [recording, setRecording] = useState(false), [busy, setBusy] = useState(false);
  const [sensorCheck, setSensorCheck] = useState({ gps: false, accelerometer: false, gyroscope: false });
  const [backgroundAccess, setBackgroundAccess] = useState('unknown');
  const [status, setStatus] = useState('Set up while safely parked. An active trip can continue in the background.');
  const [error, setError] = useState(''), [fix, setFix] = useState(null), [gateState, setGateState] = useState({ canConfirm: false, candidate: false });
  const [count, setCount] = useState(0), [latest, setLatest] = useState(null), [mode, setMode] = useState('human');
  const [localTripRecords, setLocalTripRecords] = useState([]), [serverTrips, setServerTrips] = useState([]);
  const [demoPreview, setDemoPreview] = useState(null), [selectedTrip, setSelectedTrip] = useState(null);
  const [cameraOn, setCameraOn] = useState(false), [cameraReady, setCameraReady] = useState(false), [cameraPermission, requestCamera] = useCameraPermissions();
  const [pace, setPace] = useState('balanced');
  const [account, setAccount] = useState(null), [email, setEmail] = useState(''), [password, setPassword] = useState(''), [confirmPassword, setConfirmPassword] = useState(''), [authBusy, setAuthBusy] = useState(false);
  const [authMode, setAuthMode] = useState('signup'), [authReturn, setAuthReturn] = useState('account_choice');
  const [userProfile, setUserProfile] = useState({ firstName: '', lastName: '', photoUri: null });
  const [firstName, setFirstName] = useState(''), [lastName, setLastName] = useState(''), [profilePhotoDraft, setProfilePhotoDraft] = useState(null), [profileBusy, setProfileBusy] = useState(false);
  const [shareConsent, setShareConsent] = useState(false);
  const [syncing, setSyncing] = useState(false), [syncResult, setSyncResult] = useState(null), [serverProfile, setServerProfile] = useState(null);
  const [now, setNow] = useState(Date.now());
  const gate = useRef(new MotionGate()), stopCapture = useRef(null), trip = useRef(null), camera = useRef(null), clipPromise = useRef(null), backgroundActive = useRef(false);
  const captureAbort = useRef(null), syncAbort = useRef(null), erasing = useRef(false), deviceSession = useRef(null), accountRef = useRef(null), syncRunning = useRef(false);
  const captureEpoch = useRef(0), privacyEpoch = useRef(0), storageQueue = useRef(Promise.resolve()), finishing = useRef(false), mounted = useRef(true);
  const persist = action => { const next = storageQueue.current.then(action); storageQueue.current = next.catch(() => {}); return next; };
  const displayError = e => { if (mounted.current) setError(typeof e === 'string' ? e : e.message); };
  const gpsReady = Boolean(gateState.canConfirm && fix && now - fix.t_ms <= 5000 && now >= fix.t_ms - 1000);
  const canStart = !erasing.current && consent && parked && phoneMounted && listening && gpsReady && !busy && !syncing && !recording;
  const startReady = canStart && (!cameraOn || cameraReady);
  const startBlocker = !parked ? 'Confirm “I am safely parked” above.'
    : !phoneMounted ? 'Confirm that the phone is fixed in its support.'
      : !consent ? 'Allow trip recording in foreground and background.'
        : !sensorCheck.gps ? 'Waiting for the first GPS update.'
          : !gpsReady ? 'Keep the mounted phone still while GPS obtains a recent, accurate fix.'
            : cameraOn && !cameraReady ? 'Waiting for the optional camera to become ready.'
              : !startReady ? 'Trip setup is still in progress.' : null;
  const moving = listening && (!fix || now - fix.t_ms > 5000 || fix.t_ms > now + 1000 || !gateState.canConfirm);
  const canReview = !erasing.current && parked && !recording && !busy && !syncing && !moving;

  async function finish(reason = 'Trip complete', save = true) {
    if (finishing.current) return;
    finishing.current = true; captureEpoch.current++;
    captureAbort.current?.abort(); captureAbort.current = null;
    stopCapture.current?.(); stopCapture.current = null;
    const current = trip.current, epoch = privacyEpoch.current;
    trip.current = null;
    if (mounted.current) { setListening(false); setRecording(false); setParked(reason === 'Trip complete'); setPhoneMounted(false); setBusy(true); setGateState({ canConfirm: false, candidate: false }); }
    try {
      let backgroundSamples = [];
      if (current) {
        try { backgroundSamples = await endBackgroundTrip(current.trip_id); }
        catch (backgroundError) { displayError(`Background capture cleanup failed: ${backgroundError.message}`); }
      } else if (!save) {
        await discardBackgroundTrip().catch(() => {});
      }
      backgroundActive.current = false;
      if (clipPromise.current) { camera.current?.stopRecording(); await clipPromise.current; }
      if (current && save && epoch === privacyEpoch.current) {
        current.samples = mergeLocationSamples(backgroundSamples, current.samples, MAX_SAMPLES);
        current.ended_at_ms = Math.min(current.started_at_ms + 14400000, Math.max(Date.now(), current.samples.at(-1)?.t_ms || current.started_at_ms));
        current.interruption = reason === 'Trip complete' ? null : reason;
        await persist(async () => { if (privacyEpoch.current === epoch) await saveLatest(current); });
        const records = await persist(listLocalTrips);
        if (mounted.current && epoch === privacyEpoch.current) {
          setLocalTripRecords(records); setLatest(records[0]?.trip || current); setDemoPreview(null); setSelectedTrip(null); setSyncResult(null); setServerProfile(null);
          if (accountRef.current) setTimeout(() => { void syncPendingTrips(true); }, 0);
        }
      }
      if (mounted.current) { setCameraOn(false); setCameraReady(false); setStatus(reason); setScreen('home'); }
    } catch (e) { displayError(e); }
    finally { finishing.current = false; if (mounted.current) setBusy(erasing.current); }
  }

  useEffect(() => {
    mounted.current = true;
    const loadEpoch = privacyEpoch.current;
    Promise.all([loadSession(), persist(async () => { await recoverInterruptedCapture(); return listLocalTrips(); }).catch(error => { displayError(error); return []; }), loadOnboarding(), loadLocalProfile()]).then(([saved, records, onboarding, localProfile]) => {
      if (!mounted.current || privacyEpoch.current !== loadEpoch) return;
      if (saved) {
        accountRef.current = saved; setAccount(saved);
        const fallback = nameParts(saved.displayName);
        setUserProfile(localProfile?.uid === saved.uid
          ? { firstName: fallback.firstName || localProfile.firstName, lastName: fallback.lastName || localProfile.lastName, photoUri: localProfile.photoUri || saved.photoUrl || null }
          : { ...fallback, photoUri: saved.photoUrl || null });
      }
      const savedTrip = records[0]?.trip || null;
      setLocalTripRecords(records); setLatest(savedTrip);
      setGuestPromptVisible(!saved);
      let stage = onboarding.stage;
      // Existing installations predate the onboarding marker. A saved account
      // or trip proves that the user has already passed the welcome screen.
      if (stage === 'welcome' && (saved || savedTrip)) {
        stage = 'complete';
        void saveOnboarding({ stage, shareConsent: onboarding.shareConsent }).catch(() => {});
      } else if (stage === 'welcome') {
        // Show the welcome artwork once. If the app is closed immediately,
        // resume at the account choice instead of replaying Get Started.
        stage = 'account';
        void saveOnboarding({ stage, shareConsent: onboarding.shareConsent }).catch(() => {});
        setOnboardingStage(stage);
        setShareConsent(onboarding.shareConsent);
        setScreen('welcome');
        return;
      } else if (stage === 'account' && saved) {
        // Authentication can finish just before the onboarding marker write.
        stage = 'setup';
        void saveOnboarding({ stage, shareConsent: onboarding.shareConsent }).catch(() => {});
      }
      setOnboardingStage(stage);
      setShareConsent(onboarding.shareConsent);
      setScreen(stage === 'welcome' ? 'welcome' : stage === 'account' ? 'account_choice' : stage === 'setup' ? 'setup' : 'home');
      if (saved) setTimeout(() => { void syncPendingTrips(true); }, 0);
    }).catch(error => {
      displayError(error);
      if (mounted.current) setScreen('welcome');
    });
    const timer = setInterval(() => setNow(Date.now()), 1000);
    const retryTimer = setInterval(() => {
      if (AppState.currentState === 'active' && accountRef.current) void syncPendingTrips(true, true);
    }, 30_000);
    const interrupt = event => {
      if (event !== 'active') {
        syncAbort.current?.abort(); syncAbort.current = null;
        deviceSession.current = null;
        if (mounted.current) setSyncing(false);
      }
      if (event === 'active' && accountRef.current) setTimeout(() => { void syncPendingTrips(true); }, 0);
      if (event === 'active' && stopCapture.current && !trip.current) {
        void getBackgroundLocationAccess()
          .then(access => { if (mounted.current) setBackgroundAccess(access.granted ? 'granted' : access.unavailable ? 'unavailable' : 'denied'); })
          .catch(() => { if (mounted.current) setBackgroundAccess('denied'); });
      }
      if (event === 'background' && trip.current && mounted.current) {
        setStatus(backgroundActive.current
          ? 'Trip GPS recording continues securely in the background.'
          : 'Background GPS is unavailable. Reopen DriverMemory to continue collecting this trip.');
      }
      if (interruptsCapture(event, Boolean(trip.current)) && stopCapture.current) {
        setParked(false); void finish(`App ${event}: capture stopped`);
      }
    };
    const subscription = AppState.addEventListener('change', interrupt);
    const blurSubscription = AppState.addEventListener('blur', () => interrupt('blur'));
    return () => { mounted.current = false; captureEpoch.current++; privacyEpoch.current++; captureAbort.current?.abort(); syncAbort.current?.abort(); clearInterval(timer); clearInterval(retryTimer); subscription.remove(); blurSubscription.remove(); stopCapture.current?.(); camera.current?.stopRecording(); };
  }, []);

  function rememberOnboarding(stage, nextScreen, nextShareConsent = shareConsent) {
    setOnboardingStage(stage);
    setShareConsent(nextShareConsent);
    setScreen(nextScreen);
    void saveOnboarding({ stage, shareConsent: nextShareConsent }).catch(displayError);
  }

  function openAuth(mode, returnTo = 'profile') {
    setAuthMode(mode);
    setAuthReturn(returnTo);
    setPassword('');
    setConfirmPassword('');
    if (mode === 'signup') { setFirstName(''); setLastName(''); setProfilePhotoDraft(null); }
    setError('');
    setScreen('auth');
  }

  async function detect() {
    if (!consent || !parked || busy || syncing || erasing.current) return;
    captureAbort.current?.abort();
    const controller = new AbortController(); captureAbort.current = controller;
    const epoch = ++captureEpoch.current; setBusy(true); setError(''); setFix(null); setSensorCheck({ gps: false, accelerometer: false, gyroscope: false }); gate.current = new MotionGate();
    try {
      const stop = await startCapture({
        signal: controller.signal,
        onWarning: message => { if (captureEpoch.current === epoch) displayError(message); },
        onMotion: (time, accel, gyro, source) => {
          if (captureEpoch.current !== epoch || !mounted.current) return;
          gate.current.motion(time, accel, gyro);
          if (source) setSensorCheck(current => current[source] ? current : { ...current, [source]: true });
        },
        onFix: sample => {
          if (captureEpoch.current !== epoch || !mounted.current) return;
          const time = Date.now();
          setSensorCheck(current => current.gps ? current : { ...current, gps: true });
          setFix(sample); setGateState(gate.current.update(sample, time));
          const t = trip.current, lastTime = t?.samples.at(-1)?.t_ms ?? -1;
          if (t && sample.t_ms >= t.started_at_ms && sample.t_ms > lastTime && sample.t_ms <= time + 1000 && time - sample.t_ms <= 5000) {
            if (t.samples.length >= MAX_SAMPLES || time - t.started_at_ms >= 4 * 3600000) { void finish('Capture sample/time limit reached'); return; }
            t.samples.push(sample); t.ended_at_ms = Math.max(time, sample.t_ms); setCount(t.samples.length);
          }
        }
      });
      try {
        // Android requires foreground permission before it can open the
        // system screen for "Allow all the time" background access.
        const access = await requestBackgroundLocationAccess();
        if (captureEpoch.current !== epoch || controller.signal.aborted) { stop(); return; }
        setBackgroundAccess(access.granted ? 'granted' : access.unavailable ? 'unavailable' : 'denied');
      } catch {
        if (captureEpoch.current === epoch) setBackgroundAccess('denied');
      }
      if (captureEpoch.current !== epoch || !mounted.current) { stop(); return; }
      stopCapture.current = stop; setListening(true); setStatus('Listening locally. Nothing is saved until you confirm a driver trip.');
    } catch (e) { if (e.name !== 'AbortError' && captureEpoch.current === epoch) displayError(e); }
    finally { if (mounted.current && captureEpoch.current === epoch) setBusy(false); }
  }

  async function startTrip() {
    if (!canStart || erasing.current) return;
    const t = newTrip(Crypto.randomUUID(), Date.now(), mode, phoneMounted), epoch = privacyEpoch.current, capture = captureEpoch.current;
    setBusy(true); setError('');
    let backgroundStarted = false;
    try {
      const active = await beginBackgroundTrip(t);
      if (privacyEpoch.current !== epoch || captureEpoch.current !== capture || erasing.current) { await discardBackgroundTrip(); if (mounted.current) setBusy(false); return; }
      backgroundStarted = active;
      backgroundActive.current = active;
      setBackgroundAccess(active ? 'granted' : 'unavailable');
      if (!active) displayError('Background recording is unavailable in this client. Keep DriverMemory open for this trip.');
    } catch (backgroundError) {
      backgroundActive.current = false;
      setBackgroundAccess('denied');
      displayError(`Background recording is unavailable: ${backgroundError.message}. Keep DriverMemory open for this trip.`);
    }
    if (privacyEpoch.current !== epoch || captureEpoch.current !== capture || erasing.current) { await discardBackgroundTrip().catch(() => {}); if (mounted.current) setBusy(false); return; }
    trip.current = t; setRecording(true); setCount(0); setBusy(false); setStatus(backgroundStarted
      ? 'Recording locally. GPS continues if the screen locks. Keep your attention on the road.'
      : 'Recording while DriverMemory stays open. Keep your attention on the road.');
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
    privacyEpoch.current++; captureAbort.current?.abort(); syncAbort.current?.abort(); syncAbort.current = null;
    deviceSession.current = null;
    setConsent(false); setPhoneMounted(false); setCameraOn(false); setLatest(null); setLocalTripRecords([]); setDemoPreview(null); setSelectedTrip(null); setSyncing(false); setSyncResult(null); setServerProfile(null);
    try {
      await finish('Consent revoked. Capture stopped.', false);
      // An earlier finish() may already be waiting for this same camera operation.
      // Do not announce deletion while a late clip can still be arriving.
      if (clipPromise.current) await clipPromise.current;
      await persist(clearLocal);
      if (mounted.current) setStatus(accountRef.current
        ? 'Offline files were removed from this phone. Synced trip history remains available in your account.'
        : 'Local trips, clips and exports were deleted from this phone.');
    } catch (e) { displayError(e); }
    finally { erasing.current = false; if (mounted.current) setBusy(false); }
  }
  async function cameraToggle(value) {
    if (!parked || recording || moving || busy || syncing) return;
    if (!value) { setCameraOn(false); setCameraReady(false); return; }
    const epoch = privacyEpoch.current;
    const capture = captureEpoch.current;
    const permission = await requestCamera();
    if (epoch !== privacyEpoch.current || capture !== captureEpoch.current || AppState.currentState !== 'active') return;
    if (permission.granted) setCameraOn(true); else displayError('Camera permission declined. Telemetry capture still works.');
  }
  async function updateLatest(value) {
    const epoch = privacyEpoch.current;
    try {
      await persist(async () => { if (privacyEpoch.current === epoch) await saveLatest(value); });
      const records = await persist(listLocalTrips);
      if (privacyEpoch.current === epoch) {
        setLocalTripRecords(records); setLatest(records[0]?.trip || value);
        setSelectedTrip(current => current?.trip_id === value.trip_id ? { ...current, trip: value, summary: localHistorySummary({ trip: value, syncStatus: 'pending' }), syncStatus: 'pending' } : current);
        if (accountRef.current) setTimeout(() => { void syncPendingTrips(true); }, 0);
      }
    } catch (e) { displayError(e); }
  }
  async function exportValue(value, filename) {
    if (!canReview) return;
    const epoch = privacyEpoch.current;
    try { await persist(async () => { if (privacyEpoch.current === epoch) await shareJSON(value, filename); }); } catch (e) { displayError(e); }
  }
  async function syncPendingTrips(silent = false, pendingOnly = false) {
    if (syncRunning.current || !accountRef.current || !API_ORIGIN || erasing.current) return;
    syncRunning.current = true;
    const controller = new AbortController(); syncAbort.current?.abort(); syncAbort.current = controller;
    const timeout = setTimeout(() => controller.abort(), 60_000);
    setSyncing(true); setError(''); setSyncResult(null); setServerProfile(null);
    try {
      const queued = await persist(pendingTrips);
      if (pendingOnly && !queued.length) return;
      const device = await ensureDeviceSession(controller.signal);
      let uploaded = 0;
      for (const record of queued) {
        if (controller.signal.aborted) break;
        await persist(() => markTripSyncState(record.trip.trip_id, 'uploading'));
        try {
          const result = await syncPhoneTrip({ apiOrigin: API_ORIGIN, driverId: device.driverId, token: device.token, trip: record.trip, signal: controller.signal });
          await persist(() => markTripSyncState(record.trip.trip_id, 'uploaded', { serverTrip: result.trip }));
          uploaded += 1;
          if (mounted.current && syncAbort.current === controller) setSyncResult(result);
        } catch (tripError) {
          await persist(() => markTripSyncState(record.trip.trip_id, 'failed', { error: tripError.message }));
          throw tripError;
        }
      }
      const history = await fetchAllTrips({ apiOrigin: API_ORIGIN, driverId: device.driverId, token: device.token, signal: controller.signal });
      if (!mounted.current || syncAbort.current !== controller) return;
      setServerTrips(history);
      const refreshed = await persist(listLocalTrips);
      setLocalTripRecords(refreshed); setLatest(refreshed[0]?.trip || null);
      setStatus(uploaded ? `${uploaded} trip${uploaded === 1 ? '' : 's'} synced securely.` : 'Trip history is up to date.');
      try {
        const profile = await fetchDriverProfile({ apiOrigin: API_ORIGIN, driverId: device.driverId, token: device.token, signal: controller.signal });
        if (mounted.current && syncAbort.current === controller) setServerProfile(profile);
      } catch (profileError) {
        if (profileError?.name !== 'AbortError' && profileError?.status !== 404) displayError(`Trip synced, but profile refresh failed: ${profileError.message}`);
      }
    } catch (e) {
      if (e?.status === 401 || e?.status === 403) deviceSession.current = null;
      const refreshed = await persist(listLocalTrips).catch(() => []);
      if (mounted.current) setLocalTripRecords(refreshed);
      if (!silent) {
        if (e?.name === 'AbortError') displayError('DriverMemory sync stopped before completion. Saved trips will retry automatically.');
        else displayError(e);
      } else if (mounted.current) setStatus('Trips are safe on this phone and will sync automatically when the connection returns.');
    } finally {
      clearTimeout(timeout);
      if (syncAbort.current === controller) syncAbort.current = null;
      syncRunning.current = false;
      if (mounted.current) setSyncing(false);
    }
  }
  async function freshIdToken() {
    const [idToken, session] = await validIdToken({ apiKey: FIREBASE_API_KEY, session: accountRef.current });
    if (session !== accountRef.current) {
      accountRef.current = session;
      if (mounted.current) setAccount(session);
      await saveSession(session).catch(() => {});
    }
    return idToken;
  }
  async function ensureDeviceSession(signal) {
    const cached = deviceSession.current;
    if (cached && cached.expiresAtMs - 60_000 > Date.now()) return cached;
    const idToken = await freshIdToken();
    const session = await createMobileSession({ apiOrigin: API_ORIGIN, idToken, grantConsent: true, platform: Platform.OS, appVersion: APP_VERSION, signal });
    if (!session.consentActive) throw new Error('Secure trip storage could not be enabled for this account.');
    deviceSession.current = session;
    return session;
  }
  async function chooseProfilePhoto() {
    if (profileBusy || authBusy) return;
    setError('');
    try {
      const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!permission.granted) throw new Error('Photo library access is needed to choose an optional profile photo.');
      const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], allowsEditing: true, aspect: [1, 1], quality: 0.75 });
      if (!result.canceled && result.assets?.[0]?.uri) setProfilePhotoDraft(result.assets[0].uri);
    } catch (e) { displayError(e); }
  }
  async function authenticate(kind) {
    if (authBusy) return;
    setAuthBusy(true); setError('');
    try {
      if (kind === 'signup' && password !== confirmPassword) throw new Error('Passwords do not match.');
      const cleanFirstName = firstName.trim(), cleanLastName = lastName.trim();
      if (kind === 'signup' && (!cleanFirstName || !cleanLastName)) throw new Error('Enter your first and last name.');
      const session = await (kind === 'signup' ? signUp : signIn)({ apiKey: FIREBASE_API_KEY, email, password, displayName: kind === 'signup' ? `${cleanFirstName} ${cleanLastName}` : undefined });
      await saveSession(session);
      let nextProfile, profileWarning = '';
      if (kind === 'signup') {
        nextProfile = { firstName: cleanFirstName, lastName: cleanLastName, photoUri: null };
        try { nextProfile = await saveLocalProfile({ uid: session.uid, firstName: cleanFirstName, lastName: cleanLastName, photoSourceUri: profilePhotoDraft, previousPhotoUri: null }); }
        catch (photoError) { profileWarning = `Account created, but the optional photo could not be saved: ${photoError.message}`; }
      } else {
        const localProfile = await loadLocalProfile();
        const fallback = nameParts(session.displayName);
        nextProfile = localProfile?.uid === session.uid
          ? { firstName: fallback.firstName || localProfile.firstName, lastName: fallback.lastName || localProfile.lastName, photoUri: localProfile.photoUri || session.photoUrl || null }
          : { ...fallback, photoUri: session.photoUrl || null };
      }
      accountRef.current = session; deviceSession.current = null;
      if (mounted.current) {
        setAccount(session); setUserProfile(nextProfile); setPassword(''); setConfirmPassword(''); setProfilePhotoDraft(null); setGuestPromptVisible(false);
        setShareConsent(true);
        setStatus(profileWarning || (kind === 'signup' ? 'Account created. Your saved trips will sync automatically.' : 'Signed in. Your saved trips will sync automatically.'));
        const completingFirstRun = authReturn === 'account_choice';
        rememberOnboarding(completingFirstRun ? 'setup' : 'complete', completingFirstRun ? 'setup' : authReturn, true);
        setTimeout(() => { void syncPendingTrips(true); }, 0);
      }
    } catch (e) { displayError(e); }
    finally { if (mounted.current) setAuthBusy(false); }
  }
  async function resetPassword() {
    try { await sendPasswordReset({ apiKey: FIREBASE_API_KEY, email }); setStatus('Password reset email sent.'); }
    catch (e) { displayError(e); }
  }
  async function signOut() {
    syncAbort.current?.abort(); syncAbort.current = null; deviceSession.current = null; accountRef.current = null;
    await clearSession().catch(() => {});
    setAccount(null); setUserProfile({ firstName: '', lastName: '', photoUri: null }); setShareConsent(false); setServerTrips([]); setGuestPromptVisible(true); setSyncResult(null); setServerProfile(null); setStatus('Signed out. Unsynced trips remain safely queued on this phone.');
    void saveOnboarding({ stage: 'complete', shareConsent: false }).catch(() => {});
  }
  async function deleteAccount() {
    if (!accountRef.current || authBusy) return;
    setAuthBusy(true); setError('');
    try {
      const deletedUid = accountRef.current.uid;
      const idToken = await freshIdToken();
      if (API_ORIGIN) await deleteMobileAccount({ apiOrigin: API_ORIGIN, idToken });
      await deleteFirebaseUser({ apiKey: FIREBASE_API_KEY, idToken });
      await clearLocalProfile(deletedUid).catch(() => {});
      await signOut();
      await erase();
      if (mounted.current) setStatus('Your account, synced trips and local data have been deleted.');
    } catch (e) {
      displayError(e.code === 'CREDENTIAL_TOO_OLD_LOGIN_AGAIN' ? 'Your synced data was deleted. Sign in again, then tap Delete my account to finish removing your login.' : e);
    } finally { if (mounted.current) setAuthBusy(false); }
  }
  function confirmDeleteAccount() {
    Alert.alert('Delete account?', 'This permanently deletes your DriverMemory account, all synced trips and your profile. This cannot be undone.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => { void deleteAccount(); } },
    ]);
  }
  function openProfileEditor() {
    const fallback = nameParts(account?.displayName);
    setFirstName(userProfile.firstName || fallback.firstName);
    setLastName(userProfile.lastName || fallback.lastName);
    setProfilePhotoDraft(userProfile.photoUri || account?.photoUrl || null);
    setError('');
    setScreen('edit_profile');
  }
  async function saveProfileEdits() {
    if (!accountRef.current || profileBusy) return;
    const cleanFirstName = firstName.trim(), cleanLastName = lastName.trim();
    if (!cleanFirstName || !cleanLastName) { displayError('Enter your first and last name.'); return; }
    setProfileBusy(true); setError('');
    try {
      await freshIdToken();
      const updatedSession = await updateFirebaseProfile({ apiKey: FIREBASE_API_KEY, session: accountRef.current, displayName: `${cleanFirstName} ${cleanLastName}` });
      await saveSession(updatedSession);
      accountRef.current = updatedSession;
      if (mounted.current) setAccount(updatedSession);
      const localProfile = await saveLocalProfile({ uid: updatedSession.uid, firstName: cleanFirstName, lastName: cleanLastName, photoSourceUri: profilePhotoDraft, previousPhotoUri: userProfile.photoUri });
      if (mounted.current) { setAccount(updatedSession); setUserProfile(localProfile); setProfilePhotoDraft(null); setStatus('Profile updated.'); setScreen('profile'); }
    } catch (e) { displayError(e); }
    finally { if (mounted.current) setProfileBusy(false); }
  }
  async function completeSetup() {
    setBusy(true); setError('');
    setConsent(setupMotion && setupLocation);
    try {
      if (setupCamera) {
        const permission = await requestCamera();
        if (permission.granted) setCameraOn(true);
        else displayError('Camera permission declined. You can still use GPS and motion sensors.');
      }
    } catch (e) { displayError(e); }
    finally { if (mounted.current) { setBusy(false); rememberOnboarding('complete', 'home', shareConsent); } }
  }
  function showDemo() {
    if (busy || syncing || recording || listening || erasing.current) return;
    setDemoPreview(demoTrip()); setSelectedTrip(null); setParked(true); setPhoneMounted(false); setSyncResult(null); setServerProfile(null); setError('');
    setStatus('Synthetic demo preview opened. Your real trip history is unchanged.');
    setScreen('home');
  }
  const localIds = new Set(localTripRecords.map(record => record.trip.trip_id));
  const historyItems = [
    ...localTripRecords.map(record => ({
      trip_id: record.trip.trip_id,
      trip: record.trip,
      summary: record.serverTrip || localHistorySummary(record),
      syncStatus: record.syncStatus,
      lastSyncError: record.lastSyncError,
    })),
    ...serverTrips.filter(item => !localIds.has(item.trip_id)).map(summary => ({ trip_id: summary.trip_id, trip: null, summary, syncStatus: 'uploaded', lastSyncError: null })),
  ].sort((a, b) => Date.parse(b.summary.started_at) - Date.parse(a.summary.started_at));
  const latestHistoryItem = historyItems[0] || null;
  const visibleTrip = demoPreview || latestHistoryItem?.trip || null;
  const visibleServerSummary = demoPreview || visibleTrip ? null : latestHistoryItem?.summary || null;
  const stats = visibleTrip ? summarize(visibleTrip) : null;
  const insights = visibleTrip ? drivingInsights(visibleTrip) : null;
  const serverConfidence = serverProfile?.behavioral_embedding?.confidence;

  const distanceKm = tripDistanceKm(visibleTrip);
  const tripCount = historyItems.length;
  const totalDistanceKm = historyItems.reduce((total, item) => total + (item.summary.distance_m || 0), 0) / 1000;
  const totalDriveMinutes = Math.round(historyItems.reduce((total, item) => total + (item.summary.duration_seconds || 0), 0) / 60);
  const pendingCount = localTripRecords.filter(record => record.syncStatus !== 'uploaded').length;
  const detailItem = selectedTrip || (demoPreview ? { trip_id: demoPreview.trip_id, trip: demoPreview, summary: localHistorySummary({ trip: demoPreview, syncStatus: 'demo' }), syncStatus: 'demo' } : latestHistoryItem);
  const detailTrip = detailItem?.trip || null;
  const detailSummary = detailItem?.summary || null;
  const detailStats = detailTrip ? summarize(detailTrip) : null;
  const detailInsights = detailTrip ? drivingInsights(detailTrip) : null;
  const menuProps = {
    onMenu: () => setDrawerOpen(true), menuVisible: drawerOpen, onCloseMenu: () => setDrawerOpen(false),
    onNavigate: destination => { setDrawerOpen(false); setScreen(destination); },
  };
  const activeScore = visibleTrip ? insights?.score : visibleServerSummary?.score;
  const activeComponents = visibleTrip ? insights?.components : visibleServerSummary?.components;
  const coachText = activeScore == null
    ? 'Complete a reliable trip or open the demo to reveal personalized driving insights.'
    : (activeComponents?.braking ?? 0) >= (activeComponents?.acceleration ?? 0)
      ? `Your braking smoothness is your strongest signal at ${activeComponents?.braking ?? '—'}/100.`
      : `Your acceleration smoothness is your strongest signal at ${activeComponents?.acceleration ?? '—'}/100.`;
  const liveTrip = recording ? trip.current : null;
  const liveInsights = liveTrip ? drivingInsights(liveTrip) : null;
  const liveLastEvent = liveInsights?.events.at(-1) || null;
  const liveDurationSeconds = liveTrip ? Math.max(0, Math.round((now - liveTrip.started_at_ms) / 1000)) : 0;
  const liveMinutes = String(Math.floor(liveDurationSeconds / 60)).padStart(2, '0');
  const liveSeconds = String(liveDurationSeconds % 60).padStart(2, '0');
  const liveSpeedKph = Number.isFinite(fix?.speed_mps) ? Math.max(0, Math.round(fix.speed_mps * 3.6)) : 0;
  const liveGpsLabel = !fix ? 'Waiting' : fix.accuracy_m <= 10 ? 'Strong' : fix.accuracy_m <= 20 ? 'Fair' : 'Weak';
  const profileFullName = [userProfile.firstName, userProfile.lastName].filter(Boolean).join(' ') || account?.displayName || '';
  const profileInitials = profileFullName ? profileFullName.split(/\s+/).slice(0, 2).map(value => value[0]).join('').toUpperCase() : 'DM';
  const draftInitials = [firstName, lastName].filter(Boolean).map(value => value.trim()[0]).filter(Boolean).slice(0, 2).join('').toUpperCase() || 'DM';

  if (screen === 'loading') return <SafeAreaView style={s.loadingScreen}>
    <View style={s.loadingMark}><Text style={s.loadingMarkText}>DRM</Text></View>
    <Text style={s.loadingBrand}>DriverMemory AI</Text>
  </SafeAreaView>;

  if (screen === 'welcome') return <SafeAreaView style={s.welcome}>
    <View style={s.welcomeBrand}><Text style={s.logoDark}>DRM</Text><Text style={s.logoBlue}>Ai</Text><Text style={s.logoCaption}>DriverMemory AI</Text></View>
    <View style={s.welcomeCopy}><Text style={s.welcomeTitle}>Drive Smarter</Text><Text style={s.welcomeSubtitle}>Your Driving Memory.{ '\n' }Powered by AI.</Text>
      <Text style={s.welcomeBody}>DriverMemory remembers your drives, uncovers useful patterns, and helps you understand your driving.</Text></View>
    <ImageBackground source={require('./assets/onboarding-car-wide.png')} resizeMode="cover" style={s.roadScene} imageStyle={s.roadImage}><View style={s.roadShade} /></ImageBackground>
    <View style={s.welcomeFooter}><Button title="Get Started  →" onPress={() => rememberOnboarding('account', 'account_choice', shareConsent)} />
      <View style={s.dots}><View style={s.dotActive} /><View style={s.dot} /><View style={s.dot} /></View>
      <Text style={s.welcomeTagline}>SAFER DRIVERS. BRIGHTER JOURNEYS.</Text></View>
  </SafeAreaView>;

  if (screen === 'account_choice') return <SafeAreaView style={s.onboardingScreen}>
    <View style={s.setupHeader}><Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={() => setScreen('welcome')}><Text style={s.backText}>‹</Text></Pressable>
      <View style={s.progress}><View style={s.progressActive} /><View style={s.progressIdle} /><View style={s.progressIdle} /></View>
      <Pressable accessibilityRole="button" onPress={() => rememberOnboarding('setup', 'setup', false)}><Text style={s.skipText}>Skip</Text></Pressable></View>
    <ScrollView contentContainerStyle={s.accountChoicePage}>
      <View style={s.accountHero}><Text style={s.accountEyebrow}>YOUR DRIVING MEMORY</Text><Text style={s.accountHeroTitle}>Choose how you want to begin</Text><Text style={s.accountHeroBody}>You can create an account now or explore DriverMemory first. Recording a trip does not require an account.</Text></View>

      <View style={s.syncChoiceCard}><Text style={s.h2}>How your trips are saved</Text>
        <Text style={s.body}>With an account, completed trips sync automatically to your private DriverMemory history. If the connection is unavailable, they wait safely on this phone and retry later.</Text>
        <Text style={s.muted}>This version sends trip timing, speed, GPS accuracy, heading and phone motion evidence. Active trips can continue in the background. It does not send route coordinates, video or microphone recordings.</Text>
      </View>

      <View style={s.accountActions}><Button title="Create my account" onPress={() => openAuth('signup', 'account_choice')} />
        <Button title="I already have an account" secondary onPress={() => openAuth('signin', 'account_choice')} />
        <Pressable accessibilityRole="button" onPress={() => rememberOnboarding('setup', 'setup', false)} style={s.textButton}><Text style={s.textButtonTitle}>Explore without an account</Text><Text style={s.textButtonCaption}>You can create one later from Home or Profile.</Text></Pressable>
      </View>
    </ScrollView>
  </SafeAreaView>;

  if (screen === 'auth') return <SafeAreaView style={s.authScreen}>
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={s.authHeader}><Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={() => { setError(''); setScreen(authReturn); }} style={s.authBack}><Text style={s.backText}>‹</Text></Pressable><Text style={s.authHeaderBrand}>DRM <Text style={s.logoBlueSmall}>Ai</Text></Text><View style={s.authBack} /></View>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={s.authPage}>
        <View style={s.authIntro}><View style={s.authIcon}><Text style={s.authIconText}>{authMode === 'signup' ? '+' : '→'}</Text></View><Text style={s.authTitle}>{authMode === 'signup' ? 'Create your account' : 'Welcome back'}</Text><Text style={s.authSubtitle}>{authMode === 'signup' ? 'Save your identity and build a private driving profile across devices.' : 'Sign in to access your DriverMemory profile and sync controls.'}</Text></View>
        <View style={s.authCard}>
          {authMode === 'signup' && <><ProfilePhotoEditor uri={profilePhotoDraft} initials={draftInitials} onPick={chooseProfilePhoto} onRemove={() => setProfilePhotoDraft(null)} disabled={authBusy} />
            <View style={s.nameFields}><View style={{ flex: 1 }}><Text style={s.fieldLabel}>First name</Text><TextInput accessibilityLabel="First name" value={firstName} onChangeText={setFirstName} autoCapitalize="words" textContentType="givenName" autoComplete="name-given" placeholder="First name" placeholderTextColor="#8a96a8" style={s.authInput} /></View><View style={{ flex: 1 }}><Text style={s.fieldLabel}>Last name</Text><TextInput accessibilityLabel="Last name" value={lastName} onChangeText={setLastName} autoCapitalize="words" textContentType="familyName" autoComplete="name-family" placeholder="Last name" placeholderTextColor="#8a96a8" style={s.authInput} /></View></View>
          </>}
          <Text style={s.fieldLabel}>Email address</Text>
          <TextInput accessibilityLabel="Email" value={email} onChangeText={setEmail} autoCapitalize="none" autoCorrect={false} keyboardType="email-address" textContentType="emailAddress" autoComplete="email" placeholder="you@example.com" placeholderTextColor="#8a96a8" style={s.authInput} />
          <Text style={s.fieldLabel}>Password</Text>
          <TextInput accessibilityLabel="Password" value={password} onChangeText={setPassword} secureTextEntry textContentType={authMode === 'signup' ? 'newPassword' : 'password'} autoComplete={authMode === 'signup' ? 'new-password' : 'current-password'} placeholder="At least 8 characters" placeholderTextColor="#8a96a8" style={s.authInput} />
          {authMode === 'signup' && <><Text style={s.fieldLabel}>Confirm password</Text><TextInput accessibilityLabel="Confirm password" value={confirmPassword} onChangeText={setConfirmPassword} secureTextEntry textContentType="newPassword" autoComplete="new-password" placeholder="Enter your password again" placeholderTextColor="#8a96a8" style={s.authInput} /></>}
          <View style={s.authConsentRow}><View style={[s.authConsentIcon, s.authConsentIconActive]}><Text style={[s.authConsentIconText, s.authConsentIconTextActive]}>✓</Text></View><View style={{ flex: 1 }}><Text style={s.authConsentTitle}>Private trip history</Text><Text style={s.authConsentBody}>Completed trips sync automatically while you are signed in. Offline trips wait on this phone and retry when the app reconnects.</Text></View></View>
          {!FIREBASE_API_KEY && <Text accessibilityRole="alert" style={s.error}>Account sign-in is not configured in this local app session. Restart Expo after adding the public Firebase configuration.</Text>}
          {!!error && <Text accessibilityRole="alert" style={s.error}>{error}</Text>}
          <Button title={authBusy ? 'Please wait…' : authMode === 'signup' ? 'Create account' : 'Sign in'} disabled={authBusy || !FIREBASE_API_KEY} onPress={() => authenticate(authMode)} />
          {authMode === 'signin' && <Pressable accessibilityRole="button" disabled={authBusy} onPress={resetPassword} style={s.forgotButton}><Text style={s.forgotText}>Forgot password?</Text></Pressable>}
        </View>
        <Pressable accessibilityRole="button" onPress={() => { setError(''); setPassword(''); setConfirmPassword(''); setAuthMode(authMode === 'signup' ? 'signin' : 'signup'); }} style={s.authSwitch}><Text style={s.authSwitchText}>{authMode === 'signup' ? 'Already have an account? ' : 'New to DriverMemory? '}<Text style={s.authSwitchLink}>{authMode === 'signup' ? 'Sign in' : 'Create account'}</Text></Text></Pressable>
        <Text style={s.authLegal}>Your email is used for authentication. Your trips are stored in your private DriverMemory account and are not shared with insurers or vehicle companies.</Text>
      </ScrollView>
    </KeyboardAvoidingView>
  </SafeAreaView>;

  if (screen === 'edit_profile') return <SafeAreaView style={s.authScreen}>
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={s.authHeader}><Pressable accessibilityRole="button" accessibilityLabel="Back to profile" onPress={() => { setError(''); setProfilePhotoDraft(null); setScreen('profile'); }} style={s.authBack}><Text style={s.backText}>‹</Text></Pressable><Text style={s.authHeaderBrand}>Edit profile</Text><View style={s.authBack} /></View>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={s.editProfilePage}>
        <View style={s.editProfileHero}><Text style={s.accountEyebrow}>PERSONAL DETAILS</Text><Text style={s.editProfileTitle}>Make this profile yours</Text><Text style={s.editProfileBody}>Your name is attached to your Firebase account. The optional photo remains on this phone for now.</Text></View>
        <View style={s.authCard}><ProfilePhotoEditor uri={profilePhotoDraft} initials={draftInitials} onPick={chooseProfilePhoto} onRemove={() => setProfilePhotoDraft(null)} disabled={profileBusy} />
          <Text style={s.fieldLabel}>First name</Text><TextInput accessibilityLabel="First name" value={firstName} onChangeText={setFirstName} autoCapitalize="words" textContentType="givenName" autoComplete="name-given" placeholder="First name" placeholderTextColor="#8a96a8" style={s.authInput} />
          <Text style={s.fieldLabel}>Last name</Text><TextInput accessibilityLabel="Last name" value={lastName} onChangeText={setLastName} autoCapitalize="words" textContentType="familyName" autoComplete="name-family" placeholder="Last name" placeholderTextColor="#8a96a8" style={s.authInput} />
          {!!error && <Text accessibilityRole="alert" style={s.error}>{error}</Text>}
          <Button title={profileBusy ? 'Saving…' : 'Save profile'} disabled={profileBusy} onPress={saveProfileEdits} />
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  </SafeAreaView>;

  if (screen === 'setup') return <SafeAreaView style={s.safe}>
    <View style={s.setupHeader}><Pressable onPress={() => rememberOnboarding('account', 'account_choice', shareConsent)}><Text style={s.backText}>‹</Text></Pressable>
      <View style={s.progress}><View style={s.progressActive} /><View style={s.progressActive} /><View style={s.progressIdle} /></View>
      <Pressable onPress={() => { setConsent(false); setCameraOn(false); rememberOnboarding('complete', 'home', shareConsent); }}><Text style={s.skipText}>Skip</Text></Pressable></View>
    <ScrollView contentContainerStyle={s.setupPage}>
      <Text style={s.setupTitle}>Let’s get you set up</Text><Text style={s.setupSubtitle}>Choose the features you want to use. System permission prompts appear when needed.</Text>
      <PermissionRow icon="▣" title="Camera" description="Optional silent road clip for manual review." value={setupCamera} onChange={setSetupCamera} />
      <PermissionRow icon="⌁" title="Motion & Activity" description="Measures phone movement for trip evidence." value={setupMotion} onChange={setSetupMotion} />
      <PermissionRow icon="⌖" title="Location" description="Uses speed and heading during a trip, including in the background." value={setupLocation} onChange={setSetupLocation} />
      <PermissionRow icon="♢" title="Notifications" description="Preference for future trip summaries and alerts." value={notificationsOn} onChange={setNotificationsOn} />
      <View style={s.privacyBanner}><View style={s.permissionIcon}><Text style={s.permissionIconText}>◇</Text></View><View style={{ flex: 1 }}><Text style={s.permissionTitle}>Your privacy matters</Text><Text style={s.permissionDescription}>Background GPS runs only during a trip you start and stops when you end it. Route coordinates are discarded and never uploaded.</Text></View></View>
      {!!error && <Text accessibilityRole="alert" style={s.error}>{error}</Text>}
    </ScrollView>
    <View style={s.setupFooter}><Button title={busy ? 'Preparing…' : 'Continue  →'} disabled={busy} onPress={completeSetup} /></View>
  </SafeAreaView>;

  if (screen === 'guide') return <Page screen={screen} title="How to record a trip" back onBack={() => setScreen('home')}>
    <View style={s.guideHero}><Text style={s.dashboardEyebrow}>REAL PHONE CAPTURE</Text><Text style={s.guideTitle}>From parked to driving data</Text><Text style={s.dashboardMuted}>Set everything up before moving. Once the trip starts, the driver should not touch the phone.</Text></View>
    {[
      ['1', 'Fix the phone securely', 'Place the phone on a rigid support with a clear GPS signal. Stay safely parked.'],
      ['2', 'Confirm the checklist', 'Open Trip Recorder and confirm that you are parked, the phone is fixed, and local collection is allowed.'],
      ['3', 'Enable trip detection', 'The app checks GPS, accelerometer, gyroscope, and background permission. It does not save a driver trip yet.'],
      ['4', 'Wait for GPS readiness', 'A few recent, accurate GPS readings and a still phone are required. This usually takes a few seconds but can take longer indoors.'],
      ['5', 'Start before moving', 'When the Start trip button becomes available, press it while still parked, then begin driving.'],
      ['6', 'Drive without touching the phone', 'The active trip continues if the screen locks or DriverMemory moves to the background. Android shows a persistent recording notification.'],
      ['7', 'Stop after parking', 'Park safely, stop the capture, then review the dashboard, score, events, and export controls.'],
    ].map(([number, title, body]) => <View key={number} style={s.guideStep}><View style={s.guideNumber}><Text style={s.guideNumberText}>{number}</Text></View><View style={{ flex: 1 }}><Text style={s.permissionTitle}>{title}</Text><Text style={s.permissionDescription}>{body}</Text></View></View>)}
    <View style={s.card}><Text style={s.h2}>What is collected?</Text><Text style={s.body}>GPS speed, heading and accuracy; accelerometer and gyroscope summaries; timestamps; and an optional silent road clip. During an active trip, background GPS preserves continuity without retaining route coordinates.</Text></View>
    <Button title="Open Trip Recorder" onPress={() => setScreen('capture')} />
  </Page>;

  if (screen === 'capture') return <Page screen={screen} title="Trip Recorder" back onBack={() => setScreen('home')}>
    <View style={s.captureHero}><Text style={s.dashboardEyebrow}>SECURE PHONE CAPTURE</Text><Text style={s.captureTitle}>{recording ? 'Trip in progress' : 'Ready when parked'}</Text><Text style={s.dashboardMuted}>{status}</Text>
      {recording && <><View style={s.liveMetricRow}><View style={s.liveMetricPrimary}><Text style={s.liveMetricValue}>{liveSpeedKph}</Text><Text style={s.liveMetricUnit}>km/h</Text></View><View style={s.liveMetric}><Text style={s.liveMetricSmallValue}>{liveMinutes}:{liveSeconds}</Text><Text style={s.liveMetricUnit}>duration</Text></View><View style={s.liveMetric}><Text style={s.liveMetricSmallValue}>{liveInsights?.events.length || 0}</Text><Text style={s.liveMetricUnit}>possible events</Text></View></View><View style={s.liveStatusRow}><Text style={s.dashboardMuted}>GPS {liveGpsLabel}{Number.isFinite(fix?.accuracy_m) ? ` · ±${Math.round(fix.accuracy_m)} m` : ''}</Text><Text style={s.dashboardMuted}>{count} GPS samples</Text></View>{liveLastEvent && <View style={s.liveEventNotice}><Text style={s.liveEventNoticeText}>{eventNames[liveLastEvent.type]} · provisional phone estimate</Text></View>}</>}
    </View>
    <View style={s.card}><Text style={s.h2}>{recording ? 'Keep your attention on the road' : 'Trip checklist'}</Text>
      {recording ? <><Text style={s.muted}>No interaction is required. The trip continues with background GPS if you lock the screen or use another app. Return here and stop only after parking.</Text><Button title="Stop capture" secondary onPress={() => finish()} /></> : <>
        <Pressable accessibilityRole="button" onPress={() => setScreen('guide')}><Text style={s.link}>How does trip recording work?  →</Text></Pressable>
        <Toggle label="I am safely parked" value={parked} onChange={setParked} disabled={busy || syncing || moving} />
        <Toggle label="The phone is fixed in its support" value={phoneMounted} onChange={setPhoneMounted} disabled={busy || syncing} />
        <Toggle label="Allow trip recording in foreground and background" value={consent} disabled={busy || syncing || listening} onChange={setConsent} />
        <Toggle label="Optional 30-second silent road clip" value={cameraOn} disabled={!parked || !consent || busy || syncing || moving} onChange={cameraToggle} />
        {!listening ? <Button title={busy ? 'Starting…' : 'Enable trip detection'} disabled={!consent || !parked || busy || syncing} onPress={detect} /> : <>
          <View style={s.preflightStatus}><View style={[s.preflightDot, gpsReady && s.preflightDotReady]} /><View style={{ flex: 1 }}><Text style={s.preflightTitle}>{startReady ? 'Ready to start' : gpsReady ? 'GPS ready — check confirmations' : 'Preparing GPS — usually a few seconds'}</Text><Text style={s.permissionDescription}>{gpsReady ? 'The GPS evidence is recent and stable. Complete every confirmation before moving.' : 'Stay parked with the mounted phone still. Move near an open window if GPS remains unavailable indoors.'}</Text></View></View>
          <Text style={s.muted}>Why wait? This confirms GPS quality and that the interaction is still happening while parked. No driver trip is saved until you press Start trip.</Text>
          <View style={s.diagnosticPanel}><Text style={s.diagnosticTitle}>Live phone check</Text>{[
            ['gps', 'GPS updates'], ['accelerometer', 'Accelerometer'], ['gyroscope', 'Gyroscope'],
          ].map(([key, label]) => <View key={key} style={s.diagnosticRow}><View style={[s.diagnosticDot, sensorCheck[key] && s.diagnosticDotActive]} /><Text style={s.diagnosticLabel}>{label}</Text><Text style={[s.diagnosticValue, sensorCheck[key] && s.diagnosticValueActive]}>{sensorCheck[key] ? 'Receiving' : 'Waiting'}</Text></View>)}</View>
          <Text style={s.muted}>{backgroundAccess === 'granted' ? 'Background GPS is ready for this trip.' : backgroundAccess === 'denied' ? 'Background permission was not granted. The trip works while DriverMemory stays open.' : backgroundAccess === 'unavailable' ? 'Expo Go cannot test background GPS. Use the TestFlight or Android build.' : 'Background GPS permission will be checked.'}</Text>
          {backgroundAccess === 'denied' && <Button title="Open phone settings" secondary onPress={() => Linking.openSettings().catch(displayError)} />}
          <View style={[s.startRequirement, startReady && s.startRequirementReady]}><Text style={[s.startRequirementText, startReady && s.startRequirementTextReady]}>{startReady ? 'All conditions are complete. Start the trip while still parked.' : `Start button locked: ${startBlocker}`}</Text></View>
          <View style={s.row}>{['human', 'driver_assist', 'ads', 'unknown'].map(m => <Pressable key={m} disabled={!canStart} onPress={() => setMode(m)} style={[s.chip, mode === m && s.selected]}><Text style={[s.small, mode === m && s.smallSelected]}>{m.replace('_', ' ')}</Text></Pressable>)}</View>
          <Button title="I am the driver — start trip" disabled={!startReady} onPress={startTrip} />
          <Button title="Stop detection" secondary onPress={() => finish('Detection stopped', false)} />
        </>}
      </>}
    </View>
    {!!error && <Text accessibilityRole="alert" style={s.error}>{error}</Text>}
    {cameraOn && cameraPermission?.granted && <View style={s.card}><Text style={s.h2}>Road camera</Text><CameraView ref={camera} style={s.camera} facing="back" mode="video" videoQuality="480p" mute onCameraReady={() => setCameraReady(true)} onMountError={e => { setCameraReady(false); displayError(e.message); }} /><Text style={s.muted}>Local only. No automatic traffic-light recognition is installed.</Text></View>}
  </Page>;

  if (screen === 'trip_details') return <Page screen={screen} title="Trip Details" back onBack={() => setScreen('trips')} action="•••">
    {!detailItem ? <EmptyCard title="No trip yet" body="Record a trip or load the interface demo first." action="Back to Home" onPress={() => setScreen('home')} /> : detailTrip ? <>
      <View style={s.tripHero}><View style={s.routeCanvas}><View style={s.routeStart} /><View style={[s.routeSegment, { width: 74, left: 38, top: 56, transform: [{ rotate: '-12deg' }] }]} /><View style={[s.routeSegment, { width: 92, left: 103, top: 50, transform: [{ rotate: '13deg' }] }]} /><View style={[s.routeSegment, { width: 74, left: 187, top: 61, transform: [{ rotate: '-18deg' }] }]} /><View style={s.routeEnd} /></View>
        <Text style={s.tripDate}>{new Date(detailTrip.started_at_ms).toLocaleString()}</Text><Text style={s.tripTitle}>{detailTrip.demo ? 'Synthetic Interface Demo' : 'Your drive'}</Text>
        <Text style={s.tripMeta}>{Math.round(detailStats.duration_seconds / 60)} min  •  {tripDistanceKm(detailTrip).toFixed(1)} km  •  Phone capture</Text></View>
      <View style={s.metricRow}>{[['Braking', detailInsights.components.braking], ['Acceleration', detailInsights.components.acceleration], ['Cornering', detailInsights.components.cornering]].map(([name, value]) => <View key={name} style={s.tripMetric}><Text style={s.tripMetricName}>{name}</Text><Text style={s.tripMetricValue}>{detailInsights.score == null ? '—' : value}</Text><Text style={s.tripMetricUnit}>/100</Text></View>)}</View>
      <View style={s.tabs}>{['timeline', 'map', 'stats'].map(tab => <Pressable key={tab} onPress={() => setTripTab(tab)} style={[s.tab, tripTab === tab && s.tabActive]}><Text style={[s.tabText, tripTab === tab && s.tabTextActive]}>{tab[0].toUpperCase() + tab.slice(1)}</Text></Pressable>)}</View>
      {tripTab === 'timeline' && <TripEvents insights={detailInsights} />}
      {tripTab === 'map' && <View style={s.card}><Text style={s.h2}>Route privacy</Text><Text style={s.body}>This version does not retain route coordinates, so a real map cannot be reconstructed from the saved trip.</Text></View>}
      {tripTab === 'stats' && <View style={s.card}><Text style={s.h2}>Trip evidence</Text><View style={s.detailLine}><Text style={s.muted}>Reliable GPS coverage</Text><Text style={s.detailValue}>{Math.round(detailInsights.reliable_coverage * 100)}%</Text></View><View style={s.detailLine}><Text style={s.muted}>Possible events</Text><Text style={s.detailValue}>{detailInsights.events.length}</Text></View><View style={s.detailLine}><Text style={s.muted}>Motion samples</Text><Text style={s.detailValue}>{detailInsights.motion_samples}</Text></View><View style={s.detailLine}><Text style={s.muted}>Gyroscope samples</Text><Text style={s.detailValue}>{detailInsights.gyro_samples}</Text></View></View>}
      {detailTrip?.clip?.uri && canReview && <ReviewClip trip={detailTrip} onSave={updateLatest} onError={displayError} />}
    </> : <>
      <ServerDrivingDashboard summary={detailSummary} />
      <View style={s.card}><Text style={s.h2}>Trip details</Text><View style={s.detailLine}><Text style={s.muted}>Date</Text><Text style={s.detailValue}>{new Date(detailSummary.started_at).toLocaleDateString()}</Text></View><View style={s.detailLine}><Text style={s.muted}>Distance</Text><Text style={s.detailValue}>{((detailSummary.distance_m || 0) / 1000).toFixed(1)} km</Text></View><View style={s.detailLine}><Text style={s.muted}>Average speed</Text><Text style={s.detailValue}>{detailSummary.mean_speed_kph == null ? '—' : `${detailSummary.mean_speed_kph} km/h`}</Text></View><View style={s.detailLine}><Text style={s.muted}>Evidence status</Text><Text style={s.detailValue}>{detailSummary.status === 'ready' ? 'Scored' : 'More data needed'}</Text></View></View>
      <View style={s.card}><Text style={s.h2}>Event timeline</Text>{detailSummary.events?.length ? detailSummary.events.map((event, index) => <View key={`${event.type}-${index}`} style={s.eventRow}><View style={s.eventDot} /><View style={{ flex: 1 }}><Text style={s.eventTitle}>{eventNames[event.type] || event.type}</Text><Text style={s.muted}>{new Date(event.recorded_at).toLocaleTimeString()} · estimated {event.estimated_mps2} m/s²</Text></View></View>) : <Text style={s.muted}>No possible hard braking, acceleration, or cornering events in reliable intervals.</Text>}</View>
    </>}
  </Page>;

  if (screen === 'home') return <Page screen={screen} onChange={setScreen} {...menuProps}>
    {!account && guestPromptVisible && <View style={s.guestPrompt}>
      <View style={s.guestPromptTop}><View style={s.guestPromptIcon}><Text style={s.guestPromptIconText}>DM</Text></View><View style={{ flex: 1 }}><Text style={s.guestPromptTitle}>Keep your driving memory</Text><Text style={s.guestPromptBody}>Create an account to save your trip history securely and sync offline trips automatically.</Text></View><Pressable accessibilityRole="button" accessibilityLabel="Dismiss account reminder" onPress={() => setGuestPromptVisible(false)} style={s.guestPromptClose}><Text style={s.guestPromptCloseText}>×</Text></Pressable></View>
      <View style={s.guestPromptActions}><Pressable accessibilityRole="button" onPress={() => openAuth('signup', 'home')} style={s.guestPromptPrimary}><Text style={s.guestPromptPrimaryText}>Create account</Text></Pressable><Pressable accessibilityRole="button" onPress={() => openAuth('signin', 'home')} style={s.guestPromptSecondary}><Text style={s.guestPromptSecondaryText}>Sign in</Text></Pressable></View>
    </View>}
    {visibleTrip ? <DrivingDashboard trip={visibleTrip} insights={insights} summary={stats} /> : <ServerDrivingDashboard summary={visibleServerSummary} />}
    {demoPreview && <Button title="Close demo preview" secondary onPress={() => setDemoPreview(null)} />}
    <View style={s.quickStats}><View style={s.quickStat}><Text style={s.quickValue}>{tripCount}</Text><Text style={s.quickLabel}>Trips</Text></View><View style={s.quickStat}><Text style={s.quickValue}>{totalDistanceKm.toFixed(1)}</Text><Text style={s.quickLabel}>Kilometres</Text></View><View style={s.quickStat}><Text style={s.quickValue}>{totalDriveMinutes}m</Text><Text style={s.quickLabel}>Drive time</Text></View></View>
    <View style={s.sectionHeading}><Text style={s.h2}>Recent Trip</Text>{latestHistoryItem && <Pressable onPress={() => setScreen('trips')}><Text style={s.link}>See All</Text></Pressable>}</View>
    {latestHistoryItem ? <Pressable onPress={() => { setDemoPreview(null); setSelectedTrip(latestHistoryItem); setScreen('trip_details'); }} style={s.recentCard}><View style={s.miniMap}><View style={s.miniRoute} /><Text style={s.miniPin}>●</Text></View><View style={{ flex: 1 }}><Text style={s.tripDate}>{new Date(latestHistoryItem.summary.started_at).toLocaleDateString()}</Text><Text style={s.recentTitle}>Latest drive</Text><Text style={s.muted}>{Math.round(latestHistoryItem.summary.duration_seconds / 60)} min  •  {((latestHistoryItem.summary.distance_m || 0) / 1000).toFixed(1)} km · {latestHistoryItem.syncStatus === 'uploaded' ? 'Synced' : 'Sync pending'}</Text></View><Text style={s.chevron}>›</Text></Pressable>
      : <EmptyCard title="Your first drive starts here" body="Use the demo to review the complete interface, or prepare a real phone capture." />}
    <View style={s.coachCard}><View style={s.coachBadge}><Text style={s.coachBadgeText}>AI</Text></View><View style={{ flex: 1 }}><Text style={s.coachTitle}>AI Coach Insight</Text><Text style={s.coachBody}>{coachText}</Text><Text style={s.coachNote}>Feedback based on available phone evidence.</Text></View><Text style={s.coachArrow}>›</Text></View>
    <Button title="Start a new drive" onPress={() => setScreen('capture')} />
    <Button title="Load interface demo" secondary disabled={busy || syncing || recording || listening} onPress={showDemo} />
    {!!error && <Text accessibilityRole="alert" style={s.error}>{error}</Text>}
  </Page>;

  if (screen === 'trips') return <Page screen={screen} onChange={setScreen} title="Trips" {...menuProps}>
    <View style={s.pageIntro}><Text style={s.pageTitle}>Your drives</Text><Text style={s.pageSubtitle}>{account ? 'Your private account history, including trips captured on this phone.' : 'Trips wait securely on this phone until you sign in.'}</Text></View>
    {historyItems.length ? historyItems.map(item => <Pressable key={item.trip_id} onPress={() => { setDemoPreview(null); setSelectedTrip(item); setScreen('trip_details'); }} style={s.tripListCard}><View style={s.tripListTop}><View><Text style={s.tripDate}>{new Date(item.summary.started_at).toLocaleDateString()}</Text><Text style={s.recentTitle}>Captured drive</Text></View><View style={s.listScore}><Text style={s.listScoreValue}>{item.summary.score ?? '—'}</Text><Text style={s.listScoreUnit}>/100</Text></View></View><Text style={s.muted}>{Math.round(item.summary.duration_seconds / 60)} min  •  {((item.summary.distance_m || 0) / 1000).toFixed(1)} km  •  {item.summary.event_count || 0} possible events</Text><Text style={s.link}>{item.syncStatus === 'uploaded' ? 'Synced to your account' : item.syncStatus === 'failed' ? 'Saved offline · retry pending' : 'Waiting for secure sync'}  →</Text></Pressable>)
      : <EmptyCard title="No trips recorded" body="Load the interface demo or start a phone capture while safely parked." action="Open Recorder" onPress={() => setScreen('capture')} />}
    <Button title="Start a new drive" onPress={() => setScreen('capture')} />
  </Page>;

  if (screen === 'insights') return <Page screen={screen} onChange={setScreen} title="Insights" {...menuProps}>
    <View style={s.pageIntro}><Text style={s.pageTitle}>Driving insights</Text><Text style={s.pageSubtitle}>A transparent view of the evidence behind the current phone-derived score.</Text></View>
    {!visibleTrip && !visibleServerSummary ? <EmptyCard title="Insights need a trip" body="Open the interface demo to preview this screen without a car." action="Load interface demo" onPress={showDemo} /> : <>
      {visibleTrip ? <DrivingDashboard trip={visibleTrip} insights={insights} summary={stats} /> : <ServerDrivingDashboard summary={visibleServerSummary} />}
      <View style={s.card}><Text style={s.h2}>What the score means</Text><Text style={s.body}>The current score describes smoothness from reliable GPS speed and course intervals. Phone motion is supporting evidence until mount orientation is calibrated.</Text>{visibleTrip && <Text style={s.muted}>{insights.methodology}</Text>}</View>
      <View style={s.card}><Text style={s.h2}>Evidence quality</Text><View style={s.qualityTrack}><View style={[s.qualityFill, { width: `${Math.round((visibleTrip ? insights.reliable_coverage : visibleServerSummary.reliable_coverage || 0) * 100)}%` }]} /></View><Text style={s.body}>{Math.round((visibleTrip ? insights.reliable_coverage : visibleServerSummary.reliable_coverage || 0) * 100)}% reliable GPS coverage</Text>{visibleTrip && insights.data_gaps.length ? <Text style={s.muted}>{insights.data_gaps.join(' ')}</Text> : <Text style={s.muted}>Evidence quality is shown for the selected scoring version.</Text>}</View>
    </>}
  </Page>;

  return <Page screen="profile" onChange={setScreen} title="Profile" {...menuProps}>
    <View style={[s.profileHero, account && s.profileHeroSigned]}><View style={[s.avatar, account && s.avatarSigned]}>{account && userProfile.photoUri ? <Image source={{ uri: userProfile.photoUri }} style={s.avatarImage} /> : <Text style={s.avatarText}>{account ? profileInitials : 'DM'}</Text>}</View><View style={{ flex: 1 }}><Text style={s.profileName}>{account ? profileFullName || 'Add your name' : 'Guest driver'}</Text><Text style={s.profileSubtitle}>{account ? account.email : 'Offline trips are waiting on this phone'}</Text></View><View style={[s.profileBadge, account && s.profileBadgeSigned]}><Text style={[s.profileBadgeText, account && s.profileBadgeTextSigned]}>{account ? 'SIGNED IN' : 'LOCAL'}</Text></View></View>

    {!recording && !account && <View style={s.guestAccountPanel}>
      <View style={s.guestAccountGlow} />
      <Text style={s.guestAccountEyebrow}>PRIVATE ACCOUNT</Text><Text style={s.guestAccountTitle}>Keep your driving memory connected</Text><Text style={s.guestAccountBody}>Create an account to preserve your trip history and use it across devices. Trips already waiting on this phone will sync automatically.</Text>
      <View style={s.profileBenefits}>{[
        ['✓', 'Keep one secure sign-in for DriverMemory'],
        ['✓', 'Recover your complete trip history'],
        ['✓', 'Delete your account and synced data'],
      ].map(([icon, label]) => <View key={label} style={s.profileBenefitRow}><View style={s.profileBenefitIcon}><Text style={s.profileBenefitIconText}>{icon}</Text></View><Text style={s.profileBenefitText}>{label}</Text></View>)}</View>
      <View style={s.localOnlyNotice}><View style={s.localOnlyIcon}><Text style={s.localOnlyIconText}>⌂</Text></View><View style={{ flex: 1 }}><Text style={s.localOnlyTitle}>{pendingCount} trip{pendingCount === 1 ? '' : 's'} waiting</Text><Text style={s.localOnlyBody}>They remain on this phone until you sign in, then sync to your private history.</Text></View></View>
      <Button title="Create my account" disabled={authBusy} onPress={() => openAuth('signup', 'profile')} />
      <Pressable accessibilityRole="button" disabled={authBusy} onPress={() => openAuth('signin', 'profile')} style={s.profileSignInLink}><Text style={s.profileSignInText}>Already have an account? <Text style={s.profileSignInStrong}>Sign in</Text></Text></Pressable>
    </View>}

    {!recording && account && <View style={s.signedAccountCard}>
      <View style={s.signedAccountTop}><View><Text style={s.eyebrow}>ACCOUNT & SYNC</Text><Text style={s.h2}>Your DriverMemory account</Text></View><View style={s.secureBadge}><Text style={s.secureBadgeText}>✓ SECURE</Text></View></View>
      <View style={s.accountEmailRow}><View style={s.accountEmailIcon}><Text style={s.accountEmailIconText}>@</Text></View><View style={{ flex: 1 }}><Text style={s.accountEmailLabel}>SIGNED IN AS</Text><Text style={s.accountEmailValue}>{account.email}</Text></View></View>
      <View style={s.syncPreferenceBox}><Text style={s.authConsentTitle}>{syncing ? 'Syncing trip history…' : pendingCount ? `${pendingCount} trip${pendingCount === 1 ? '' : 's'} waiting to sync` : 'Trip history is up to date'}</Text><Text style={s.syncPreferenceHelp}>Completed trips sync automatically. If the network is unavailable, they stay queued on this phone and retry when the app reconnects.</Text></View>
      <Button title={profileFullName ? 'Edit personal details' : 'Add name and photo'} disabled={profileBusy || authBusy} onPress={openProfileEditor} />
      <Button title="Sign out" secondary disabled={authBusy || syncing} onPress={signOut} />
    </View>}

    <View style={s.card}><Text style={s.h2}>App preferences</Text><Toggle label="Allow trip recording in foreground and background" value={consent} disabled={busy || syncing || listening} onChange={setConsent} /><Toggle label="Trip summary notifications" value={notificationsOn} onChange={setNotificationsOn} /></View>
    {latest && <View style={s.card}><Text style={s.eyebrow}>{latest.demo ? 'SYNTHETIC DEMO' : 'LATEST LOCAL TRIP'}</Text><Text style={s.h2}>Data controls</Text><Text style={s.body}>Choose a comfort preference, then export your portable profile or reviewed trip.</Text><View style={s.row}>{['gentle', 'balanced', 'responsive'].map(value => <Pressable key={value} onPress={() => setPace(value)} style={[s.chip, pace === value && s.selected]}><Text style={[s.small, pace === value && s.smallSelected]}>{value}</Text></Pressable>)}</View><Button title="Export portable profile" disabled={!canReview} onPress={() => exportValue(portableProfile(latest, { pace }), 'drivermemory-profile.json')} /><Button title="Export reviewed trip" secondary disabled={!canReview} onPress={() => exportValue(exportableTrip(latest), 'drivermemory-trip.json')} /></View>}
    {!recording && account && <View style={s.card}><Text style={s.eyebrow}>SECURE CLOUD HISTORY</Text><Text style={s.h2}>Automatic trip sync</Text><Text style={s.body}>Trip timing, speed, GPS accuracy, heading and phone motion evidence are saved to your private account. Route coordinates, video and microphone recordings are excluded.</Text>{syncResult && <Text style={s.muted}>Latest upload: {syncResult.accepted_samples} normalized samples. Retrying the same trip cannot create a duplicate.</Text>}{serverProfile && <Text style={s.muted}>Your profile: {serverProfile.verified_samples} stored samples{serverConfidence == null ? '' : `, ${Math.round(serverConfidence * 100)}% embedding confidence`}.</Text>}<Text style={s.muted}>Deleting your account erases synced trips and their archived telemetry from DriverMemory servers.</Text></View>}
    {!recording && account && <View style={s.dangerCard}><View style={{ flex: 1 }}><Text style={s.dangerTitle}>Delete account</Text><Text style={s.dangerBody}>Permanently remove your account, synced trips and server profile.</Text></View><Pressable accessibilityRole="button" disabled={authBusy || syncing} onPress={confirmDeleteAccount} style={s.dangerButton}><Text style={s.dangerButtonText}>{authBusy ? 'Deleting…' : 'Delete'}</Text></Pressable></View>}
    <Button title="Delete offline data from this phone" secondary onPress={erase} />
    <Text style={s.footer}>DriverMemory provides descriptive phone-derived feedback. It does not control a vehicle or provide a validated safety or insurance rating.</Text>
  </Page>;
}

export default function App() {
  return <SafeAreaProvider><StatusBar barStyle="dark-content" backgroundColor="#ffffff" /><DriverMemoryApp /></SafeAreaProvider>;
}

const s = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#f5f7fb' },
  page: { padding: 18, paddingBottom: 32, gap: 16 },
  appHeader: { minHeight: 62, paddingHorizontal: 14, backgroundColor: '#fff', borderBottomColor: '#e8edf4', borderBottomWidth: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  headerAction: { width: 42, height: 42, alignItems: 'center', justifyContent: 'center' },
  headerActionText: { color: '#101828', fontSize: 25, fontWeight: '600' },
  headerBrand: { color: '#0b1424', fontSize: 19, fontWeight: '800', letterSpacing: -0.4 },
  bottomNav: { minHeight: 72, paddingTop: 8, paddingBottom: 6, backgroundColor: '#fff', borderTopColor: '#e3e9f1', borderTopWidth: 1, flexDirection: 'row' },
  navItem: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 3 },
  navIcon: { color: '#778397', fontSize: 21, fontWeight: '700' },
  navLabel: { color: '#778397', fontSize: 10, fontWeight: '600' },
  navActive: { color: '#0878ff' },
  drawerLayer: { flex: 1, justifyContent: 'flex-start' },
  drawerScrim: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, backgroundColor: 'rgba(7, 15, 27, 0.55)' },
  drawerPanel: { width: '82%', maxWidth: 330, height: '100%', backgroundColor: '#fff', paddingTop: 54, paddingHorizontal: 20, paddingBottom: 24, shadowColor: '#000', shadowOpacity: 0.25, shadowRadius: 20, shadowOffset: { width: 8, height: 0 }, elevation: 12 },
  drawerBrandRow: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', paddingBottom: 23, borderBottomColor: '#e8edf4', borderBottomWidth: 1 },
  drawerBrand: { color: '#0a1a30', fontSize: 27, fontWeight: '900', fontStyle: 'italic' },
  drawerBrandBlue: { color: '#0878ff' },
  drawerCaption: { color: '#748196', fontSize: 9, letterSpacing: 1.4, marginTop: 2 },
  drawerClose: { width: 38, height: 38, borderRadius: 19, backgroundColor: '#eef3f8', alignItems: 'center', justifyContent: 'center' },
  drawerCloseText: { color: '#24344a', fontSize: 25, lineHeight: 28 },
  drawerSection: { color: '#9aa5b4', fontSize: 9, letterSpacing: 1.6, fontWeight: '700', marginTop: 24, marginBottom: 8 },
  drawerItem: { minHeight: 51, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderBottomColor: '#edf1f5', borderBottomWidth: 1 },
  drawerItemText: { color: '#172033', fontSize: 15, fontWeight: '650' },
  drawerChevron: { color: '#8b97a7', fontSize: 24 },
  drawerPrivacy: { marginTop: 'auto', backgroundColor: '#eef5ff', borderRadius: 15, padding: 14 },
  drawerPrivacyTitle: { color: '#17304f', fontSize: 12, fontWeight: '750' },
  drawerPrivacyText: { color: '#69778a', fontSize: 10, lineHeight: 15, marginTop: 5 },
  body: { color: '#465467', fontSize: 14, lineHeight: 21 },
  muted: { color: '#748196', fontSize: 12, lineHeight: 18, marginVertical: 4 },
  h2: { color: '#101828', fontSize: 20, fontWeight: '750' },
  eyebrow: { color: '#0878ff', fontSize: 10, letterSpacing: 1.5, fontWeight: '700', marginBottom: 2 },
  card: { backgroundColor: '#fff', borderColor: '#e2e8f0', borderWidth: 1, borderRadius: 18, padding: 18, gap: 10, shadowColor: '#15233d', shadowOpacity: 0.05, shadowRadius: 12, shadowOffset: { width: 0, height: 5 }, elevation: 2 },
  row: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginVertical: 4 },
  button: { backgroundColor: '#0878ff', paddingVertical: 15, paddingHorizontal: 18, borderRadius: 14, marginTop: 4, shadowColor: '#0878ff', shadowOpacity: 0.18, shadowRadius: 9, shadowOffset: { width: 0, height: 5 }, elevation: 2 },
  buttonText: { color: '#fff', fontSize: 14, fontWeight: '700', textAlign: 'center' },
  secondary: { backgroundColor: '#fff', borderColor: '#d6dfeb', borderWidth: 1, shadowOpacity: 0 },
  secondaryText: { color: '#17304f' },
  disabled: { opacity: 0.38 },
  input: { borderColor: '#d5deea', borderWidth: 1, padding: 13, color: '#101828', backgroundColor: '#f8fafc', borderRadius: 10 },
  chip: { paddingVertical: 8, paddingHorizontal: 11, borderColor: '#ced8e5', borderWidth: 1, borderRadius: 18, backgroundColor: '#fff' },
  selected: { borderColor: '#0878ff', backgroundColor: '#e9f3ff' },
  small: { color: '#556274', fontSize: 11 },
  smallSelected: { color: '#0868d9', fontWeight: '700' },
  error: { color: '#b42318', backgroundColor: '#fff1f0', borderRadius: 10, padding: 12, lineHeight: 19 },
  footer: { color: '#7e8999', fontSize: 11, lineHeight: 18, textAlign: 'center', paddingVertical: 12 },
  camera: { height: 220, width: '100%', borderRadius: 14, overflow: 'hidden' },

  loadingScreen: { flex: 1, backgroundColor: '#f8fbff', alignItems: 'center', justifyContent: 'center' },
  loadingMark: { width: 76, height: 76, borderRadius: 24, backgroundColor: '#0d1d32', alignItems: 'center', justifyContent: 'center', shadowColor: '#0878ff', shadowOpacity: 0.18, shadowRadius: 18, shadowOffset: { width: 0, height: 8 }, elevation: 5 },
  loadingMarkText: { color: '#fff', fontSize: 21, fontWeight: '900', fontStyle: 'italic' },
  loadingBrand: { color: '#506077', fontSize: 13, fontWeight: '700', letterSpacing: 1.2, marginTop: 15 },

  dashboard: { backgroundColor: '#101c2c', borderColor: '#203a5c', borderWidth: 1, borderRadius: 22, padding: 18, gap: 14, shadowColor: '#07101d', shadowOpacity: 0.2, shadowRadius: 16, shadowOffset: { width: 0, height: 8 }, elevation: 5 },
  dashboardHeader: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  dashboardEyebrow: { color: '#72aefc', fontSize: 9, letterSpacing: 1.7, fontWeight: '800' },
  dashboardTitle: { color: '#fff', fontSize: 21, fontWeight: '750', marginTop: 5 },
  dashboardMuted: { color: '#aebed4', fontSize: 11, lineHeight: 17 },
  scoreRing: { width: 94, height: 94, borderRadius: 47, borderColor: '#167cff', borderWidth: 8, alignItems: 'center', justifyContent: 'center', backgroundColor: '#172b43' },
  scoreValue: { color: '#fff', fontSize: 29, fontWeight: '800' },
  scoreUnit: { color: '#aebed4', fontSize: 10 },
  metricRow: { flexDirection: 'row', gap: 8 },
  metricBox: { flex: 1, backgroundColor: '#172c46', borderRadius: 12, padding: 10, minHeight: 60 },
  metricValue: { color: '#fff', fontSize: 20, fontWeight: '750' },
  metricName: { color: '#b7c6d9', fontSize: 9 },
  smallStat: { flex: 1 },
  smallStatValue: { color: '#fff', fontSize: 16, fontWeight: '700' },

  welcome: { flex: 1, backgroundColor: '#f8fbff', overflow: 'hidden' },
  welcomeBrand: { paddingTop: 48, alignItems: 'center', flexDirection: 'row', justifyContent: 'center' },
  logoDark: { color: '#0a1a30', fontSize: 43, fontWeight: '900', fontStyle: 'italic', letterSpacing: -3 },
  logoBlue: { color: '#0878ff', fontSize: 41, fontWeight: '850', fontStyle: 'italic', marginLeft: 5 },
  logoCaption: { position: 'absolute', top: 94, color: '#25364d', fontSize: 11, letterSpacing: 2 },
  welcomeCopy: { paddingHorizontal: 28, paddingTop: 76, zIndex: 4 },
  welcomeTitle: { color: '#0b1424', fontSize: 34, fontWeight: '850', letterSpacing: -1 },
  welcomeSubtitle: { color: '#17243a', fontSize: 24, lineHeight: 31, marginTop: 2 },
  welcomeBody: { color: '#66748a', fontSize: 14, lineHeight: 21, marginTop: 18, maxWidth: 320 },
  roadScene: { flex: 1, minHeight: 255, marginTop: 8, overflow: 'hidden', backgroundColor: '#dce8f4', justifyContent: 'flex-end' },
  roadImage: { alignSelf: 'center' },
  roadShade: { height: 48, backgroundColor: 'rgba(9, 16, 24, 0.24)' },
  welcomeFooter: { backgroundColor: '#101820', paddingHorizontal: 24, paddingTop: 17, paddingBottom: 18, gap: 13 },
  dots: { flexDirection: 'row', justifyContent: 'center', gap: 8 },
  dotActive: { width: 18, height: 6, borderRadius: 3, backgroundColor: '#0878ff' },
  dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: '#56616d' },
  welcomeTagline: { color: '#9ba6b2', fontSize: 8, letterSpacing: 2.2, textAlign: 'center' },

  onboardingScreen: { flex: 1, backgroundColor: '#f5f7fb' },
  accountChoicePage: { padding: 20, paddingBottom: 36, gap: 16 },
  accountHero: { backgroundColor: '#101c2c', borderRadius: 24, padding: 23, shadowColor: '#07101d', shadowOpacity: 0.17, shadowRadius: 16, shadowOffset: { width: 0, height: 8 }, elevation: 4 },
  accountEyebrow: { color: '#71adfc', fontSize: 9, letterSpacing: 1.8, fontWeight: '800' },
  accountHeroTitle: { color: '#fff', fontSize: 27, lineHeight: 34, fontWeight: '850', letterSpacing: -0.5, marginTop: 8 },
  accountHeroBody: { color: '#b8c6d8', fontSize: 13, lineHeight: 20, marginTop: 10 },
  syncChoiceCard: { backgroundColor: '#fff', borderColor: '#e0e7ef', borderWidth: 1, borderRadius: 21, padding: 17, gap: 11 },
  dataChoice: { borderColor: '#dce4ee', borderWidth: 1, borderRadius: 16, padding: 14, flexDirection: 'row', alignItems: 'flex-start', gap: 12, backgroundColor: '#fbfcfe' },
  dataChoiceSelected: { borderColor: '#0878ff', borderWidth: 2, backgroundColor: '#edf6ff', padding: 13 },
  radioOuter: { width: 21, height: 21, borderRadius: 11, borderColor: '#a8b4c4', borderWidth: 2, alignItems: 'center', justifyContent: 'center', marginTop: 1 },
  radioOuterSelected: { borderColor: '#0878ff' },
  radioInner: { width: 11, height: 11, borderRadius: 6, backgroundColor: '#0878ff' },
  dataChoiceTitle: { color: '#172033', fontSize: 14, fontWeight: '750' },
  dataChoiceBody: { color: '#6d7a8d', fontSize: 11, lineHeight: 17, marginTop: 4 },
  accountActions: { gap: 6 },
  textButton: { alignItems: 'center', padding: 14 },
  textButtonTitle: { color: '#17304f', fontSize: 14, fontWeight: '750' },
  textButtonCaption: { color: '#7b8797', fontSize: 10, marginTop: 4 },

  authScreen: { flex: 1, backgroundColor: '#f5f7fb' },
  authHeader: { minHeight: 62, paddingHorizontal: 14, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: '#fff', borderBottomColor: '#e8edf4', borderBottomWidth: 1 },
  authBack: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  authHeaderBrand: { color: '#0b1424', fontSize: 20, fontWeight: '900', fontStyle: 'italic' },
  logoBlueSmall: { color: '#0878ff' },
  authPage: { padding: 20, paddingBottom: 40 },
  authIntro: { alignItems: 'center', paddingTop: 12, paddingHorizontal: 14, paddingBottom: 21 },
  authIcon: { width: 60, height: 60, borderRadius: 20, backgroundColor: '#e9f3ff', alignItems: 'center', justifyContent: 'center', marginBottom: 14 },
  authIconText: { color: '#0878ff', fontSize: 27, fontWeight: '800' },
  authTitle: { color: '#101828', fontSize: 29, fontWeight: '850', letterSpacing: -0.6, textAlign: 'center' },
  authSubtitle: { color: '#6d7a8d', fontSize: 13, lineHeight: 20, textAlign: 'center', marginTop: 8 },
  authCard: { backgroundColor: '#fff', borderColor: '#e0e7ef', borderWidth: 1, borderRadius: 22, padding: 18, gap: 9, shadowColor: '#15233d', shadowOpacity: 0.06, shadowRadius: 14, shadowOffset: { width: 0, height: 6 }, elevation: 2 },
  nameFields: { flexDirection: 'row', gap: 10 },
  fieldLabel: { color: '#26364b', fontSize: 11, fontWeight: '750', marginTop: 4 },
  authInput: { minHeight: 51, borderColor: '#d5deea', borderWidth: 1, paddingHorizontal: 14, color: '#101828', backgroundColor: '#f8fafc', borderRadius: 13, fontSize: 14 },
  authConsentRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 11, backgroundColor: '#f3f7fb', borderRadius: 14, padding: 12, marginTop: 5 },
  authConsentIcon: { width: 30, height: 30, borderRadius: 10, backgroundColor: '#e2e8f0', alignItems: 'center', justifyContent: 'center' },
  authConsentIconActive: { backgroundColor: '#dceeff' },
  authConsentIconText: { color: '#68778b', fontSize: 14, fontWeight: '800' },
  authConsentIconTextActive: { color: '#0878ff' },
  authConsentTitle: { color: '#26364b', fontSize: 12, fontWeight: '750' },
  authConsentBody: { color: '#758195', fontSize: 10, lineHeight: 15, marginTop: 3 },
  forgotButton: { alignItems: 'center', padding: 10 },
  forgotText: { color: '#0878ff', fontSize: 12, fontWeight: '700' },
  authSwitch: { padding: 18, alignItems: 'center' },
  authSwitchText: { color: '#69768a', fontSize: 13 },
  authSwitchLink: { color: '#0878ff', fontWeight: '800' },
  authLegal: { color: '#8994a4', fontSize: 10, lineHeight: 16, textAlign: 'center', paddingHorizontal: 18 },
  photoEditor: { flexDirection: 'row', alignItems: 'center', gap: 14, backgroundColor: '#f5f9fd', borderColor: '#e1e9f2', borderWidth: 1, borderRadius: 16, padding: 13, marginBottom: 3 },
  photoEditorAvatar: { width: 70, height: 70, borderRadius: 24, backgroundColor: '#0f2745', alignItems: 'center', justifyContent: 'center' },
  photoEditorImage: { width: 70, height: 70, borderRadius: 24 },
  photoEditorInitials: { color: '#fff', fontSize: 20, fontWeight: '850' },
  photoEditBadge: { position: 'absolute', right: -4, bottom: -4, width: 25, height: 25, borderRadius: 13, backgroundColor: '#0878ff', borderColor: '#fff', borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  photoEditBadgeText: { color: '#fff', fontSize: 17, lineHeight: 19, fontWeight: '800' },
  photoEditorTitle: { color: '#172033', fontSize: 13, fontWeight: '800' },
  photoEditorBody: { color: '#748196', fontSize: 9, lineHeight: 14, marginTop: 3 },
  photoRemoveText: { color: '#b42318', fontSize: 9, fontWeight: '750', marginTop: 6 },
  editProfilePage: { padding: 20, paddingBottom: 40, gap: 16 },
  editProfileHero: { backgroundColor: '#101c2c', borderRadius: 22, padding: 20 },
  editProfileTitle: { color: '#fff', fontSize: 25, lineHeight: 31, fontWeight: '850', marginTop: 7 },
  editProfileBody: { color: '#b5c3d6', fontSize: 11, lineHeight: 17, marginTop: 8 },

  setupHeader: { minHeight: 62, paddingHorizontal: 18, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: '#fff' },
  backText: { color: '#111827', fontSize: 34, lineHeight: 38 },
  skipText: { color: '#5d6878', fontSize: 14 },
  progress: { flexDirection: 'row', gap: 7 },
  progressActive: { width: 41, height: 4, borderRadius: 2, backgroundColor: '#0878ff' },
  progressIdle: { width: 41, height: 4, borderRadius: 2, backgroundColor: '#dbe2eb' },
  setupPage: { padding: 20, gap: 13, backgroundColor: '#f8fafc' },
  setupTitle: { color: '#101828', fontSize: 31, fontWeight: '850', letterSpacing: -0.7, marginTop: 5 },
  setupSubtitle: { color: '#69768a', fontSize: 15, lineHeight: 22, marginBottom: 7 },
  setupFooter: { backgroundColor: '#fff', borderTopColor: '#e6ebf2', borderTopWidth: 1, padding: 16 },
  permissionRow: { backgroundColor: '#fff', borderColor: '#e7ecf3', borderWidth: 1, borderRadius: 17, padding: 15, flexDirection: 'row', alignItems: 'center', gap: 12, shadowColor: '#25344a', shadowOpacity: 0.04, shadowRadius: 9, shadowOffset: { width: 0, height: 4 }, elevation: 1 },
  permissionIcon: { width: 45, height: 45, borderRadius: 14, backgroundColor: '#eef3f8', alignItems: 'center', justifyContent: 'center' },
  permissionIconText: { color: '#18263b', fontSize: 20, fontWeight: '700' },
  permissionTitle: { color: '#141d2c', fontSize: 15, fontWeight: '750' },
  permissionDescription: { color: '#748196', fontSize: 11, lineHeight: 16, marginTop: 3 },
  privacyBanner: { backgroundColor: '#eef3f7', borderRadius: 16, padding: 14, flexDirection: 'row', alignItems: 'center', gap: 12 },

  guestPrompt: { backgroundColor: '#edf6ff', borderColor: '#cfe4ff', borderWidth: 1, borderRadius: 19, padding: 15, gap: 13 },
  guestPromptTop: { flexDirection: 'row', alignItems: 'flex-start', gap: 11 },
  guestPromptIcon: { width: 40, height: 40, borderRadius: 13, backgroundColor: '#0878ff', alignItems: 'center', justifyContent: 'center' },
  guestPromptIconText: { color: '#fff', fontSize: 11, fontWeight: '850' },
  guestPromptTitle: { color: '#17304f', fontSize: 14, fontWeight: '800' },
  guestPromptBody: { color: '#5e7188', fontSize: 10, lineHeight: 15, marginTop: 3 },
  guestPromptClose: { width: 27, height: 27, borderRadius: 14, backgroundColor: '#dcecff', alignItems: 'center', justifyContent: 'center' },
  guestPromptCloseText: { color: '#47617e', fontSize: 18, lineHeight: 20 },
  guestPromptActions: { flexDirection: 'row', gap: 9 },
  guestPromptPrimary: { flex: 1, backgroundColor: '#0878ff', borderRadius: 11, paddingVertical: 11, alignItems: 'center' },
  guestPromptPrimaryText: { color: '#fff', fontSize: 11, fontWeight: '750' },
  guestPromptSecondary: { flex: 1, backgroundColor: '#fff', borderColor: '#c9d9ec', borderWidth: 1, borderRadius: 11, paddingVertical: 11, alignItems: 'center' },
  guestPromptSecondaryText: { color: '#17304f', fontSize: 11, fontWeight: '750' },

  quickStats: { flexDirection: 'row', gap: 9 },
  quickStat: { flex: 1, backgroundColor: '#fff', borderColor: '#e2e8f0', borderWidth: 1, borderRadius: 15, padding: 13 },
  quickValue: { color: '#101828', fontSize: 20, fontWeight: '800' },
  quickLabel: { color: '#718096', fontSize: 9, lineHeight: 13, marginTop: 3 },
  sectionHeading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 2 },
  link: { color: '#0878ff', fontSize: 12, fontWeight: '700' },
  recentCard: { backgroundColor: '#fff', borderColor: '#e1e7ef', borderWidth: 1, borderRadius: 18, padding: 13, flexDirection: 'row', alignItems: 'center', gap: 13 },
  miniMap: { width: 113, height: 81, borderRadius: 13, backgroundColor: '#dfe9f3', overflow: 'hidden' },
  miniRoute: { width: 94, height: 5, backgroundColor: '#0878ff', position: 'absolute', top: 40, left: 11, transform: [{ rotate: '-18deg' }] },
  miniPin: { color: '#0878ff', fontSize: 20, position: 'absolute', left: 11, top: 42 },
  tripDate: { color: '#718096', fontSize: 9, letterSpacing: 0.4 },
  recentTitle: { color: '#101828', fontSize: 16, fontWeight: '750', marginTop: 4 },
  chevron: { color: '#7e8a9a', fontSize: 29 },
  coachCard: { backgroundColor: '#101c2c', borderRadius: 20, padding: 17, flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  coachBadge: { width: 42, height: 42, borderRadius: 21, borderColor: '#167cff', borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  coachBadgeText: { color: '#49a0ff', fontSize: 13, fontWeight: '800' },
  coachTitle: { color: '#fff', fontSize: 15, fontWeight: '750' },
  coachBody: { color: '#f0f5fb', fontSize: 14, lineHeight: 20, marginTop: 10 },
  coachNote: { color: '#9fb0c5', fontSize: 10, lineHeight: 15, marginTop: 8 },
  coachArrow: { color: '#c3cede', fontSize: 25 },
  emptyCard: { backgroundColor: '#fff', borderColor: '#e1e7ef', borderWidth: 1, borderRadius: 20, padding: 25, alignItems: 'center', gap: 10 },
  emptyIcon: { width: 64, height: 64, borderRadius: 32, backgroundColor: '#eaf3ff', alignItems: 'center', justifyContent: 'center' },
  emptyIconText: { color: '#0878ff', fontSize: 13, fontWeight: '850' },

  captureHero: { backgroundColor: '#101c2c', borderRadius: 22, padding: 21, gap: 8 },
  captureTitle: { color: '#fff', fontSize: 25, fontWeight: '800' },
  captureCount: { color: '#fff', fontSize: 52, fontWeight: '850', marginTop: 10 },
  liveMetricRow: { flexDirection: 'row', gap: 10, marginTop: 14, alignItems: 'stretch' },
  liveMetricPrimary: { flex: 1.2, backgroundColor: '#0878ff', borderRadius: 16, paddingVertical: 14, paddingHorizontal: 12, alignItems: 'center', justifyContent: 'center' },
  liveMetric: { flex: 1, backgroundColor: '#1c3048', borderRadius: 16, paddingVertical: 14, paddingHorizontal: 8, alignItems: 'center', justifyContent: 'center' },
  liveMetricValue: { color: '#fff', fontSize: 42, lineHeight: 45, fontWeight: '850' },
  liveMetricSmallValue: { color: '#fff', fontSize: 22, lineHeight: 28, fontWeight: '800' },
  liveMetricUnit: { color: '#b9c9dd', fontSize: 10, fontWeight: '700', marginTop: 3 },
  liveStatusRow: { flexDirection: 'row', justifyContent: 'space-between', gap: 12, marginTop: 4 },
  liveEventNotice: { backgroundColor: '#3b2c18', borderColor: '#765328', borderWidth: 1, borderRadius: 12, paddingVertical: 9, paddingHorizontal: 11, marginTop: 4 },
  liveEventNoticeText: { color: '#ffd38b', fontSize: 11, fontWeight: '700' },
  preflightStatus: { backgroundColor: '#eef5ff', borderColor: '#d3e5ff', borderWidth: 1, borderRadius: 14, padding: 13, flexDirection: 'row', alignItems: 'center', gap: 11 },
  preflightDot: { width: 11, height: 11, borderRadius: 6, backgroundColor: '#f0a239' },
  preflightDotReady: { backgroundColor: '#28a36a' },
  preflightTitle: { color: '#17304f', fontSize: 13, fontWeight: '750' },
  diagnosticPanel: { backgroundColor: '#f8fafc', borderColor: '#e1e7ef', borderWidth: 1, borderRadius: 14, padding: 13, gap: 9 },
  diagnosticTitle: { color: '#17304f', fontSize: 13, fontWeight: '750', marginBottom: 2 },
  diagnosticRow: { flexDirection: 'row', alignItems: 'center', gap: 9 },
  diagnosticDot: { width: 9, height: 9, borderRadius: 5, backgroundColor: '#aab4c2' },
  diagnosticDotActive: { backgroundColor: '#28a36a' },
  diagnosticLabel: { flex: 1, color: '#526173', fontSize: 12 },
  diagnosticValue: { color: '#7c8796', fontSize: 12, fontWeight: '700' },
  diagnosticValueActive: { color: '#23875a' },
  startRequirement: { backgroundColor: '#fff7e8', borderColor: '#f3d29a', borderWidth: 1, borderRadius: 12, padding: 11 },
  startRequirementReady: { backgroundColor: '#ebf8f1', borderColor: '#b8e1cb' },
  startRequirementText: { color: '#8a5a12', fontSize: 12, lineHeight: 18, fontWeight: '700' },
  startRequirementTextReady: { color: '#237a51' },
  guideHero: { backgroundColor: '#101c2c', borderRadius: 22, padding: 21, gap: 8 },
  guideTitle: { color: '#fff', fontSize: 25, lineHeight: 31, fontWeight: '800' },
  guideStep: { backgroundColor: '#fff', borderColor: '#e1e7ef', borderWidth: 1, borderRadius: 17, padding: 15, flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  guideNumber: { width: 34, height: 34, borderRadius: 17, backgroundColor: '#0878ff', alignItems: 'center', justifyContent: 'center' },
  guideNumberText: { color: '#fff', fontSize: 13, fontWeight: '800' },
  tripHero: { backgroundColor: '#142131', borderRadius: 21, padding: 16, overflow: 'hidden' },
  routeCanvas: { height: 135, backgroundColor: '#233448', borderRadius: 15, marginBottom: 15, overflow: 'hidden' },
  routeStart: { position: 'absolute', left: 24, top: 48, width: 15, height: 15, borderRadius: 8, backgroundColor: '#fff', borderColor: '#0878ff', borderWidth: 4, zIndex: 2 },
  routeEnd: { position: 'absolute', right: 23, top: 47, width: 16, height: 16, borderRadius: 3, backgroundColor: '#fff', borderColor: '#1c2838', borderWidth: 4, zIndex: 2 },
  routeSegment: { position: 'absolute', height: 5, backgroundColor: '#1681ff', borderRadius: 3 },
  tripTitle: { color: '#fff', fontSize: 23, fontWeight: '800', marginTop: 5 },
  tripMeta: { color: '#b7c4d4', fontSize: 11, marginTop: 6 },
  tripMetric: { flex: 1, backgroundColor: '#fff', borderColor: '#e0e7ef', borderWidth: 1, borderRadius: 15, padding: 12 },
  tripMetricName: { color: '#566376', fontSize: 10 },
  tripMetricValue: { color: '#101828', fontSize: 24, fontWeight: '850', marginTop: 5 },
  tripMetricUnit: { color: '#8a95a5', fontSize: 9 },
  tabs: { flexDirection: 'row', backgroundColor: '#e9edf2', borderRadius: 12, padding: 3 },
  tab: { flex: 1, alignItems: 'center', paddingVertical: 9, borderRadius: 10 },
  tabActive: { backgroundColor: '#fff' },
  tabText: { color: '#687487', fontSize: 11, fontWeight: '650' },
  tabTextActive: { color: '#101828' },
  eventRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 9, borderBottomColor: '#edf1f5', borderBottomWidth: 1 },
  eventDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: '#ff8a3d' },
  eventTitle: { color: '#172033', fontSize: 13, fontWeight: '700' },
  detailLine: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', borderBottomColor: '#edf1f5', borderBottomWidth: 1, paddingVertical: 6 },
  detailValue: { color: '#101828', fontSize: 14, fontWeight: '750' },
  pageIntro: { marginVertical: 4 },
  pageTitle: { color: '#101828', fontSize: 29, fontWeight: '850', letterSpacing: -0.6 },
  pageSubtitle: { color: '#718096', fontSize: 14, lineHeight: 21, marginTop: 5 },
  tripListCard: { backgroundColor: '#fff', borderColor: '#dfe6ef', borderWidth: 1, borderRadius: 20, padding: 17, gap: 8 },
  tripListTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  listScore: { width: 58, height: 58, borderRadius: 29, borderColor: '#0878ff', borderWidth: 5, alignItems: 'center', justifyContent: 'center' },
  listScoreValue: { color: '#101828', fontSize: 18, fontWeight: '850' },
  listScoreUnit: { color: '#8a95a5', fontSize: 8 },
  qualityTrack: { height: 9, borderRadius: 5, backgroundColor: '#e5ebf2', overflow: 'hidden', marginTop: 5 },
  qualityFill: { height: 9, borderRadius: 5, backgroundColor: '#0878ff' },
  profileHero: { backgroundColor: '#fff', borderColor: '#e1e7ef', borderWidth: 1, borderRadius: 20, padding: 18, flexDirection: 'row', alignItems: 'center', gap: 13 },
  profileHeroSigned: { borderColor: '#cfe3ff', backgroundColor: '#f8fbff' },
  avatar: { width: 58, height: 58, borderRadius: 29, backgroundColor: '#0f2745', alignItems: 'center', justifyContent: 'center' },
  avatarSigned: { backgroundColor: '#0878ff' },
  avatarImage: { width: 58, height: 58, borderRadius: 29 },
  avatarText: { color: '#fff', fontSize: 18, fontWeight: '800' },
  profileName: { color: '#101828', fontSize: 18, fontWeight: '800' },
  profileSubtitle: { color: '#748196', fontSize: 11, lineHeight: 16, marginTop: 3 },
  profileBadge: { backgroundColor: '#eef2f6', borderRadius: 10, paddingHorizontal: 9, paddingVertical: 6 },
  profileBadgeSigned: { backgroundColor: '#e3f1ff' },
  profileBadgeText: { color: '#687587', fontSize: 8, fontWeight: '800', letterSpacing: 0.8 },
  profileBadgeTextSigned: { color: '#0878ff' },

  guestAccountPanel: { backgroundColor: '#101c2c', borderColor: '#203a5c', borderWidth: 1, borderRadius: 24, padding: 21, gap: 12, overflow: 'hidden', shadowColor: '#07101d', shadowOpacity: 0.18, shadowRadius: 17, shadowOffset: { width: 0, height: 8 }, elevation: 5 },
  guestAccountGlow: { position: 'absolute', width: 180, height: 180, borderRadius: 90, backgroundColor: 'rgba(8,120,255,0.16)', right: -75, top: -85 },
  guestAccountEyebrow: { color: '#72aefc', fontSize: 9, letterSpacing: 1.7, fontWeight: '800' },
  guestAccountTitle: { color: '#fff', fontSize: 24, lineHeight: 30, fontWeight: '850', letterSpacing: -0.4 },
  guestAccountBody: { color: '#b5c3d6', fontSize: 12, lineHeight: 19 },
  profileBenefits: { gap: 9, marginVertical: 2 },
  profileBenefitRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  profileBenefitIcon: { width: 23, height: 23, borderRadius: 8, backgroundColor: '#183757', alignItems: 'center', justifyContent: 'center' },
  profileBenefitIconText: { color: '#65b1ff', fontSize: 12, fontWeight: '900' },
  profileBenefitText: { flex: 1, color: '#e5edf7', fontSize: 11, lineHeight: 16 },
  localOnlyNotice: { backgroundColor: 'rgba(255,255,255,0.07)', borderColor: 'rgba(255,255,255,0.11)', borderWidth: 1, borderRadius: 14, padding: 12, flexDirection: 'row', alignItems: 'center', gap: 10 },
  localOnlyIcon: { width: 34, height: 34, borderRadius: 11, backgroundColor: '#e9f3ff', alignItems: 'center', justifyContent: 'center' },
  localOnlyIconText: { color: '#0878ff', fontSize: 16, fontWeight: '800' },
  localOnlyTitle: { color: '#fff', fontSize: 11, fontWeight: '750' },
  localOnlyBody: { color: '#aebed4', fontSize: 9, lineHeight: 14, marginTop: 2 },
  profileSignInLink: { paddingVertical: 8, alignItems: 'center' },
  profileSignInText: { color: '#aebed4', fontSize: 11 },
  profileSignInStrong: { color: '#65b1ff', fontWeight: '800' },

  signedAccountCard: { backgroundColor: '#fff', borderColor: '#dce6f1', borderWidth: 1, borderRadius: 21, padding: 18, gap: 13, shadowColor: '#15233d', shadowOpacity: 0.05, shadowRadius: 12, shadowOffset: { width: 0, height: 5 }, elevation: 2 },
  signedAccountTop: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 },
  secureBadge: { backgroundColor: '#e9f8f0', borderRadius: 9, paddingHorizontal: 8, paddingVertical: 6 },
  secureBadgeText: { color: '#23875a', fontSize: 8, fontWeight: '850', letterSpacing: 0.7 },
  accountEmailRow: { flexDirection: 'row', alignItems: 'center', gap: 11, backgroundColor: '#f6f9fc', borderRadius: 14, padding: 12 },
  accountEmailIcon: { width: 38, height: 38, borderRadius: 12, backgroundColor: '#e5f1ff', alignItems: 'center', justifyContent: 'center' },
  accountEmailIconText: { color: '#0878ff', fontSize: 17, fontWeight: '850' },
  accountEmailLabel: { color: '#8b97a7', fontSize: 8, fontWeight: '750', letterSpacing: 0.8 },
  accountEmailValue: { color: '#172033', fontSize: 13, fontWeight: '750', marginTop: 3 },
  syncPreferenceBox: { backgroundColor: '#f8fafc', borderColor: '#e6ebf2', borderWidth: 1, borderRadius: 14, padding: 11 },
  syncPreferenceHelp: { color: '#748196', fontSize: 10, lineHeight: 15, marginTop: 2, paddingRight: 5 },
  dangerCard: { backgroundColor: '#fff8f7', borderColor: '#f2d3cf', borderWidth: 1, borderRadius: 17, padding: 15, flexDirection: 'row', alignItems: 'center', gap: 12 },
  dangerTitle: { color: '#8f261d', fontSize: 13, fontWeight: '800' },
  dangerBody: { color: '#98615c', fontSize: 9, lineHeight: 14, marginTop: 3 },
  dangerButton: { borderColor: '#d92d20', borderWidth: 1, borderRadius: 10, paddingHorizontal: 14, paddingVertical: 10 },
  dangerButtonText: { color: '#b42318', fontSize: 10, fontWeight: '800' },
});
