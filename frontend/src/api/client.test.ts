import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SESSION_EXPIRED_EVENT, api, errorMessage } from "./client";

const reply = (status: number, body: string) =>
  vi.stubGlobal("fetch", async () => new Response(body, { status }));

beforeEach(() => vi.stubGlobal("window", new EventTarget()));
afterEach(() => vi.unstubAllGlobals());

const messageFor = (request: Promise<unknown>) =>
  request.then(() => "resolved", (err) => errorMessage(err, "fallback"));

it("shows the server's explanation when there is one", async () => {
  reply(409, '{"detail":"A sync is already running."}');
  expect(await messageFor(api.syncManual())).toBe("A sync is already running.");
});

it.each([
  [502, "<html>Bad gateway</html>"],
  [422, '{"detail":[{"msg":"cannot be null"}]}'],
])("falls back when a %i has nothing readable", async (status, body) => {
  reply(status, body);
  expect(await messageFor(api.syncManual())).toBe("fallback");
});

it("announces an expired session, but not a plain signed-out check", async () => {
  const expired = vi.fn();
  window.addEventListener(SESSION_EXPIRED_EVENT, expired);
  reply(401, "{}");
  await api.me().catch(() => undefined);
  expect(expired).not.toHaveBeenCalled();
  await api.syncStatus().catch(() => undefined);
  expect(expired).toHaveBeenCalledOnce();
});
