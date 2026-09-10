import * as Location from 'expo-location';
import { DeviceMotion, Gyroscope } from 'expo-sensors';
import { captureSession } from './capture-session.mjs';

/** AbortSignal cancels pending setup as well as active native listeners. */
export const startCapture = options => captureSession({ Location, DeviceMotion, Gyroscope }, options);
