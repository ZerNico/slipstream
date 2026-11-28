import { describe, expect, it, vi } from "vitest";
import { startRenewal } from "./renewal.ts";

/** A recovery whose server answers are queued by the test. */
const setup = () => {
  const answers: (() => Promise<string>)[] = [];
  const renew = vi.fn<() => Promise<string>>(() =>
    (answers.shift() ?? (() => Promise.reject(new Error("offline"))))(),
  );
  const onRenewed = vi.fn<(uri: string) => void>();
  const onFailed = vi.fn<() => void>();
  const renewal = startRenewal({ renew, onRenewed, onFailed });
  const answer = (uri: string) => answers.push(() => Promise.resolve(uri));
  return { renewal, renew, onRenewed, onFailed, answers, answer };
};

describe("startRenewal", () => {
  it("never renews on its own", async () => {
    const { renewal, renew } = setup();
    await Promise.resolve();
    expect(renew).not.toHaveBeenCalled();
    renewal.stop();
  });

  it("renews right away after a refusal, but only once until playback works again", async () => {
    const { renewal, renew, onRenewed, answer } = setup();
    answer("/hls/2.m3u8");
    answer("/hls/3.m3u8");

    expect(renewal.recover()).toBe(true);
    await vi.waitFor(() => expect(onRenewed).toHaveBeenLastCalledWith("/hls/2.m3u8"));
    expect(renew).toHaveBeenCalledTimes(1);

    // Refused again before the new playlist played: no second retry.
    expect(renewal.recover()).toBe(false);
    expect(renew).toHaveBeenCalledTimes(1);

    // Once it plays, a later refusal may renew again.
    renewal.playing();
    expect(renewal.recover()).toBe(true);
    await vi.waitFor(() => expect(onRenewed).toHaveBeenLastCalledWith("/hls/3.m3u8"));
    renewal.stop();
  });

  it("gives up when the renewal after a refusal fails", async () => {
    const { renewal, onFailed } = setup();
    expect(renewal.recover()).toBe(true);
    await vi.waitFor(() => expect(onFailed).toHaveBeenCalledTimes(1));
    renewal.stop();
  });

  it("does nothing once stopped, even for an answer still in flight", async () => {
    const { renewal, onRenewed, answers } = setup();
    const pending = Promise.withResolvers<string>();
    answers.push(() => pending.promise);
    expect(renewal.recover()).toBe(true);
    renewal.stop();
    pending.resolve("/hls/2.m3u8");
    await pending.promise;
    await Promise.resolve();
    expect(onRenewed).not.toHaveBeenCalled();
    expect(renewal.recover()).toBe(false);
  });
});
