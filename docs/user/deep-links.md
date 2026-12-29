# Thread Deep Links

On macOS and Linux, use `qagents://` to open a thread in Quazar Agents. T3 Code uses `t3code://`, so you can install both apps side by side. Quazar Agents also recognizes links saved before the rename.

```
qagents://threads/<environmentId>/<threadId>
```

Opening a link takes you to that thread and focuses its window once the app is ready. If you are on a setup, pairing, or connection screen, the newest link waits until you return to the app. If you are already looking at the thread, nothing changes.

Quazar Agents also accepts `qagents://app/<environmentId>/<threadId>`. Use the environment UUID. Aliases like `primary` won't work. The operating system may launch the desktop app even when a malformed link prevents navigation.

Include a thread link in a notification, log entry or message to return to the conversation that produced a result.
