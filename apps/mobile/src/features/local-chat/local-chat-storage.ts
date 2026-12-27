import { writeFileAtomically } from "../../lib/atomic-file";

/** Where the local chat config and conversation history live on the device. */
export interface LocalChatStorage {
  readonly load: () => Promise<string | null>;
  readonly save: (serialized: string) => Promise<void>;
  readonly remove: () => Promise<void>;
}

const LOCAL_CHAT_DIRECTORY = "local-chat";
const LOCAL_CHAT_FILE = "state.json";

async function getStateFile() {
  const { Directory, File, Paths } = await import("expo-file-system");
  const directory = new Directory(Paths.document, LOCAL_CHAT_DIRECTORY);
  directory.create({ idempotent: true, intermediates: true });
  return new File(directory, LOCAL_CHAT_FILE);
}

/**
 * Device storage for local chat. `expo-file-system` loads lazily so pure modules and tests can
 * import the store without a native runtime.
 */
export const expoLocalChatStorage: LocalChatStorage = {
  load: async () => {
    const file = await getStateFile();
    if (!file.exists) return null;
    return await file.text();
  },
  save: async (serialized) => {
    const file = await getStateFile();
    await writeFileAtomically(file, serialized);
  },
  remove: async () => {
    const file = await getStateFile();
    if (file.exists) file.delete();
  },
};

export type MemoryLocalChatStorage = LocalChatStorage & {
  readonly read: () => string | null;
  readonly writeCount: () => number;
};

/** In-memory storage for tests and for a session where device storage is unavailable. */
export function createMemoryLocalChatStorage(
  initial: string | null = null,
): MemoryLocalChatStorage {
  let value = initial;
  let writes = 0;
  return {
    load: async () => value,
    save: async (serialized) => {
      writes += 1;
      value = serialized;
    },
    remove: async () => {
      value = null;
    },
    read: () => value,
    writeCount: () => writes,
  };
}
