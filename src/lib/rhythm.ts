export interface RhythmConfig {
  burstLikesMin: number;
  burstLikesMax: number;
  burstCommentsMin: number;
  burstCommentsMax: number;
  actionDelayMinSec: number;
  actionDelayMaxSec: number;
  cooldownMinMinutes: number;
  cooldownMaxMinutes: number;
}

export const DEFAULT_RHYTHM_CONFIG: RhythmConfig = {
  burstLikesMin: 2,
  burstLikesMax: 5,
  burstCommentsMin: 1,
  burstCommentsMax: 2,
  actionDelayMinSec: 10,
  actionDelayMaxSec: 25,
  cooldownMinMinutes: 2,
  cooldownMaxMinutes: 5,
};

export interface RhythmRiskAssessment {
  isTooFast: boolean;
  reasons: string[];
  peakLikesPerMin: number;
  peakCommentsPerMin: number;
}

const SAFE_MIN_ACTION_DELAY_SEC = 8;
const SAFE_MAX_LIKES_PER_MIN = 5;
const SAFE_MAX_COMMENTS_PER_MIN = 2;

function toNonNegativeNumber(value: number): number {
  if (!Number.isFinite(value) || value < 0) return 0;
  return value;
}

/**
 * Evaluates whether the configured burst/delay/cooldown rhythm is aggressive enough
 * to risk triggering a Facebook checkpoint (non-blocking advisory for UI).
 */
export function evaluateRhythmRisk(config: RhythmConfig): RhythmRiskAssessment {
  const burstLikesMax = Math.max(
    toNonNegativeNumber(config.burstLikesMin),
    toNonNegativeNumber(config.burstLikesMax)
  );
  const burstCommentsMax = Math.max(
    toNonNegativeNumber(config.burstCommentsMin),
    toNonNegativeNumber(config.burstCommentsMax)
  );
  const actionDelayMinSec = toNonNegativeNumber(config.actionDelayMinSec);
  const cooldownMinMinutes = toNonNegativeNumber(config.cooldownMinMinutes);

  const reasons: string[] = [];

  if (actionDelayMinSec < SAFE_MIN_ACTION_DELAY_SEC) {
    reasons.push(
      `Jeda antar-aksi minimum (${actionDelayMinSec} detik) di bawah ${SAFE_MIN_ACTION_DELAY_SEC} detik.`
    );
  }

  const maxBurstPosts = Math.max(burstLikesMax, burstCommentsMax);
  let peakLikesPerMin = 0;
  let peakCommentsPerMin = 0;

  if (maxBurstPosts > 0) {
    const minBurstDurationSec =
      maxBurstPosts > 1 ? (maxBurstPosts - 1) * actionDelayMinSec : 0;
    const minCycleSec = minBurstDurationSec + cooldownMinMinutes * 60;

    if (minCycleSec < 60) {
      const cyclesPerMin = 60 / Math.max(1, minCycleSec);
      peakLikesPerMin = Number((burstLikesMax * cyclesPerMin).toFixed(1));
      peakCommentsPerMin = Number((burstCommentsMax * cyclesPerMin).toFixed(1));
    } else {
      const maxPostsIn60s =
        actionDelayMinSec > 0
          ? Math.floor(60 / actionDelayMinSec) + 1
          : maxBurstPosts;
      peakLikesPerMin = Math.min(burstLikesMax, maxPostsIn60s);
      peakCommentsPerMin = Math.min(burstCommentsMax, maxPostsIn60s);
    }
  }

  if (
    peakLikesPerMin > SAFE_MAX_LIKES_PER_MIN ||
    peakCommentsPerMin > SAFE_MAX_COMMENTS_PER_MIN
  ) {
    reasons.push(
      `Estimasi puncak aksi (${peakLikesPerMin} like & ${peakCommentsPerMin} komentar/menit) melampaui batas aman ${SAFE_MAX_LIKES_PER_MIN} like + ${SAFE_MAX_COMMENTS_PER_MIN} komentar per menit.`
    );
  }

  return {
    isTooFast: reasons.length > 0,
    reasons,
    peakLikesPerMin,
    peakCommentsPerMin,
  };
}

export interface BurstTargetInput {
  burstLikesMin: number;
  burstLikesMax: number;
  burstCommentsMin: number;
  burstCommentsMax: number;
  remainingLikes: number;
  remainingComments: number;
  unlimitedQuota?: boolean;
  rollInt: (min: number, max: number) => number;
}

export interface BurstTargetResult {
  targetLikes: number;
  targetComments: number;
}

/**
 * Rolls randomized like/comment targets for a single wave, capped by remaining
 * daily quota when unlimitedQuota is disabled, and ensuring targetComments <= targetLikes
 * since comments are always paired with a like (LIKE_AND_COMMENT).
 */
export function computeBurstTargets(input: BurstTargetInput): BurstTargetResult {
  const likesLow = Math.max(0, Math.floor(input.burstLikesMin));
  const likesHigh = Math.max(likesLow, Math.floor(input.burstLikesMax));
  const commentsLow = Math.max(0, Math.floor(input.burstCommentsMin));
  const commentsHigh = Math.max(commentsLow, Math.floor(input.burstCommentsMax));

  const rawTargetLikes = Math.max(0, input.rollInt(likesLow, likesHigh));
  const rawTargetComments = Math.max(0, input.rollInt(commentsLow, commentsHigh));

  const unlimited = Boolean(input.unlimitedQuota);
  const safeRemainingLikes = Math.max(0, Math.floor(input.remainingLikes));
  const safeRemainingComments = Math.max(0, Math.floor(input.remainingComments));

  const targetLikes = unlimited
    ? rawTargetLikes
    : Math.min(rawTargetLikes, safeRemainingLikes);
  const cappedComments = unlimited
    ? rawTargetComments
    : Math.min(rawTargetComments, safeRemainingComments);

  return {
    targetLikes,
    targetComments: Math.min(cappedComments, targetLikes),
  };
}
