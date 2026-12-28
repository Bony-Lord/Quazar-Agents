import { uiFormat } from "~/i18n/uiText";
import { useAtomValue } from "@effect/atom-react";
import {
  AuthProvidersManageScope,
  ProviderDriverKind,
  type EnvironmentId,
  type ServerProvider,
} from "@t3tools/contracts";
import { codexQuotaInstanceId, providerUsageDisplaySource } from "@t3tools/shared/usageLimits";
import { useState } from "react";
import { useEnvironmentScope } from "../../state/session";
import { serverEnvironment } from "../../state/server";
import { usePersistEnvironmentProviderInstanceMutation } from "../../hooks/useSettings";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { ProviderAccountSignIn } from "./ProviderAccountSignIn";

export function CodexUsageSignInDialog({
  environmentId,
  managed,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly managed: ServerProvider;
  readonly onClose: () => void;
}) {
  const instanceId = codexQuotaInstanceId(managed.instanceId);
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const providers = config?.providers ?? [];
  const profile = providers.find((provider) => provider.instanceId === instanceId);
  const mutate = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const canManage = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const [preparing, setPreparing] = useState(false);
  const [created, setCreated] = useState(false);
  const [error, setError] = useState(false);
  const linked = profile && providerUsageDisplaySource(managed, [managed, profile]) === profile;
  const wrongEmail =
    profile?.auth.email &&
    managed.auth.email &&
    profile.auth.email.trim().toLowerCase() !== managed.auth.email.trim().toLowerCase();
  const prepare = async () => {
    setError(false);
    setPreparing(true);
    try {
      const result = await mutate({
        operation: "create",
        instanceId,
        instance: {
          driver: ProviderDriverKind.make("codex"),
          displayName: uiFormat("{0} · Codex usage limits", [managed.displayName ?? "ChatGPT"]),
          enabled: true,
          hidden: true,
          routingRole: "excluded",
          config: { setupMode: "existing", usageProfile: true },
        },
      });
      if (result._tag === "Success") setCreated(true);
      else setError(true);
    } finally {
      setPreparing(false);
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>Connect Codex usage limits</DialogTitle>
          <DialogDescription>
            Sign in with the same account you use for chats
            {managed.auth.email ? ` (${managed.auth.email})` : ""}. Your sign-in will be saved in a
            separate profile inside Quazar Agents.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3 px-6 pb-4 text-sm">
          {linked ? (
            <p role="status">
              Usage limits connected. Quazar Agents will fetch them at the next check.
            </p>
          ) : wrongEmail ? (
            <p role="status">
              A different account was selected. Sign in again with the address shown above.
            </p>
          ) : error ? (
            <p role="alert">
              Could not prepare the Codex profile. Check permissions and try again.
            </p>
          ) : created && !profile ? (
            <p role="status">Preparing the Codex profile…</p>
          ) : profile?.auth.status === "authenticated" ? (
            <p role="status">Signed in. Waiting for usage data and checking the workspace.</p>
          ) : null}
          {profile?.accountLogin && !linked && canManage ? (
            <ProviderAccountSignIn
              environmentId={environmentId}
              instanceId={instanceId}
              driver="codex"
              accountLogin={{ ...profile.accountLogin, modes: ["oauth", "deviceCode"] }}
              isAuthenticated={profile.auth.status === "authenticated"}
            />
          ) : null}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Close
          </Button>
          {!profile && !created && canManage ? (
            <Button disabled={preparing} onClick={() => void prepare()}>
              Prepare sign-in
            </Button>
          ) : null}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
