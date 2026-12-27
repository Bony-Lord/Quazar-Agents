import { ThreadId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { launchPeers, validAssignments } from "./peerTeam.logic";

function pending() {
  let resolve!: (value: boolean) => void;
  const promise = new Promise<boolean>((done) => {
    resolve = done;
  });
  return { resolve, promise };
}

const group = {
  main: ThreadId.make("main-chat"),
  report: true,
  ru: false,
  peers: [
    { id: ThreadId.make("alpha"), title: "Agent A", task: "Review import" },
    { id: ThreadId.make("beta"), title: "Agent B", task: "Check dashboard" },
  ],
};

it("resolves all peer addresses before parallel dispatch and shares only the roster", async () => {
  const barrier = pending();
  const first = pending();
  const send = vi.fn(async (_peer, _text: string) => first.promise);
  const started = launchPeers({
    ...group,
    create: async (peer) => (peer.id === "alpha" ? barrier.promise : true),
    send,
  });
  await Promise.resolve();
  expect(send).not.toHaveBeenCalled();
  barrier.resolve(true);
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
  first.resolve(true);
  expect(await started).toEqual(["sent", "sent"]);
  const [a, b] = send.mock.calls.map((call) => call[1]);
  expect(a).toContain('"id":"beta"');
  expect(a).toContain('"main":"main-chat"');
  expect(a).not.toContain("Check dashboard");
  expect(b).toContain("Check dashboard");
  expect(b).not.toContain("Review import");
});

it("does not start an incomplete group or retry an uncertain delivery", async () => {
  const send = vi.fn(async () => true);
  expect(
    await launchPeers({ ...group, create: async (peer) => peer.id === "alpha", send }),
  ).toEqual(["ready", "unconfirmed"]);
  expect(send).not.toHaveBeenCalled();
  const failOne = vi.fn(async (peer: { id: string }) => {
    if (peer.id === "alpha") throw new Error("lost receipt");
    return true;
  });
  expect(
    await launchPeers({ ...group, report: false, create: async () => true, send: failOne }),
  ).toEqual(["unknown", "sent"]);
  expect(failOne).toHaveBeenCalledTimes(2);
  expect(validAssignments(["Review", "  REVIEW "])).toBe(false);
  expect(validAssignments(["Review", "  "])).toBe(false);
  expect(validAssignments(["Read", "Write", "Review", "Test", "Publish"])).toBe(false);
});
