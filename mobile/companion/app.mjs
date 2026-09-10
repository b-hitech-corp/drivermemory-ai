import { demoTrip, validateTrip, summarize, portableProfile, insurancePreview, savingsScenario, exportableTrip } from '../src/core.mjs';
let trip = null;
const $ = id => document.getElementById(id);
const showError = error => { $('error').hidden = false; $('error').textContent = error.message || String(error); };
const pretty = n => n === null ? 'Unavailable' : `${n.toFixed(2)} m/s\u00b2`;
function render() {
  $('error').hidden = true; $('report').hidden = true;
  for (const id of ['export-profile', 'export-trip', 'preview']) $(id).disabled = !trip;
  $('notice').classList.toggle('demo', Boolean(trip?.demo));
  $('notice').textContent = !trip ? 'No trip loaded. Start with a phone export or a clearly labeled synthetic demo.' : trip.demo ? 'SYNTHETIC DEMO - generated sample data, not your driving history. No real-world performance is implied.' : 'PHONE TRIP - processed locally. Estimates and driver attribution are not independently verified.';
  if (!trip) { for (const id of ['intervals', 'coverage', 'duration', 'accel', 'brake']) $(id).textContent = '--'; $('speed-path').setAttribute('d', ''); $('attribution').textContent = 'NO DATA'; return; }
  const s = summarize(trip);
  $('intervals').textContent = String(s.usable_intervals); $('coverage').textContent = `${Math.round(s.coverage * 100)}%`;
  $('duration').textContent = `${Math.floor(s.duration_seconds / 60)}m ${s.duration_seconds % 60}s`;
  $('accel').textContent = pretty(s.acceleration_p90_mps2); $('brake').textContent = pretty(s.deceleration_p90_mps2);
  $('attribution').textContent = `${trip.role} / ${trip.driving_mode}`.replace('_', ' ').toUpperCase();
  const samples = trip.samples, maxSpeed = Math.max(1, ...samples.map(s => s.speed_mps ?? 0));
  const duration = Math.max(1, trip.ended_at_ms - trip.started_at_ms);
  let penDown = false, previous = null;
  const path = samples.map(s => {
    if (s.speed_mps === null || s.accuracy_m === null || s.accuracy_m > 20) { penDown = false; previous = null; return ''; }
    if (previous && s.t_ms - previous.t_ms > 5000) penDown = false;
    const command = penDown ? 'L' : 'M'; penDown = true; previous = s;
    return `${command}${((s.t_ms - trip.started_at_ms) / duration * 720).toFixed(1)},${(160 - s.speed_mps / maxSpeed * 135).toFixed(1)}`;
  }).join(' ');
  $('speed-path').setAttribute('d', path);
}
function download(value, name) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' }));
  const a = document.createElement('a'); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
$('demo').addEventListener('click', () => { trip = demoTrip(); render(); });
$('trip-file').addEventListener('change', async event => {
  const file = event.target.files?.[0]; if (!file) return;
  try {
    if (file.size > 10 * 1024 * 1024) throw new Error('Choose a JSON trip under 10 MB.');
    const candidate = exportableTrip(validateTrip(JSON.parse(await file.text())));
    trip = candidate; render();
  } catch (e) { showError(e); }
  finally { event.target.value = ''; }
});
$('export-profile').addEventListener('click', () => { try { download(portableProfile(trip, { pace: $('pace').value }), 'drivermemory-profile.json'); } catch (e) { showError(e); } });
$('export-trip').addEventListener('click', () => { try { download(exportableTrip(trip), 'drivermemory-trip.json'); } catch (e) { showError(e); } });
$('preview').addEventListener('click', () => { try { $('report-text').textContent = JSON.stringify(insurancePreview(trip, true), null, 2); $('report').hidden = false; } catch (e) { showError(e); } });
$('close-preview').addEventListener('click', () => { $('report-text').textContent = ''; $('report').hidden = true; });
$('clear').addEventListener('click', () => { trip = null; $('report-text').textContent = ''; $('pace').value = 'balanced'; render(); });
$('premium').addEventListener('input', () => { try { $('saving').textContent = `$${savingsScenario(Number($('premium').value)).annual_saving.toFixed(2)}`; } catch { $('saving').textContent = '--'; } });
render();
