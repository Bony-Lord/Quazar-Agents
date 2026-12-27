import { useEffect, useRef, useState } from "react";

type PauseState = {
  paused: boolean | null;
  changing: boolean;
  failure: "read" | "change" | null;
};
const initial: PauseState = { paused: null, changing: false, failure: null };

export function useComputerUsePause(enabled = true) {
  const [state, setState] = useState(initial);
  const revision = useRef(0);
  const bridge = enabled ? window.desktopBridge : undefined;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Native Escape can supersede both the initial read and an outstanding resume.
  useEffect(() => {
    if (!bridge?.computerUsePause) return;
    const read = ++revision.current;
    const unsubscribe = bridge.onComputerUsePauseChange?.((paused) => {
      revision.current++;
      setState({ ...initial, paused });
    });
    void bridge.computerUsePause().then(
      (paused) => {
        if (revision.current === read) setState({ ...initial, paused });
      },
      () => {
        if (revision.current === read) setState({ ...initial, failure: "read" });
      },
    );
    return () => {
      revision.current++;
      unsubscribe?.();
    };
  }, [bridge]);

  const changePause = async (resume: boolean) => {
    if (!bridge?.computerUsePause) return;
    const request = ++revision.current;
    setState((current) => ({ ...current, changing: true, failure: null }));
    try {
      const paused = await bridge.computerUsePause(resume ? true : "pause");
      if (request !== revision.current) return;
      if (paused === resume) throw new Error("Unconfirmed desktop pause");
      setState({ ...initial, paused });
    } catch {
      if (request !== revision.current) return;
      setState((current) => ({ ...current, changing: false, failure: "change" }));
    }
  };
  return { ...(bridge ? state : initial), changePause };
}
