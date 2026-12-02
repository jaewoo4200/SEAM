/**
 * Static render of one component for the node:test suite (no DOM). Uses the
 * browser build of react-dom/server: the node build requires node built-ins
 * that the ESM test bundle cannot `require`.
 */

import { createElement } from "react";
import type { ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server.browser";

export function markup<P extends object>(component: ComponentType<P>, props: P): string {
  return renderToStaticMarkup(createElement(component, props));
}
