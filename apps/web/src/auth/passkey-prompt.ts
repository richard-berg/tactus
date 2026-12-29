export function cancelled(error: unknown) {
  return (
    error instanceof Error &&
    (error.name === 'AbortError' || error.name === 'NotAllowedError')
  );
}
