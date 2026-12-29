// A worker has finished successfully, but crashes before its reports drain.
import { flushWorkerReports, reportWorkerFailure } from '../instrument.ts';

process.exitCode = 0;
reportWorkerFailure('synthetic worker error');
const flushing = flushWorkerReports();
setImmediate(() => {
  throw new Error('synthetic crash during flush');
});
await flushing;
