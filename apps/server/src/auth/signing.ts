/**
 * The server's signing key and what it signs: HLS URL tokens (players do not send auth headers)
 * and the CSRF token bound to a browser session.
 *
 * The key is derived (`SecretKey.derive`, HKDF-SHA256 under {@link SIGNING_LABEL}) from
 * `secret.key` in the config directory, the file that also seals source secrets, and never
 * stored: a copied database or backup cannot forge playlist links or CSRF tokens.
 */
import { Context, Effect, Layer, Schema } from "effect";
import { hmac, safeEqual } from "./crypto.ts";
import { SecretKey } from "./secret-key.ts";

/**
 * What an HLS token allows: one user reading one playlist family, inside a time window, for as
 * long as the sign-in it was issued under lasts (as Plex's and Jellyfin's stream URLs carry the
 * sign-in's own token). There is no expiry of its own: every playlist request checks the sign-in
 * and what its user may see, every segment request the sign-in, so a player never has to swap
 * in a new URL while it plays.
 */
export const HlsGrant = Schema.Struct({
  /** User the playback belongs to. */
  u: Schema.String,
  /**
   * `live:<channelId>`, `range:<channelId>:<from>:<to>`, `rec:<recordingId>` for playlists, or
   * `cap:<captureId>` for segment files.
   */
  s: Schema.String,
  /** The sign-in (session row) it was issued under; it dies with it (sign-out, revoked device). */
  sid: Schema.String,
  /** Start of the time window the grant opens, epoch ms; segments outside it are refused. */
  from: Schema.optionalKey(Schema.Number),
  /**
   * End of the window, epoch ms. Live playlist tokens have none (their window moves with the
   * live edge); every segment token has one, a live one a few target durations ahead.
   */
  to: Schema.optionalKey(Schema.Number),
  /**
   * The playlist the grant opens under its scope: a media playlist's rung (a conversion
   * variant, `transcode/variant.ts`, or `original`), carried on into its segments, or a
   * session's multivariant playlist (`ladder-…`).
   */
  x: Schema.optionalKey(Schema.String),
  /**
   * The channel a converting playlist plays, so its conversion counts as in use (shared by
   * everyone converting the channel the same way).
   */
  c: Schema.optionalKey(Schema.String),
  /**
   * The picture conversion a converting session counts for away from the live edge
   * (`sessionStream`): its own, since it converts segments nobody else asks for.
   */
  k: Schema.optionalKey(Schema.String),
  /**
   * The playback session a playlist or segment belongs to: a multivariant playlist lists its
   * ladder, and a picture conversion counts against the limit once per session, for the rung it
   * fetches now.
   */
  p: Schema.optionalKey(Schema.String),
  /**
   * The device plays the original picture: while every picture conversion is in use, a converted
   * rung's segment comes with the original picture instead (its sound as the rung has it).
   */
  o: Schema.optionalKey(Schema.Boolean),
});
export type HlsGrant = typeof HlsGrant.Type;

const decodeGrant = Schema.decodeUnknownOption(Schema.fromJsonString(HlsGrant));

/** The HKDF label: another label derives an unrelated key from the same file. */
export const SIGNING_LABEL = "slipstream signing key v1";

/** Signs and verifies tokens with a key derived from `secret.key`. */
export class Signing extends Context.Service<
  Signing,
  {
    /** A URL-safe token for a grant. */
    readonly signGrant: (grant: HlsGrant) => string;
    /** The grant in a token if the signature holds. */
    readonly verifyHls: (token: string) => HlsGrant | undefined;
    /** The CSRF token for a browser session; the web client echoes it in `x-csrf-token`. */
    readonly csrfFor: (sessionToken: string) => string;
  }
>()("@slipstream/server/Signing") {
  static readonly layer = Layer.effect(
    Signing,
    Effect.gen(function* () {
      const key = (yield* SecretKey).derive(SIGNING_LABEL);

      const signGrant = (grant: HlsGrant) => {
        const body = Buffer.from(JSON.stringify(grant)).toString("base64url");
        return `${body}.${hmac(key, `hls:${body}`)}`;
      };

      return Signing.of({
        signGrant,
        verifyHls: (token) => {
          const [body, signature] = token.split(".");
          if (body === undefined || signature === undefined) return undefined;
          if (!safeEqual(signature, hmac(key, `hls:${body}`))) return undefined;
          const grant = decodeGrant(Buffer.from(body, "base64url").toString("utf8"));
          return grant._tag === "Some" ? grant.value : undefined;
        },
        csrfFor: (sessionToken) => hmac(key, `csrf:${sessionToken}`),
      });
    }),
  );
}
