import type { CSSProperties } from "react";
import { useRef, useState } from "react";
import { ImageIcon, OrbitIcon, PaletteIcon } from "lucide-react";
import {
  DEFAULT_APP_ICON_SELECTION,
  DEFAULT_ENVIRONMENT_IDENTIFICATION_MODE,
  DEFAULT_SIDEBAR_ARTWORK_SELECTION,
  DEFAULT_UNIFIED_SETTINGS,
  MAX_CUSTOM_APP_ICON_BYTES,
  MAX_CUSTOM_SIDEBAR_ARTWORK_BYTES,
  type ChatWidth,
  type EffortDisplay,
  type EnvironmentIdentificationMode,
  MAX_APPEARANCE_CONTRAST,
  MAX_GLASS_OPACITY,
  MAX_PANEL_ANIMATION_DURATION_MS,
  MIN_APPEARANCE_CONTRAST,
  MIN_GLASS_OPACITY,
  MIN_PANEL_ANIMATION_DURATION_MS,
} from "@t3tools/contracts/settings";
import {
  resolveSidebarStageBackdropVariant,
  type SidebarStageBackdropVariant,
  useEnvironmentStageLabel,
} from "../SidebarStageBackdrop";
import { useCustomThemes } from "../../hooks/useCustomThemes";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { useEnvironmentIdentificationMode } from "../../hooks/useSettings";
import { useTheme } from "../../hooks/useTheme";
import { useUiLocale } from "../../i18n/uiText";
import { usePrimarySettings, useUpdatePrimarySettings } from "../../hooks/useSettings";
import { isLocalSky, SKY_OPTIONS } from "../../artwork/skyArtwork";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";
import { LocalSkySettings } from "./LocalSkySettings";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { ThemeLibrary } from "./ThemeSettings";
import {
  SettingResetButton,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import { searchableSetting } from "./settingsSearch";
import { AdvancedSettings } from "./AdvancedSettings";
import { PanelAnimationsPreview } from "./PanelAnimationsPreview";
import { TypographySection } from "./TypographySettings";
import { ThreadDetailsItemsRow } from "./ThreadDetailsItemsRow";

const SPACE_SKIES = [
  { value: "auto", ru: "По чатам", en: "Per chat" },
  { value: "orbit", ru: "Орбита", en: "Orbit" },
  { value: "tide", ru: "Прилив", en: "Tide" },
  { value: "copper", ru: "Медь", en: "Copper" },
  { value: "veil", ru: "Вуаль", en: "Veil" },
] as const;

const SPACE_SCENES = [
  { value: "cinematic", icon: OrbitIcon, ru: "Живой", en: "Live" },
  { value: "still", icon: ImageIcon, ru: "Статичный", en: "Still" },
  { value: "off", icon: PaletteIcon, ru: "Без фона", en: "Colors only" },
] as const;

const ENVIRONMENT_IDENTIFICATION_LABELS: Record<EnvironmentIdentificationMode, string> = {
  artwork: "Artwork",
  "nightly-artwork": "Nightly artwork",
  "dev-artwork": "Dev artwork",
  pill: "Version pill",
  none: "None",
};

// The default "artwork" follows the running channel, so it is labeled as that channel's art,
// or as "None" on Latest. The other channel's art is offered as a fixed choice.
function environmentIdentificationOptions(
  stageVariant: SidebarStageBackdropVariant | null,
): ReadonlyArray<readonly [EnvironmentIdentificationMode, string]> {
  if (stageVariant?.kind === "dev") {
    return [
      ["artwork", "Dev artwork"],
      ["nightly-artwork", "Nightly artwork"],
      ["pill", "Version pill"],
      ["none", "None"],
    ];
  }
  if (stageVariant?.kind === "nightly") {
    return [
      ["artwork", "Nightly artwork"],
      ["dev-artwork", "Dev artwork"],
      ["pill", "Version pill"],
      ["none", "None"],
    ];
  }
  return [
    ["artwork", "None"],
    ["nightly-artwork", "Nightly artwork"],
    ["dev-artwork", "Dev artwork"],
  ];
}

const CHAT_WIDTH_LABELS: Record<ChatWidth, string> = {
  comfortable: "Comfortable",
  wide: "Wide",
  full: "Full",
};

const EFFORT_DISPLAY_LABELS: Record<EffortDisplay, string> = {
  label: "Word",
  bars: "Bars",
};

export function AppearanceSettingsPanel() {
  const {
    appearanceMode,
    refreshTheme,
    resolvedTheme,
    setAppearanceMode,
    setTheme,
    setThemeHalf,
    theme,
    themeHalves,
  } = useTheme();
  const ru = useUiLocale().startsWith("ru");
  const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  const customThemes = useCustomThemes();
  const [isImportThemeOpen, setIsImportThemeOpen] = useState(false);
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const environmentStageLabel = useEnvironmentStageLabel();
  const environmentStageVariant = resolveSidebarStageBackdropVariant(environmentStageLabel);
  const environmentIdentificationOptionList =
    environmentIdentificationOptions(environmentStageVariant);
  const environmentIdentificationLabel =
    environmentIdentificationOptionList.find(
      ([value]) => value === settings.environmentIdentificationMode,
    )?.[1] ?? ENVIRONMENT_IDENTIFICATION_LABELS[settings.environmentIdentificationMode];
  const effectiveEnvironmentIdentificationMode = useEnvironmentIdentificationMode();
  const themeHidesEnvironmentArtwork =
    effectiveEnvironmentIdentificationMode === "pill" &&
    resolveSidebarStageBackdropVariant(
      environmentStageLabel,
      settings.environmentIdentificationMode,
    ) !== null;
  const environmentIdentificationDescription = themeHidesEnvironmentArtwork
    ? environmentStageVariant
      ? "Only built-in themes show artwork, so this theme shows the version pill."
      : "Only built-in themes show artwork."
    : environmentStageVariant
      ? "Choose how Dev and Nightly environments are identified."
      : "Show Dev or Nightly artwork in the sidebar header.";
  const glassOpacityRatio =
    (settings.glassOpacity - MIN_GLASS_OPACITY) / (MAX_GLASS_OPACITY - MIN_GLASS_OPACITY);
  const glassOpacitySliderStyle = {
    "--settings-slider-progress": `${glassOpacityRatio * 100}%`,
    "--settings-slider-fill-offset": `${0.5 - glassOpacityRatio}rem`,
  } as CSSProperties;
  const appearanceContrastRatio =
    (settings.appearanceContrast - MIN_APPEARANCE_CONTRAST) /
    (MAX_APPEARANCE_CONTRAST - MIN_APPEARANCE_CONTRAST);
  const appearanceContrastSliderStyle = {
    "--settings-slider-progress": `${appearanceContrastRatio * 100}%`,
    "--settings-slider-fill-offset": `${0.5 - appearanceContrastRatio}rem`,
  } as CSSProperties;
  const panelAnimationDurationRatio =
    (settings.panelAnimationDurationMs - MIN_PANEL_ANIMATION_DURATION_MS) /
    (MAX_PANEL_ANIMATION_DURATION_MS - MIN_PANEL_ANIMATION_DURATION_MS);
  const panelAnimationDurationSliderStyle = {
    "--settings-slider-progress": `${panelAnimationDurationRatio * 100}%`,
    "--settings-slider-fill-offset": `${0.5 - panelAnimationDurationRatio}rem`,
  } as CSSProperties;

  return (
    <SettingsPageContainer>
      <SettingsSection id="appearance" title="Colors & themes" variant="plain" hideTitle>
        <div id={searchableSetting("theme").id}>
          <ThemeLibrary
            appearanceMode={appearanceMode}
            customThemes={customThemes}
            initialAppearance={resolvedTheme}
            refreshTheme={refreshTheme}
            isImportOpen={isImportThemeOpen}
            setAppearanceMode={setAppearanceMode}
            setTheme={setTheme}
            setThemeHalf={setThemeHalf}
            theme={theme}
            themeHalves={themeHalves}
            onImportOpenChange={setIsImportThemeOpen}
            spaceControl={
              (appearanceMode === "space" ||
                theme === "qagents-nebula" ||
                themeHalves?.dark === "qagents-nebula") && (
                <>
                  <SettingsRow
                    data-space-scene-settings=""
                    title={ru ? "Фон чата" : "Chat background"}
                    description={
                      reducedMotion && settings.nebulaEffects === "cinematic"
                        ? ru
                          ? "Система ограничивает движение. Небо останется неподвижным."
                          : "Your system limits motion, so the sky stays still."
                        : ru
                          ? "Цвета и оформление сохраняются при любом фоне."
                          : "All three options keep the Space colors and controls."
                    }
                    control={
                      <fieldset
                        aria-label={
                          ru ? "Фон чата в Quazar Nebula" : "Quazar Nebula chat background"
                        }
                        className="flex min-w-0 flex-wrap gap-1 rounded-xl border border-border/70 bg-background/70 p-1"
                      >
                        {SPACE_SCENES.map(({ value, icon: Icon, ...label }) => (
                          <label
                            key={value}
                            className="relative flex min-h-8 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg px-2 text-xs font-medium whitespace-nowrap text-muted-foreground hover:bg-accent/40 has-checked:bg-accent has-checked:text-accent-foreground has-focus-visible:outline-2 has-focus-visible:outline-ring"
                          >
                            <input
                              type="radio"
                              name="nebulaEffects"
                              className="sr-only"
                              value={value}
                              checked={settings.nebulaEffects === value}
                              onChange={() => void updateSettings({ nebulaEffects: value })}
                            />
                            <Icon className="size-3.5" aria-hidden="true" />
                            {ru ? label.ru : label.en}
                          </label>
                        ))}
                      </fieldset>
                    }
                  />
                  {settings.nebulaEffects !== "off" && (
                    <SettingsRow
                      data-space-preset-settings=""
                      title={ru ? "Небо и планеты" : "Sky and planets"}
                      description={
                        ru
                          ? "Выберите палитру или оставьте каждому чату своё небо. В живом режиме при прокрутке появляются новые планеты."
                          : "Choose a palette or give each chat its own sky. In Live mode, scroll to discover new planets."
                      }
                      control={
                        <fieldset
                          aria-label={ru ? "Небо и планеты" : "Sky and planets"}
                          className="flex min-w-0 flex-wrap gap-1.5"
                        >
                          {SPACE_SKIES.map(({ value, ru: russian, en }) => (
                            <label
                              key={value}
                              className="flex min-w-14 flex-1 cursor-pointer flex-col items-center gap-1 rounded-lg border border-border/70 p-1 text-2xs whitespace-nowrap text-muted-foreground hover:bg-accent/40 has-checked:border-ring has-checked:bg-accent/60 has-checked:text-foreground has-focus-visible:outline-2 has-focus-visible:outline-ring"
                            >
                              <input
                                type="radio"
                                name="nebulaScene"
                                className="sr-only"
                                value={value}
                                checked={(settings.nebulaScene ?? "auto") === value}
                                onChange={() => void updateSettings({ nebulaScene: value })}
                              />
                              <span aria-hidden="true" data-sky-swatch={value} />
                              {ru ? russian : en}
                            </label>
                          ))}
                        </fieldset>
                      }
                    />
                  )}
                </>
              )
            }
          />
        </div>
      </SettingsSection>

      <SettingsSection id="appearance-interface" title="Interface">
        <SettingsRow
          {...searchableSetting("setting-appearance-contrast")}
          description="Adjust the contrast of colors and borders across the interface."
          resetAction={
            settings.appearanceContrast !== DEFAULT_UNIFIED_SETTINGS.appearanceContrast ? (
              <SettingResetButton
                label="contrast"
                onClick={() =>
                  updateSettings({
                    appearanceContrast: DEFAULT_UNIFIED_SETTINGS.appearanceContrast,
                  })
                }
              />
            ) : null
          }
          control={
            <div className="flex w-full items-center gap-3 sm:w-52">
              <output
                className="min-w-12 rounded-md bg-muted px-2 py-1 text-center font-mono text-xs font-medium tabular-nums text-foreground"
                htmlFor="appearance-contrast"
              >
                {settings.appearanceContrast}%
              </output>
              <input
                aria-label="Contrast"
                className="settings-slider min-w-0 flex-1"
                id="appearance-contrast"
                max={MAX_APPEARANCE_CONTRAST}
                min={MIN_APPEARANCE_CONTRAST}
                onChange={(event) => {
                  const appearanceContrast = Number(event.currentTarget.value);
                  if (
                    Number.isInteger(appearanceContrast) &&
                    appearanceContrast >= MIN_APPEARANCE_CONTRAST &&
                    appearanceContrast <= MAX_APPEARANCE_CONTRAST
                  ) {
                    updateSettings({ appearanceContrast });
                  }
                }}
                step={5}
                style={appearanceContrastSliderStyle}
                type="range"
                value={settings.appearanceContrast}
              />
            </div>
          }
        />

        <SettingsRow
          {...searchableSetting("setting-glass-opacity")}
          description="Higher values make menus, dialogs, and the composer more solid."
          resetAction={
            settings.glassOpacity !== DEFAULT_UNIFIED_SETTINGS.glassOpacity ? (
              <SettingResetButton
                label="glass opacity"
                onClick={() =>
                  updateSettings({ glassOpacity: DEFAULT_UNIFIED_SETTINGS.glassOpacity })
                }
              />
            ) : null
          }
          control={
            <div className="flex w-full items-center gap-3 sm:w-52">
              <output
                className="min-w-12 rounded-md bg-muted px-2 py-1 text-center font-mono text-xs font-medium tabular-nums text-foreground"
                htmlFor="glass-opacity"
              >
                {settings.glassOpacity}%
              </output>
              <input
                aria-label="Glass opacity"
                className="settings-slider min-w-0 flex-1"
                id="glass-opacity"
                max={MAX_GLASS_OPACITY}
                min={MIN_GLASS_OPACITY}
                onChange={(event) => {
                  const glassOpacity = Number(event.currentTarget.value);
                  if (
                    Number.isInteger(glassOpacity) &&
                    glassOpacity >= MIN_GLASS_OPACITY &&
                    glassOpacity <= MAX_GLASS_OPACITY
                  ) {
                    updateSettings({ glassOpacity });
                  }
                }}
                step={5}
                style={glassOpacitySliderStyle}
                type="range"
                value={settings.glassOpacity}
              />
            </div>
          }
        />

        <SidebarArtworkRow />
        <AppIconRow />
        <SettingsRow
          {...searchableSetting("chat-width")}
          description="Set how wide messages and the composer can grow on large screens."
          resetAction={
            settings.chatWidth !== DEFAULT_UNIFIED_SETTINGS.chatWidth ? (
              <SettingResetButton
                label="chat width"
                onClick={() => updateSettings({ chatWidth: DEFAULT_UNIFIED_SETTINGS.chatWidth })}
              />
            ) : null
          }
          control={
            <div className="w-full sm:w-40">
              <Select
                value={settings.chatWidth}
                onValueChange={(value) => {
                  if (value === "comfortable" || value === "wide" || value === "full")
                    updateSettings({ chatWidth: value });
                }}
              >
                <SelectTrigger size="sm" className="w-full min-w-0" aria-label="Chat width">
                  <SelectValue>{CHAT_WIDTH_LABELS[settings.chatWidth]}</SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  <SelectItem value="comfortable">Comfortable (default)</SelectItem>
                  <SelectItem value="wide">Wide</SelectItem>
                  <SelectItem value="full">Full</SelectItem>
                </SelectPopup>
              </Select>
            </div>
          }
        />
        <ThreadDetailsItemsRow />
        <SettingsRow
          {...searchableSetting("effort-display")}
          description="Show reasoning effort in the composer as its name, such as High, or as bars."
          resetAction={
            settings.effortDisplay !== DEFAULT_UNIFIED_SETTINGS.effortDisplay ? (
              <SettingResetButton
                label="effort display"
                onClick={() =>
                  updateSettings({ effortDisplay: DEFAULT_UNIFIED_SETTINGS.effortDisplay })
                }
              />
            ) : null
          }
          control={
            <div className="w-full sm:w-40">
              <Select
                value={settings.effortDisplay}
                onValueChange={(value) => {
                  if (value === "bars" || value === "label")
                    updateSettings({ effortDisplay: value });
                }}
              >
                <SelectTrigger size="sm" className="w-full min-w-0" aria-label="Effort display">
                  <SelectValue>{EFFORT_DISPLAY_LABELS[settings.effortDisplay]}</SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  <SelectItem value="label">Word (default)</SelectItem>
                  <SelectItem value="bars">Bars</SelectItem>
                </SelectPopup>
              </Select>
            </div>
          }
        />
        <SettingsRow
          {...searchableSetting("math-rendering")}
          description="Typeset LaTeX math, such as $x^2$ or \[x^2\], in messages and Markdown previews. The composer keeps TeX source editable."
          resetAction={
            settings.mathRenderingEnabled !== DEFAULT_UNIFIED_SETTINGS.mathRenderingEnabled ? (
              <SettingResetButton
                label="math rendering"
                onClick={() =>
                  updateSettings({
                    mathRenderingEnabled: DEFAULT_UNIFIED_SETTINGS.mathRenderingEnabled,
                  })
                }
              />
            ) : null
          }
          control={
            <Switch
              checked={settings.mathRenderingEnabled}
              onCheckedChange={(checked) =>
                updateSettings({ mathRenderingEnabled: Boolean(checked) })
              }
              aria-label="Render math"
            />
          }
        />
        <AdvancedSettings
          targetIds={[
            searchableSetting("panel-animations").id,
            searchableSetting("environment-identification").id,
            // Environment identification's search result lands on this section.
            "appearance-interface",
            searchableSetting("composer-context").id,
          ]}
        >
          <SettingsRow
            {...searchableSetting("panel-animations")}
            description="Set how fast panels open and close."
            control={
              <div className="grid w-full grid-cols-[5rem_minmax(0,1fr)] items-center gap-3 sm:w-auto sm:grid-cols-[7rem_13rem] sm:gap-4">
                <PanelAnimationsPreview durationMs={settings.panelAnimationDurationMs} />
                <div className="flex w-full items-center gap-3">
                  <output
                    className="min-w-16 rounded-md bg-muted px-2 py-1 text-center font-mono text-xs font-medium tabular-nums text-foreground"
                    htmlFor="panel-animation-duration"
                  >
                    {settings.panelAnimationDurationMs} ms
                  </output>
                  <input
                    aria-label="Panel animation duration"
                    className="settings-slider min-w-0 flex-1"
                    id="panel-animation-duration"
                    max={MAX_PANEL_ANIMATION_DURATION_MS}
                    min={MIN_PANEL_ANIMATION_DURATION_MS}
                    onChange={(event) => {
                      const panelAnimationDurationMs = Number(event.currentTarget.value);
                      if (
                        Number.isInteger(panelAnimationDurationMs) &&
                        panelAnimationDurationMs >= MIN_PANEL_ANIMATION_DURATION_MS &&
                        panelAnimationDurationMs <= MAX_PANEL_ANIMATION_DURATION_MS
                      ) {
                        updateSettings({ panelAnimationDurationMs });
                      }
                    }}
                    step={25}
                    style={panelAnimationDurationSliderStyle}
                    type="range"
                    value={settings.panelAnimationDurationMs}
                  />
                </div>
              </div>
            }
            resetAction={
              settings.panelAnimationDurationMs !==
              DEFAULT_UNIFIED_SETTINGS.panelAnimationDurationMs ? (
                <SettingResetButton
                  label="panel animations"
                  onClick={() =>
                    updateSettings({
                      panelAnimationDurationMs: DEFAULT_UNIFIED_SETTINGS.panelAnimationDurationMs,
                    })
                  }
                />
              ) : null
            }
          />
          <SettingsRow
            {...searchableSetting("environment-identification")}
            description={environmentIdentificationDescription}
            resetAction={
              settings.environmentIdentificationMode !== DEFAULT_ENVIRONMENT_IDENTIFICATION_MODE ? (
                <SettingResetButton
                  label="environment identification"
                  onClick={() =>
                    updateSettings({
                      environmentIdentificationMode: DEFAULT_ENVIRONMENT_IDENTIFICATION_MODE,
                    })
                  }
                />
              ) : null
            }
            control={
              <Select
                value={settings.environmentIdentificationMode}
                onValueChange={(value) => {
                  const option = environmentIdentificationOptionList.find(
                    ([optionValue]) => optionValue === value,
                  );
                  if (option) updateSettings({ environmentIdentificationMode: option[0] });
                }}
              >
                <SelectTrigger
                  size="sm"
                  className="w-full sm:w-40"
                  aria-label="Environment identification"
                >
                  <SelectValue>{environmentIdentificationLabel}</SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  {environmentIdentificationOptionList.map(([value, label]) => (
                    <SelectItem hideIndicator key={value} value={value}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            }
          />
          <SettingsRow
            {...searchableSetting("composer-context")}
            description="Keep branch and worktree controls below the composer after a thread starts."
            resetAction={
              settings.persistComposerContextStrip !==
              DEFAULT_UNIFIED_SETTINGS.persistComposerContextStrip ? (
                <SettingResetButton
                  label="composer context"
                  onClick={() =>
                    updateSettings({
                      persistComposerContextStrip:
                        DEFAULT_UNIFIED_SETTINGS.persistComposerContextStrip,
                    })
                  }
                />
              ) : null
            }
            control={
              <Switch
                checked={settings.persistComposerContextStrip}
                onCheckedChange={(checked) =>
                  updateSettings({ persistComposerContextStrip: Boolean(checked) })
                }
                aria-label="Keep composer context visible in active threads"
              />
            }
          />
        </AdvancedSettings>
      </SettingsSection>

      <TypographySection />
    </SettingsPageContainer>
  );
}

/**
 * Sidebar artwork: a built-in scene, one of your own, or nothing. Quazar Agents ships one release, so
 * artwork is a preference; custom pieces live in server settings to follow the account.
 */
function SidebarArtworkRow() {
  const settings = usePrimarySettings();
  const updateSettings = useUpdatePrimarySettings();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [addError, setAddError] = useState<string | null>(null);
  const custom = settings.customSidebarArtworks;
  const selection = settings.sidebarArtwork;

  const options = [
    { value: "night", label: "Night sky" },
    { value: "day", label: "Blueprint" },
    { value: "local-day-night", label: "Local day & night" },
    { value: "local-weather", label: "Local day, night & weather" },
    ...SKY_OPTIONS,
    { value: "none", label: "None" },
    ...custom.map((artwork) => ({ value: artwork.id, label: artwork.name })),
  ];

  const onPickFile = async (file: File) => {
    setAddError(null);
    if (file.size > MAX_CUSTOM_SIDEBAR_ARTWORK_BYTES * 0.7) {
      // base64 inflates by ~4/3, so the on-disk limit is hit before the file one.
      setAddError("That image is too large. Pick one under about 350 KB.");
      return;
    }
    const image = await new Promise<string | null>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : null);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(file);
    });
    if (image === null || !image.startsWith("data:image/")) {
      setAddError("That file could not be read as an image.");
      return;
    }
    const id = `art_${Math.random().toString(36).slice(2, 10)}`;
    const name = file.name.replace(/\.[^.]+$/, "").slice(0, 60) || "Artwork";
    updateSettings({
      customSidebarArtworks: [...custom, { id, name, image, createdAt: new Date().toISOString() }],
      sidebarArtwork: id,
    });
  };

  const removeArtwork = (id: string) => {
    updateSettings({
      customSidebarArtworks: custom.filter((artwork) => artwork.id !== id),
      ...(selection === id ? { sidebarArtwork: DEFAULT_SIDEBAR_ARTWORK_SELECTION } : {}),
    });
  };

  return (
    <SettingsRow
      {...searchableSetting("sidebar-artwork")}
      description="Artwork behind the sidebar header. Your own artwork syncs to every client signed in here."
      resetAction={
        selection !== DEFAULT_SIDEBAR_ARTWORK_SELECTION ? (
          <SettingResetButton
            label="sidebar artwork"
            onClick={() => updateSettings({ sidebarArtwork: DEFAULT_SIDEBAR_ARTWORK_SELECTION })}
          />
        ) : null
      }
      control={
        <div className="flex w-full flex-col items-end gap-2">
          <Select
            value={selection}
            onValueChange={(value) => {
              if (typeof value === "string") updateSettings({ sidebarArtwork: value });
            }}
          >
            <SelectTrigger className="w-full sm:w-60" aria-label="Sidebar artwork">
              <SelectValue>
                {options.find((option) => option.value === selection)?.label ?? "None"}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {options.map((option) => (
                <SelectItem hideIndicator key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
          {isLocalSky(selection) ? <LocalSkySettings /> : null}
          <div className="flex items-center gap-2">
            {custom.some((artwork) => artwork.id === selection) ? (
              <Button size="xs" variant="ghost" onClick={() => removeArtwork(selection ?? "")}>
                Remove
              </Button>
            ) : null}
            <Button size="xs" variant="outline" onClick={() => fileInputRef.current?.click()}>
              Add artwork
            </Button>
          </div>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/svg+xml"
            className="hidden"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) void onPickFile(file);
            }}
          />
          {addError !== null ? <span className="text-2xs text-destructive">{addError}</span> : null}
        </div>
      }
    />
  );
}

/**
 * App icon: the built-in mark, a light or dark variant, or your own image.
 *
 * The installed bundle keeps its own icon — rewriting that would break the
 * code signature and take every macOS permission grant with it — so the pick
 * is applied to the running app's Dock tile (or window icon off macOS).
 */
function AppIconRow() {
  const settings = usePrimarySettings();
  const updateSettings = useUpdatePrimarySettings();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [addError, setAddError] = useState<string | null>(null);
  const custom = settings.customAppIcons;
  const selection = settings.appIcon;

  const options = [
    { value: "default", label: "Quazar Agents" },
    { value: "light", label: "Light (black mark)" },
    { value: "dark", label: "Dark (white mark)" },
    { value: "match-artwork", label: "Match sidebar artwork" },
    { value: "local-day-night", label: "Local day & night" },
    { value: "local-weather", label: "Local day, night & weather" },
    ...SKY_OPTIONS,
    ...custom.map((icon) => ({ value: icon.id, label: icon.name })),
  ];

  const onPickFile = async (file: File) => {
    setAddError(null);
    if (file.size > MAX_CUSTOM_APP_ICON_BYTES * 0.7) {
      setAddError("That image is too large. Pick one under about 350 KB.");
      return;
    }
    const image = await new Promise<string | null>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : null);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(file);
    });
    // Electron's nativeImage reads PNG and JPEG only, so an SVG would save
    // fine here and then silently fail to draw.
    if (image === null || !/^data:image\/(png|jpeg|jpg)/.test(image)) {
      setAddError("Use a square PNG or JPEG.");
      return;
    }
    const id = `icon_${Math.random().toString(36).slice(2, 10)}`;
    const name = file.name.replace(/\.[^.]+$/, "").slice(0, 60) || "Icon";
    updateSettings({
      customAppIcons: [...custom, { id, name, image, createdAt: new Date().toISOString() }],
      appIcon: id,
    });
  };

  const removeIcon = (id: string) => {
    updateSettings({
      customAppIcons: custom.filter((icon) => icon.id !== id),
      ...(selection === id ? { appIcon: DEFAULT_APP_ICON_SELECTION } : {}),
    });
  };

  return (
    <SettingsRow
      {...searchableSetting("app-icon")}
      description="Icon this app wears in the Dock and window. Your own icons sync to every client signed in here."
      resetAction={
        selection !== DEFAULT_APP_ICON_SELECTION ? (
          <SettingResetButton
            label="app icon"
            onClick={() => updateSettings({ appIcon: DEFAULT_APP_ICON_SELECTION })}
          />
        ) : null
      }
      control={
        <div className="flex w-full flex-col items-end gap-2">
          <Select
            value={selection}
            onValueChange={(value) => {
              if (typeof value === "string") updateSettings({ appIcon: value });
            }}
          >
            <SelectTrigger className="w-full sm:w-60" aria-label="App icon">
              <SelectValue>
                {options.find((option) => option.value === selection)?.label ?? "Quazar Agents"}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {options.map((option) => (
                <SelectItem hideIndicator key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
          {isLocalSky(selection) ? <LocalSkySettings /> : null}
          {selection === "match-artwork" ? (
            <p className="max-w-sm text-xs text-muted-foreground">
              Keeps the Quazar Agents mark and follows your sidebar artwork, including local
              daylight and weather. Applies to the running desktop app.
            </p>
          ) : null}
          <div className="flex items-center gap-2">
            {custom.some((icon) => icon.id === selection) ? (
              <Button size="xs" variant="ghost" onClick={() => removeIcon(selection ?? "")}>
                Remove
              </Button>
            ) : null}
            <Button size="xs" variant="outline" onClick={() => fileInputRef.current?.click()}>
              Upload icon
            </Button>
          </div>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg"
            className="hidden"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) void onPickFile(file);
            }}
          />
          {addError !== null ? <span className="text-2xs text-destructive">{addError}</span> : null}
        </div>
      }
    />
  );
}
