export type Fetcher = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: unknown }) => Promise<ResponseLike>;

/** The smallest response shape the pipeline actually reads. */
export interface ResponseLike {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  text(): Promise<string>;
  headers: { get(name: string): string | null };
}

export const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
