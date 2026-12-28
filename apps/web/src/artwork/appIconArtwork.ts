import mark from "../../../../assets/munim/app-icon.icon/Assets/text.svg?raw";
import { skyIconConditions, type SkyConditions } from "./skyArtwork";
import { skySceneMarkup } from "./skyScene";
import blueprint from "../../../../assets/dev/app-icon.icon/Assets/background.svg?raw";

const svgUrl = (svg: string) => `data:image/svg+xml,${encodeURIComponent(svg)}`;
export const BLUEPRINT_ICON_BACKGROUND = svgUrl(blueprint);

function loadImage(source: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.addEventListener("load", () => resolve(image), { once: true });
    image.addEventListener("error", () => reject(new Error("Could not render app icon artwork")), {
      once: true,
    });
    image.src = source;
  });
}

/** NativeImage requires a raster image. Paint the mark last so it stays legible on every sky. */
export async function renderArtworkAppIcon(background: string): Promise<string> {
  const images = await Promise.all([background, svgUrl(mark)].map(loadImage));
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 512;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Canvas unavailable");
  context.beginPath();
  context.roundRect(32, 32, 448, 448, 100);
  context.clip();
  context.fillStyle = "#17152e";
  context.fillRect(32, 32, 448, 448);
  const art = images[0]!;
  const scale = Math.max(448 / art.naturalWidth, 448 / art.naturalHeight);
  context.drawImage(
    art,
    256 - (art.naturalWidth * scale) / 2,
    256 - (art.naturalHeight * scale) / 2,
    art.naturalWidth * scale,
    art.naturalHeight * scale,
  );
  context.fillStyle = "rgba(10,12,39,.32)";
  context.fillRect(32, 32, 448, 448);
  context.save();
  context.shadowColor = "rgba(5,9,38,.44)";
  context.shadowOffsetY = 4;
  context.shadowBlur = 14;
  context.drawImage(images[1]!, 32, 32, 448, 448);
  context.restore();
  context.strokeStyle = "rgba(255,255,255,.2)";
  context.lineWidth = 2;
  context.beginPath();
  context.roundRect(33, 33, 446, 446, 99);
  context.stroke();
  return canvas.toDataURL("image/png");
}

export function renderSkyAppIcon(sky: SkyConditions): Promise<string> {
  const conditions = skyIconConditions(sky);
  const scene = skySceneMarkup(conditions, 1).replaceAll("__ID__", "icon-");
  // Crop the sidebar sky around its light source. The nested viewport keeps percentage fills intact.
  const left = conditions.sunAzimuth < 180 ? 188 : 140;
  const background = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 96 96">
    <svg x="-${left}" width="320" height="96">${scene}</svg>
  </svg>`;
  return renderArtworkAppIcon(svgUrl(background));
}
