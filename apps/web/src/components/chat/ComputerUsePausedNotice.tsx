import { PauseCircleIcon, RefreshCwIcon } from "lucide-react";
import { useUiLocale } from "../../i18n/uiText";
import { Button } from "../ui/button";
import { useComputerUsePause } from "./useComputerUsePause";

export function ComputerUsePausedNotice() {
  const ru = useUiLocale().startsWith("ru");
  const { paused, changing, failure, changePause, refreshPause } = useComputerUsePause();
  if (!paused && !failure) return null;
  return (
    <div className="mx-3 mb-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-warning/30 bg-warning/5 px-3 py-2 text-xs">
      <span className="flex items-center gap-2" role="status">
        <PauseCircleIcon className="size-4 shrink-0 text-warning" />
        {failure === "change"
          ? ru
            ? "Не удалось подтвердить смену режима"
            : "Could not confirm a change in computer control"
          : failure
            ? ru
              ? "Не удалось проверить паузу ПК"
              : "Could not check computer control"
            : ru
              ? "Управление компьютером приостановлено"
              : "Computer control paused"}
      </span>
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={changing}
        onClick={() => void (failure ? refreshPause() : changePause(true))}
      >
        {failure ? (
          <>
            <RefreshCwIcon className="size-3" />
            {ru ? "Проверить снова" : "Retry"}
          </>
        ) : ru ? (
          "Продолжить"
        ) : (
          "Resume"
        )}
      </Button>
    </div>
  );
}
