import { uiText } from "~/i18n/uiText";
import { useEffect, useState } from "react";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";

export function WindowsLoginStartupSettings() {
  const label = uiText("Launch Quazar Agents when you sign in to Windows");
  const startup = window.desktopBridge?.windowsLoginStartup;
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [pending, setPending] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- read the current Windows startup registration
  useEffect(() => {
    let active = true;
    void startup?.()
      .then((value) => {
        if (active) setEnabled(value);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [startup]);

  if (enabled === null || !startup) return null;
  return (
    <SettingsSection title="Application startup">
      <SettingsRow
        title={label}
        control={
          <Switch
            aria-label={label}
            checked={enabled}
            disabled={pending}
            onCheckedChange={(next) => {
              setPending(true);
              void startup(next)
                .then((value) => {
                  setEnabled(value);
                  if (value !== next)
                    throw new Error(uiText("The startup setting did not change."));
                })
                .catch(() =>
                  toastManager.add({
                    type: "error",
                    title: uiText("Could not change Windows startup settings"),
                  }),
                )
                .finally(() => setPending(false));
            }}
          />
        }
      />
    </SettingsSection>
  );
}
