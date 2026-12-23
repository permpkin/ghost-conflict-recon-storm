/** A request the server refused, with reasons meant for the reader. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly problems: string[],
  ) {
    super(problems.join(". "));
  }
}

export async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api${path}`, init);
  if (response.ok) return (await response.json()) as T;
  const body = (await response.json().catch(() => null)) as { problems?: string[] } | null;
  throw new ApiError(response.status, body?.problems ?? [`The server answered with an error (${response.status})`]);
}
