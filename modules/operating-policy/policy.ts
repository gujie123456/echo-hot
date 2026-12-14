// Site operating envelopes, not framework defaults or provider prices.
export const POLICY = {
  currency: "CNY",
  modelDayMicros: 5_000_000,
  modelMonthMicros: 100_000_000,
  paidCollectionMicros: 0,
  infrastructureMonthMicros: 200_000_000,
  totalMonthMicros: 300_000_000,
  feedbackDays: 30,
  successLogDays: 30,
  failureLogDays: 90,
  auditDays: 180,
  backupHours: 24,
  restoreDrillDays: 31,
  sourceConsecutiveFailures: 3,
  sourceQuietHours: 24,
  sourceFailureWindowHours: 6,
  sourceFailureMinimum: 3,
  sourceFailureRatio: 0.5,
} as const;

export const yuan = (micros: number) => (micros / 1_000_000).toFixed(6);
