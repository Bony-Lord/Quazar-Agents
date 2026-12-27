import { describe, expect, it } from "vite-plus/test";
import { transformUi } from "../../../scripts/lib/ui-i18n-transform";

describe("UI localization", () => {
  it("only translates authored text in labels, menu items, and conditional fallbacks", () => {
    const { code, strings } = transformUi(
      `function Row({ title, name, model, hidden }) {
        return <Button title={title} aria-label={name ?? "Open"}>
          {model}{hidden ? "Show" : "Hide"}<code>Open</code>
        </Button>;
      }`,
      "Row.tsx",
    );
    expect(code).toContain("title={title}");
    expect(code).toContain("{model}");
    expect(code).toContain('name ?? _uiText("Open", _uiLang)');
    expect(code).toContain("<code>Open</code>");
    expect(strings).toEqual(["Open", "Show", "Hide"]);
  });

  it("keeps dynamic arguments out of translation keys and translates notices at delivery", () => {
    const { code, strings } = transformUi(
      'function Notice({ file }) { toastManager.add({ title: "Saved", description: `Saved ${file}` }); return <div>{`File: ${file}`}</div>; }',
      "Notice.tsx",
    );
    expect(code).toContain('_uiFormat("Saved {0}", [file], _uiLang)');
    expect(code).toContain('_uiFormat("File: {0}", [file], _uiLang)');
    expect(strings).toEqual(["Saved", "Saved {0}", "File: {0}"]);
  });

  it("translates visible section names without changing conditional component props", () => {
    const { code, strings } = transformUi(
      `function SidebarSection({ dragging }) {
        return <Header tone={dragging ? "accent" : "muted"} hidden={false}>
          {dragging ? "Dragging" : "Working"}
        </Header>;
      }`,
      "SidebarSection.tsx",
    );
    expect(code).toContain('tone={dragging ? "accent" : "muted"}');
    expect(code).toContain('_uiText("Working", _uiLang)');
    expect(strings).toEqual(["Dragging", "Working"]);
  });
});
