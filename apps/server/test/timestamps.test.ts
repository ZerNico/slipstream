/**
 * Moving MPEG-TS timestamps in place: PTS and DTS of PES headers and the PCR move by the same
 * amount, modulo 2^33, and nothing else in a packet changes; data that is not MPEG-TS is left
 * alone.
 */
import { describe, expect, it } from "vitest";
import { firstTimestamp, shiftTimestamps } from "../src/recordings/timestamps.ts";

const stamp = (prefix: number, value: number) => [
  (prefix << 4) | ((Math.floor(value / 2 ** 30) & 0x07) << 1) | 1,
  Math.floor(value / 2 ** 22) & 0xff,
  ((Math.floor(value / 2 ** 15) & 0x7f) << 1) | 1,
  Math.floor(value / 2 ** 7) & 0xff,
  ((value & 0x7f) << 1) | 1,
];

/** A packet starting a video PES with a PTS and a DTS, its adaptation field holding a PCR. */
const pesPacket = (pts: number, dts: number, pcr: number) => {
  const packet = Buffer.alloc(188, 0xff);
  const adaptation = [
    7,
    0x10,
    Math.floor(pcr / 2 ** 25) & 0xff,
    Math.floor(pcr / 2 ** 17) & 0xff,
    Math.floor(pcr / 2 ** 9) & 0xff,
    Math.floor(pcr / 2) & 0xff,
    ((pcr & 1) << 7) | 0x7e,
    0x00,
  ];
  const pes = [0, 0, 1, 0xe0, 0, 0, 0x80, 0xc0, 10, ...stamp(3, pts), ...stamp(1, dts)];
  Buffer.from([0x47, 0x41, 0x00, 0x30, ...adaptation, ...pes]).copy(packet);
  return packet;
};

const readStamp = (data: Buffer, at: number) =>
  ((data[at]! >> 1) & 0x07) * 2 ** 30 +
  data[at + 1]! * 2 ** 22 +
  (data[at + 2]! >> 1) * 2 ** 15 +
  data[at + 3]! * 2 ** 7 +
  (data[at + 4]! >> 1);

const pcrOf = (data: Buffer) =>
  data[6]! * 2 ** 25 + data[7]! * 2 ** 17 + data[8]! * 2 ** 9 + data[9]! * 2 + (data[10]! >> 7);

describe("MPEG-TS timestamps", () => {
  it("reads the first decode timestamp", () => {
    expect(firstTimestamp(Buffer.concat([pesPacket(9000, 6000, 5000)]))).toBe(6000);
    expect(firstTimestamp(Buffer.alloc(188, 0x47))).toBeUndefined();
    expect(firstTimestamp(Buffer.from("not a stream"))).toBeUndefined();
  });

  it("moves PTS, DTS and PCR by the same amount, across the wrap", () => {
    const near = 2 ** 33 - 1000;
    const data = Buffer.concat([pesPacket(near + 500, near, near - 100), pesPacket(10, 5, 1)]);
    const before = Buffer.from(data);
    expect(shiftTimestamps(data, 4000)).toBe(true);
    expect(readStamp(data, 21)).toBe(3500);
    expect(readStamp(data, 26)).toBe(3000);
    expect(pcrOf(data)).toBe(2900);
    expect(readStamp(data, 188 + 21)).toBe(4010);
    expect(firstTimestamp(data.subarray(188))).toBe(4005);
    // Prefix nibbles, marker bits, PCR extension and payload are as they were.
    expect(data[21]! & 0xf1).toBe(before[21]! & 0xf1);
    expect(data[26]! & 0xf1).toBe(before[26]! & 0xf1);
    expect(data[10]! & 0x7f).toBe(before[10]! & 0x7f);
    expect(data.subarray(31, 188)).toEqual(before.subarray(31, 188));

    expect(shiftTimestamps(data, -4000)).toBe(true);
    expect(data).toEqual(before);
  });

  it("leaves data that is not MPEG-TS alone", () => {
    const data = Buffer.alloc(100, 1);
    expect(shiftTimestamps(data, 4000)).toBe(false);
    expect(data).toEqual(Buffer.alloc(100, 1));
  });
});
