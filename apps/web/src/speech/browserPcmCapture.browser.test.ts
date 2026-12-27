import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { createBrowserPcmCapture } from "./browserPcmCapture";
import { requestMicrophone } from "./requestMicrophone";

it("records from the chosen microphone, cancels an unanswered prompt, and stops a late stream", async () => {
  let grantPermission!: (media: MediaStream) => void;
  const permission = new Promise<MediaStream>((resolve) => {
    grantPermission = resolve;
  });
  using microphone = vi.spyOn(navigator.mediaDevices, "getUserMedia").mockReturnValue(permission);
  const capture = createBrowserPcmCapture(
    {
      getMicrophoneId: async () => "blue-yeti",
      onLevel: vi.fn(),
      onDurationLimit: vi.fn(),
      onError: vi.fn(),
    },
    async () => ({ locale: "en", transcribe: async () => "" }),
  );
  const abort = new AbortController();
  await capture.transcriber.prepare({ signal: abort.signal });
  const rejected = vi.fn();
  const preparing = capture.recorder.prepareToRecordAsync(abort.signal).catch(rejected);
  await vi.waitFor(() =>
    expect(microphone).toHaveBeenCalledExactlyOnceWith({
      audio: { deviceId: { exact: "blue-yeti" } },
    }),
  );
  abort.abort();
  const stop = vi.fn();
  try {
    await vi.waitFor(() => expect(rejected).toHaveBeenCalledWith(abort.signal.reason));
  } finally {
    grantPermission({ getTracks: () => [{ stop }] } as unknown as MediaStream);
    await preparing;
  }
  await vi.waitFor(() => expect(stop).toHaveBeenCalledOnce());
});

it("falls back to the system default when the saved microphone is gone, and reports other failures", async () => {
  const media = {} as MediaStream;
  using microphone = vi
    .spyOn(navigator.mediaDevices, "getUserMedia")
    .mockRejectedValueOnce(new DOMException("gone", "OverconstrainedError"))
    .mockResolvedValueOnce(media);
  await expect(requestMicrophone("blue-yeti")).resolves.toBe(media);
  expect(microphone).toHaveBeenLastCalledWith({ audio: true });

  const denied = new DOMException("denied", "NotAllowedError");
  microphone.mockRejectedValueOnce(denied);
  await expect(requestMicrophone("blue-yeti")).rejects.toBe(denied);
  expect(microphone).toHaveBeenCalledTimes(3);
});

it("processes synthetic local audio through the real worklet and releases the stream on stop", async () => {
  // Chromium gates AudioContext.resume() on a real user gesture, like the Dictate button.
  await userEvent.click(document.body, { position: { x: 1, y: 1 } });
  // The graph is connected only to a virtual MediaStream, never to the speakers or microphone.
  const source = new AudioContext();
  const tone = source.createOscillator();
  const target = source.createMediaStreamDestination();
  tone.frequency.value = 350;
  tone.connect(target);
  using microphone = vi
    .spyOn(navigator.mediaDevices, "getUserMedia")
    .mockResolvedValue(target.stream);
  const levels: number[] = [];
  const onError = vi.fn();
  const abort = new AbortController();
  const transcribe = vi.fn(async () => "synthetic");
  const capture = createBrowserPcmCapture(
    {
      getMicrophoneId: () => "fixture",
      onLevel: (level) => levels.push(level),
      onError,
      onDurationLimit: vi.fn(),
    },
    async () => ({ locale: "ru", transcribe }),
  );
  try {
    tone.start();
    await source.resume();
    await capture.transcriber.prepare({ signal: abort.signal });
    await capture.recorder.prepareToRecordAsync(abort.signal);
    capture.recorder.record({ forDuration: 10 });
    await vi.waitFor(() => expect(levels.some((level) => level > 0.1)).toBe(true), {
      timeout: 4_000,
    });
    await capture.recorder.stop();
    expect(microphone).toHaveBeenCalledOnce();
    expect(onError).not.toHaveBeenCalled();
    expect(levels.at(-1)).toBe(0);
    expect(target.stream.getAudioTracks()[0]?.readyState).toBe("ended");
    const uri = capture.recorder.uri;
    if (!uri?.startsWith("blob:")) throw new Error("Missing local PCM recording");
    const pcm = new Float32Array(await (await fetch(uri)).arrayBuffer());
    expect(pcm.length).toBeGreaterThan(100);
    expect(pcm.some((sample) => Math.abs(sample) > 0.1)).toBe(true);
    expect(pcm.every(Number.isFinite)).toBe(true);
    expect(transcribe).not.toHaveBeenCalled();
    capture.deleteRecording(uri);
    expect(capture.recorder.uri).toBeNull();
  } finally {
    abort.abort();
    capture.cancelRecording();
    if (capture.recorder.uri) capture.deleteRecording(capture.recorder.uri);
    tone.stop();
    target.stream.getTracks().forEach((track) => track.stop());
    await source.close();
  }
});
