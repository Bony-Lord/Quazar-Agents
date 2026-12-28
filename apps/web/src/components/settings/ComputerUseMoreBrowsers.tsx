import { useState } from "react";
import { useUiLocale } from "../../i18n/uiText";

import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { BraveIcon, EdgeIcon, FirefoxIcon } from "./browserBrandIcons";
import { SettingRowTitle, SettingsRow } from "./settingsLayout";

/** Chromium/Firefox setup disclosure for Computer Use settings. */
export function ComputerUseMoreBrowsers() {
  const [open, setOpen] = useState(false);
  const ru = useUiLocale().startsWith("ru");

  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <SettingsRow
        title={
          <SettingRowTitle icon={<EdgeIcon className="size-5" />}>
            {ru ? "Другие браузеры" : "More browsers"}
          </SettingRowTitle>
        }
        description={
          ru
            ? "То же расширение для браузеров на Chromium."
            : "Set up the same extension in other Chromium browsers."
        }
        control={
          <CollapsibleTrigger
            render={<Button type="button" variant="outline" size="sm" />}
            aria-controls="computer-use-more-browsers"
          >
            {open ? (ru ? "Скрыть" : "Hide") : ru ? "Показать" : "Show"}
          </CollapsibleTrigger>
        }
      >
        <CollapsiblePanel id="computer-use-more-browsers">
          <div className="mt-2 space-y-3 rounded-xl bg-muted/20 px-3 py-3">
            <div className="flex items-center gap-3">
              <EdgeIcon className="size-6" />
              <div className="min-w-0">
                <p className="text-sm font-medium text-foreground">Microsoft Edge</p>
                <p className="text-sm text-muted-foreground">
                  {ru
                    ? "Загрузи распакованное расширение на edge://extensions"
                    : "Load the unpacked extension from edge://extensions"}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-3">
              <BraveIcon className="size-6" />
              <div className="min-w-0">
                <p className="text-sm font-medium text-foreground">Brave</p>
                <p className="text-sm text-muted-foreground">
                  {ru
                    ? "Установи расширение на brave://extensions"
                    : "Same extension via brave://extensions"}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-3 opacity-70">
              <FirefoxIcon className="size-6" />
              <div className="min-w-0">
                <p className="text-sm font-medium text-foreground">Firefox</p>
                <p className="text-sm text-muted-foreground">
                  {ru ? "Пока не поддерживается" : "Not supported yet"}
                </p>
              </div>
            </div>
          </div>
        </CollapsiblePanel>
      </SettingsRow>
    </Collapsible>
  );
}
