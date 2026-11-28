/**
 * What playing one session needs when the server refuses its playlist or a segment (401/403):
 * a new playlist URL from the session (an empty `updateSession`), asked for once until playback
 * works again. Playlist URLs have no expiry of their own (they last as long as the sign-in), so
 * nothing renews them on a timer; a refusal means the sign-in or the server's key changed, or
 * the server forgot the session.
 */

/** What recovering a refused playlist needs. */
export interface RenewalOptions {
  /** Asks the session for its playlist again and answers with the new URL. */
  readonly renew: () => Promise<string>;
  /** A new playlist URL to swap in, keeping the position. */
  readonly onRenewed: (uri: string) => void;
  /** Renewing after the server refused the playlist failed: playback cannot go on. */
  readonly onFailed: () => void;
}

/** The recovery of one playback session, until stopped. */
export interface Renewal {
  /**
   * The server refused the playlist or a segment: renews right away and swaps the new URL in.
   * Only once until playback works again, so a playlist the server keeps refusing ends in the
   * error screen instead of a loop. False when that one retry is already used.
   */
  readonly recover: () => boolean;
  /** Playback is running: a later refusal may retry once more. */
  readonly playing: () => void;
  /** Answers still in flight are ignored. */
  readonly stop: () => void;
}

export const startRenewal = (options: RenewalOptions): Renewal => {
  let stopped = false;
  let inFlight = false;
  /** The one retry after a refusal is used, until playback works on the renewed URL. */
  let retried = false;

  const renew = () => {
    if (stopped || inFlight) return;
    inFlight = true;
    options.renew().then(
      (uri) => {
        inFlight = false;
        if (!stopped) options.onRenewed(uri);
      },
      () => {
        inFlight = false;
        if (!stopped) options.onFailed();
      },
    );
  };

  return {
    recover: () => {
      if (stopped || retried) return false;
      retried = true;
      renew();
      return true;
    },
    playing: () => {
      if (!inFlight) retried = false;
    },
    stop: () => {
      stopped = true;
    },
  };
};
