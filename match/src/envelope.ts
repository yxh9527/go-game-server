export function newEnvelope(event: string, payload: unknown): string {
  return JSON.stringify({
    event,
    data: JSON.stringify(payload ?? {}),
  });
}
