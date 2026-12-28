import { QUAZAR_AGENTS_NAME, QUAZAR_MARK_PATH } from "@t3tools/shared/quazarAgents";
import type { ColorValue } from "react-native";
import Svg, { Path } from "react-native-svg";
import { withUniwind } from "uniwind";
import { getProductName } from "../lib/branding";
import { T3Wordmark } from "./T3Wordmark";

const ThemedPath = withUniwind(Path);

export function AppMark(props: {
  readonly height: number;
  readonly color?: ColorValue;
  readonly colorClassName?: string;
}) {
  if (getProductName() !== QUAZAR_AGENTS_NAME) return <T3Wordmark {...props} />;
  const size = Math.round(props.height * 1.36);
  return (
    <Svg height={size} width={size} viewBox="14 14 100 100">
      <ThemedPath
        d={QUAZAR_MARK_PATH}
        color={props.color}
        colorClassName={props.colorClassName}
        fill="currentColor"
      />
    </Svg>
  );
}
