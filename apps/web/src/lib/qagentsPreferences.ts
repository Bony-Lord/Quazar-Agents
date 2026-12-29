export const preferenceKeys = {
  computerView: "qagents:computer-view-settings",
  panelLayout: "qagents:work-panel:layout:v1",
  provider: "qagents.connect-provider",
  skyLocation: "qagents.sky-location.v1",
  panelVisibility: "qagents:work:",
} as const;

function movePreference(storage: Storage, from: string, to: string) {
  try {
    const previous = storage.getItem(from);
    if (previous === null) return;
    if (storage.getItem(to) === null) {
      storage.setItem(to, previous);
      if (storage.getItem(to) !== previous) return;
    }
    // Never let an older value reappear after the user clears a current preference.
    storage.removeItem(from);
  } catch {
    // A full or restricted store may recover on the next launch.
  }
}

export function migrateQagentsPreferences(host: Pick<Window, "localStorage" | "sessionStorage">) {
  try {
    const store = host.localStorage;
    movePreference(store, "mtcode:computer-view-settings", preferenceKeys.computerView);
    movePreference(store, "mtcode:work-panel:layout:v1", preferenceKeys.panelLayout);
    movePreference(store, "mtcode.connect-provider", preferenceKeys.provider);
    movePreference(store, "mt-code.sky-location.v1", preferenceKeys.skyLocation);
  } catch {
    // Private windows can deny access to local storage independently of session storage.
  }
  try {
    const store = host.sessionStorage;
    const prefix = "mtcode:work:";
    // Snapshot the keys first. Adding or removing entries can reorder them.
    const keys = Array.from({ length: store.length }, (_, i) => store.key(i));
    for (const key of keys) {
      if (key?.startsWith(prefix)) {
        movePreference(store, key, preferenceKeys.panelVisibility + key.slice(prefix.length));
      }
    }
  } catch {
    // Session storage is optional.
  }
}
