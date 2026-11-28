/**
 * MPEG-TS timestamps, read and moved in place. A capture run's media time starts near zero, so a
 * recording's file that joins several runs (a reconnect, a server restart) jumps back at each
 * one, and players that read the file on their own (Plex, VLC) get its length and seeking wrong.
 * Moving a run's timestamps (PTS and DTS in PES headers, PCR in adaptation fields) by a fixed
 * amount makes it continue the run before it; the fields keep their size, so every segment keeps
 * its bytes count and its place in the file.
 */

/** MPEG-TS packet size. */
const PACKET = 188;
const SYNC = 0x47;
/** Timestamps count 90 kHz ticks modulo 2^33. */
const WRAP = 2 ** 33;
/** 90 kHz ticks per millisecond. */
export const TICKS_PER_MS = 90;

/** `value` modulo 2^33, never negative. */
export const wrap = (value: number): number => ((value % WRAP) + WRAP) % WRAP;

/** Stream ids whose PES packets carry no optional header (ISO 13818-1 2.4.3.7). */
const NO_HEADER = new Set([0xbc, 0xbe, 0xbf, 0xf0, 0xf1, 0xf2, 0xf8, 0xff]);

const readStamp = (data: Buffer, at: number): number =>
  ((data[at]! >> 1) & 0x07) * 2 ** 30 +
  data[at + 1]! * 2 ** 22 +
  (data[at + 2]! >> 1) * 2 ** 15 +
  data[at + 3]! * 2 ** 7 +
  (data[at + 4]! >> 1);

const writeStamp = (data: Buffer, at: number, value: number) => {
  data[at] = (data[at]! & 0xf0) | ((Math.floor(value / 2 ** 30) & 0x07) * 2 + 1);
  data[at + 1] = Math.floor(value / 2 ** 22) & 0xff;
  data[at + 2] = (Math.floor(value / 2 ** 15) & 0x7f) * 2 + 1;
  data[at + 3] = Math.floor(value / 2 ** 7) & 0xff;
  data[at + 4] = (value & 0x7f) * 2 + 1;
};

/** A 5-byte timestamp field with its marker bits set, as a valid one has. */
const validStamp = (data: Buffer, at: number): boolean =>
  (data[at]! & 0x01) === 1 && (data[at + 2]! & 0x01) === 1 && (data[at + 4]! & 0x01) === 1;

/** Where timestamps sit in one packet. */
interface Fields {
  /** Offset of the PCR (6 bytes), when the packet has one. */
  readonly pcr?: number;
  /** Offsets of the PTS and DTS (5 bytes each) of a PES header starting in the packet. */
  readonly stamps: ReadonlyArray<number>;
}

const fieldsOf = (data: Buffer, at: number): Fields => {
  const unitStart = (data[at + 1]! & 0x40) !== 0;
  const control = (data[at + 3]! >> 4) & 0x03;
  let payload = at + 4;
  let pcr: number | undefined;
  if ((control & 0x02) !== 0) {
    const length = data[at + 4]!;
    if (length >= 7 && (data[at + 5]! & 0x10) !== 0) pcr = at + 6;
    payload = at + 5 + length;
  }
  const stamps: Array<number> = [];
  const end = at + PACKET;
  if (
    unitStart &&
    (control & 0x01) !== 0 &&
    payload + 14 <= end &&
    data[payload] === 0 &&
    data[payload + 1] === 0 &&
    data[payload + 2] === 1 &&
    !NO_HEADER.has(data[payload + 3]!) &&
    (data[payload + 6]! & 0xc0) === 0x80
  ) {
    const flags = data[payload + 7]! >> 6;
    if ((flags & 0x02) !== 0 && validStamp(data, payload + 9)) stamps.push(payload + 9);
    if (flags === 0x03 && payload + 19 <= end && validStamp(data, payload + 14)) {
      stamps.push(payload + 14);
    }
  }
  return pcr === undefined ? { stamps } : { pcr, stamps };
};

/** Whether `data` is whole MPEG-TS packets. */
const isTransportStream = (data: Buffer): boolean => {
  if (data.length === 0 || data.length % PACKET !== 0) return false;
  for (let at = 0; at < data.length; at += PACKET) if (data[at] !== SYNC) return false;
  return true;
};

/**
 * The first decode timestamp in `data` (the DTS, else the PTS, of the first PES header), or
 * `undefined` when it holds none or is not MPEG-TS.
 */
export const firstTimestamp = (data: Buffer): number | undefined => {
  if (!isTransportStream(data)) return undefined;
  for (let at = 0; at < data.length; at += PACKET) {
    const { stamps } = fieldsOf(data, at);
    const decode = stamps[1] ?? stamps[0];
    if (decode !== undefined) return readStamp(data, decode);
  }
  return undefined;
};

/**
 * Moves every timestamp in `data` by `ticks` (90 kHz, modulo 2^33), in place. Returns whether
 * it did: data that is not MPEG-TS is left as it is.
 */
export const shiftTimestamps = (data: Buffer, ticks: number): boolean => {
  if (!isTransportStream(data)) return false;
  if (wrap(ticks) === 0) return true;
  for (let at = 0; at < data.length; at += PACKET) {
    const { pcr, stamps } = fieldsOf(data, at);
    for (const stamp of stamps) writeStamp(data, stamp, wrap(readStamp(data, stamp) + ticks));
    if (pcr !== undefined) {
      const base =
        data[pcr]! * 2 ** 25 +
        data[pcr + 1]! * 2 ** 17 +
        data[pcr + 2]! * 2 ** 9 +
        data[pcr + 3]! * 2 +
        (data[pcr + 4]! >> 7);
      const moved = wrap(base + ticks);
      data[pcr] = Math.floor(moved / 2 ** 25) & 0xff;
      data[pcr + 1] = Math.floor(moved / 2 ** 17) & 0xff;
      data[pcr + 2] = Math.floor(moved / 2 ** 9) & 0xff;
      data[pcr + 3] = Math.floor(moved / 2) & 0xff;
      data[pcr + 4] = ((moved & 0x01) << 7) | (data[pcr + 4]! & 0x7f);
    }
  }
  return true;
};
