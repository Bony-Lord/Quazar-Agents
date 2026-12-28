import { QUAZAR_AGENTS_NAME, QUAZAR_MARK_PATH } from "@t3tools/shared/quazarAgents";
import type { SVGProps } from "react";
import { APP_BASE_NAME } from "../branding";
import { T3Wordmark } from "./T3Wordmark";

export function AppMark(props: SVGProps<SVGSVGElement>) {
  if (APP_BASE_NAME !== QUAZAR_AGENTS_NAME) return <T3Wordmark {...props} />;
  return (
    <svg {...props} viewBox="14 14 100 100" xmlns="http://www.w3.org/2000/svg">
      <path d={QUAZAR_MARK_PATH} fill="currentColor" />
    </svg>
  );
}
