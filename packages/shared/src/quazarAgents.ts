export const QUAZAR_AGENTS_NAME = "Quazar Agents";
export const QUAZAR_MARK_PATH =
  "M75.8 99.3A41 41 0 1 1 98.2 79.6L86.2 71.2A26.6 26.6 0 1 0 66.7 87.6ZM69 70.5C83 81.9 91.9 85.6 108 86.9L110 103.4C91.2 102.2 76.6 94.5 69 70.5ZM63.5 39.7C62.6 55.8 65 58.4 81.6 59.4C65 63.5 61.8 67 57.7 83C58.8 67.1 56.2 64.5 39.7 63.5C55.7 59.2 59 55.7 63.5 39.7Z";
export const QUAZAR_AGENTS_GITHUB = { owner: "Bony-Lord", repo: "Quazar-Agents" } as const;
export const QUAZAR_AGENTS_REPOSITORY = `${QUAZAR_AGENTS_GITHUB.owner}/${QUAZAR_AGENTS_GITHUB.repo}`;

// Keep upgrade and profile migration compatible without surfacing the retired label.
export const LEGACY_QUAZAR_APP_BASE_NAME = ["MT", "Code"].join(" ");
export const LEGACY_QUAZAR_APP_ALPHA_NAME = `${LEGACY_QUAZAR_APP_BASE_NAME} (Alpha)`;
export const LEGACY_QUAZAR_APP_DEV_NAME = `${LEGACY_QUAZAR_APP_BASE_NAME} (Dev)`;
