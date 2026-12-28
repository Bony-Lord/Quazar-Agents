import type { ColorValue } from "react-native";

import { QUAZAR_AGENTS_NAME } from "@t3tools/shared/quazarAgents";
import { getBrandMark, getProductName } from "../lib/branding";
import { AppMark } from "./AppMark";
import { AppText as Text } from "./ui/AppText";

export function BrandWordmark(props: { readonly height: number; readonly color: ColorValue }) {
  const mark = getBrandMark();
  if (mark !== "T3" && getProductName() !== QUAZAR_AGENTS_NAME) {
    return (
      <Text
        accessibilityLabel={mark}
        style={{
          color: props.color,
          fontFamily: "DMSans-Bold",
          fontSize: props.height,
          letterSpacing: -0.4,
          lineHeight: props.height + 2,
        }}
      >
        {mark}
      </Text>
    );
  }
  return <AppMark color={props.color} height={props.height} />;
}
