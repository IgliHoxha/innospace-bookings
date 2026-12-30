// The scheduler's partner API, stubbed so no request ever leaves the process.
import { vi } from "vitest";
import { SCHEDULER_KEY, SCHEDULER_URL } from "./fixtures";

type FetchMock = ReturnType<typeof vi.fn>;

/** One call as the scheduler would have received it. */
export interface SchedulerCall {
  method: string;
  ref: string;
  authorization: string | undefined;
  body: Record<string, unknown> | undefined;
}

/** What the stand-in scheduler answers: a status and a JSON body, or an error to throw as a dead network would. */
export type SchedulerAnswer = { status: number; body: unknown } | Error;

export const RESERVED: SchedulerAnswer = {
  status: 201,
  body: { ok: true, created: true, booth: "Booth 2" },
};
export const TAKEN: SchedulerAnswer = {
  status: 409,
  body: { ok: false, error: "None of the 3 spaces is free at that time." },
};
export const RELEASED: SchedulerAnswer = {
  status: 200,
  body: { ok: true, cancelled: 1 },
};
export const DOWN: SchedulerAnswer = new Error("fetch failed");

const PREFIX = `${SCHEDULER_URL}/api/partner/reservations/`;

/** Switch the link on and stub fetch: scheduler calls get `answer` (by method when a function), anything else Telegram's ok. */
export function stubScheduler(
  answer: SchedulerAnswer | ((call: SchedulerCall) => SchedulerAnswer) = (
    call,
  ) => (call.method === "DELETE" ? RELEASED : RESERVED),
): FetchMock {
  vi.stubEnv("SCHEDULER_API_URL", SCHEDULER_URL);
  vi.stubEnv("SCHEDULER_API_KEY", SCHEDULER_KEY);
  const fetchMock = vi.fn(async (url: string, init: RequestInit = {}) => {
    if (!String(url).startsWith(PREFIX)) {
      return { status: 200, json: () => Promise.resolve({ ok: true }) };
    }
    const said =
      typeof answer === "function" ? answer(callOf(url, init)) : answer;
    if (said instanceof Error) throw said;
    return { status: said.status, json: () => Promise.resolve(said.body) };
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function callOf(url: string, init: RequestInit): SchedulerCall {
  const headers = (init.headers ?? {}) as Record<string, string>;
  return {
    method: init.method ?? "GET",
    ref: decodeURIComponent(String(url).slice(PREFIX.length)),
    authorization: headers.Authorization,
    body:
      typeof init.body === "string"
        ? (JSON.parse(init.body) as Record<string, unknown>)
        : undefined,
  };
}

/** Every call that reached the scheduler, in order; Telegram's are left out. */
export function schedulerCalls(fetchMock: FetchMock): SchedulerCall[] {
  return fetchMock.mock.calls
    .filter(([url]) => String(url).startsWith(PREFIX))
    .map(([url, init]) => callOf(url as string, (init ?? {}) as RequestInit));
}
