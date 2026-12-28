const defaultSeed = 394121;
export function settings(numRuns: number) {
  const seed = Number(process.env.AUDIENCE_FUZZ_SEED ?? defaultSeed);
  const runs = Number(process.env.AUDIENCE_FUZZ_RUNS ?? numRuns);
  if (!Number.isSafeInteger(seed) || !Number.isSafeInteger(runs) || runs < 1)
    throw new RangeError('Expected an integer seed and positive run count');
  return {
    seed,
    numRuns: runs,
    interruptAfterTimeLimit: process.env.AUDIENCE_FUZZ_RUNS
      ? 1_750_000
      : 105_000,
    markInterruptAsFailure: true,
  };
}
