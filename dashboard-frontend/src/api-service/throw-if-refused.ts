/**
 * apiClient resolves with the raw Response if the server refuses a request. This throws the
 * reason that the server gives, so that a caller cannot take the refusal for a success.
 */
export async function throwIfRefused<T>(result: T): Promise<T> {
  if (result instanceof Response) {
    const body = await result.json().catch(() => null);
    // The routes for API tokens send the reason as "error", the others as "message"
    throw new Error(body?.message || body?.error || `HTTP ${result.status}`);
  }
  return result;
}
