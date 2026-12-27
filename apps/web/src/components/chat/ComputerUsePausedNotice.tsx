import { Button } from "../ui/button";
import { useComputerUsePause } from "./useComputerUsePause";

export function ComputerUsePausedNotice() {
  const { paused, changing, failure, changePause } = useComputerUsePause();
  if (!paused) return null;
  return (
    <div className="mx-3 mb-2 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
      <span role="status">
        {failure === "change" ? "Could not resume computer control" : "Computer control paused"}
      </span>
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={changing}
        onClick={() => void changePause(true)}
      >
        Resume
      </Button>
    </div>
  );
}
