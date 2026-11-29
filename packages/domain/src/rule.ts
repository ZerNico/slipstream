import { Schema, Struct } from "effect";
import { CollectionId, RuleId, UserId } from "./ids.ts";
import { evaluateMatcher, Matcher, type MatchResult } from "./matcher.ts";
import type { Programme } from "./programme.ts";
import { Retention } from "./recording.ts";
import { Instant, Padding, padRange, type TimeRange } from "./time.ts";

/** The longest rule name; long enough for any title "Record every…" names a rule after. */
export const ruleNameMaxLength = 200;

/** A standing order to record whatever matches. Rules decide what is recorded, not where. */
export const Rule = Schema.Struct({
  id: RuleId,
  name: Schema.NonEmptyString.check(Schema.isMaxLength(ruleNameMaxLength)),
  enabled: Schema.Boolean,
  ownerId: UserId,
  matcher: Matcher,
  /** Start early / keep after. */
  padding: Padding,
  retention: Retention,
  /** The collection recordings of this rule go to; wins over matcher specificity. */
  collectionId: Schema.optionalKey(CollectionId),
  createdAt: Instant,
  /**
   * "Only episodes you don't have yet" (true) or "Every airing" (false): whether an airing of an
   * episode the owner already has or has scheduled is left out (recording model §3.6).
   */
  skipRepeats: Schema.Boolean,
  /** The owner said "No thanks" to grouping its programmes in a collection (§3.3). */
  offerDeclined: Schema.Boolean,
}).annotate({ identifier: "Rule" });
export type Rule = typeof Rule.Type;

/** Fields the server sets: who, when, and the answer to the collection offer (its own action). */
const serverFields = ["id", "ownerId", "createdAt", "offerDeclined"] as const;

/**
 * What someone sends to create a rule; the owner is the caller. `offerDeclined` is set only by
 * `POST /rules/:id/offer/decline`.
 */
export const RuleInput = Rule.mapFields((fields) => Struct.omit(fields, serverFields)).annotate({
  identifier: "RuleInput",
});
export type RuleInput = typeof RuleInput.Type;

/** What a client sends to make a rule: no id, owner, creation time or offer answer. */
export type RuleDraft = RuleInput;

/**
 * A partial update; absent fields stay as they are. `collectionId: null` sends the rule back to
 * Automatic (an absent key cannot say that).
 */
export const RuleUpdate = Rule.mapFields((fields) => ({
  ...Struct.map(Struct.omit(fields, [...serverFields, "collectionId"]), Schema.optionalKey),
  collectionId: Schema.optionalKey(Schema.NullOr(CollectionId)),
})).annotate({
  identifier: "RuleUpdate",
});
export type RuleUpdate = typeof RuleUpdate.Type;

/** A programme a rule wants recorded, with the padded range to retain. */
export interface RuleMatch {
  readonly rule: Rule;
  readonly programme: Programme;
  readonly range: TimeRange;
  readonly match: MatchResult;
}

/** Matches one rule against one programme. Disabled rules never match. */
export const matchRule = (
  rule: Rule,
  programme: Programme,
  timeZone: string,
): RuleMatch | undefined => {
  if (!rule.enabled) return undefined;
  const match = evaluateMatcher(rule.matcher, programme, timeZone);
  if (match === undefined) return undefined;
  return { rule, programme, range: padRange(programme, rule.padding), match };
};
