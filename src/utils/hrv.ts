type RecoveryStatus = 'Optimal' | 'Balanced' | 'Strained';

export interface HrvSummary {
  rmssd: number;
  sdnn: number;
  sampleCount: number;
  recoveryStatus: RecoveryStatus;
}

export interface BleHeartRateMeasurement {
  bpm: number;
  rrIntervalsMs: number[];
}

const MIN_VALID_RR_MS = 250;
const MAX_VALID_RR_MS = 2500;

/**
 * Parses a Bluetooth LE GATT Heart Rate Measurement (0x2A37) payload,
 * extracting both BPM and any physiological RR-intervals (in milliseconds).
 *
 * Flags byte (byte 0):
 *  - bit 0 (0x01): 0 = uint8 BPM, 1 = uint16 LE BPM
 *  - bit 3 (0x08): Energy Expended present (+2 bytes uint16 LE)
 *  - bit 4 (0x10): RR-Interval(s) present (remaining uint16 LE values in 1/1024 s)
 */
export function parseBleHeartRateMeasurementFull(
  bytes: Uint8Array,
): BleHeartRateMeasurement {
  if (bytes.length < 2) {
    return { bpm: 0, rrIntervalsMs: [] };
  }

  const flags = bytes[0];
  const isUint16 = (flags & 0x01) !== 0;
  const hasEnergyExpended = (flags & 0x08) !== 0;
  const hasRrIntervals = (flags & 0x10) !== 0;

  let offset = 1;
  let bpm = 0;

  if (isUint16) {
    if (bytes.length < 3) return { bpm: 0, rrIntervalsMs: [] };
    bpm = bytes[1] | (bytes[2] << 8);
    offset = 3;
  } else {
    bpm = bytes[1];
    offset = 2;
  }

  if (hasEnergyExpended) {
    offset += 2;
  }

  const rrIntervalsMs: number[] = [];
  if (hasRrIntervals) {
    while (offset + 1 < bytes.length) {
      const raw1024 = bytes[offset] | (bytes[offset + 1] << 8);
      offset += 2;
      const ms = Number(((raw1024 / 1024) * 1000).toFixed(1));
      if (ms >= MIN_VALID_RR_MS && ms <= MAX_VALID_RR_MS) {
        rrIntervalsMs.push(ms);
      }
    }
  }

  return { bpm, rrIntervalsMs };
}

/**
 * Computes rolling HRV time-domain metrics (`RMSSD` and `SDNN` in ms) plus
 * a recovery status label from physiological RR-intervals (`250..2500` ms).
 */
export function computeHrvMetrics(rrIntervalsMs: number[]): HrvSummary | null {
  const valid = rrIntervalsMs.filter(
    (v) => Number.isFinite(v) && v >= MIN_VALID_RR_MS && v <= MAX_VALID_RR_MS,
  );
  if (valid.length < 2) return null;

  // RMSSD: root mean square of successive differences
  let sumSqDiff = 0;
  for (let i = 1; i < valid.length; i++) {
    const diff = valid[i] - valid[i - 1];
    sumSqDiff += diff * diff;
  }
  const rmssd = Math.sqrt(sumSqDiff / (valid.length - 1));

  // SDNN: population standard deviation of NN intervals
  const mean = valid.reduce((acc, v) => acc + v, 0) / valid.length;
  const variance = valid.reduce((acc, v) => acc + (v - mean) ** 2, 0) / valid.length;
  const sdnn = Math.sqrt(variance);

  const clampedRmssd = Number(Math.min(300, Math.max(0, rmssd)).toFixed(1));
  const clampedSdnn = Number(Math.min(500, Math.max(0, sdnn)).toFixed(1));

  const recoveryStatus: RecoveryStatus =
    clampedRmssd >= 60 ? 'Optimal' : clampedRmssd >= 35 ? 'Balanced' : 'Strained';

  return {
    rmssd: clampedRmssd,
    sdnn: clampedSdnn,
    sampleCount: valid.length,
    recoveryStatus,
  };
}
