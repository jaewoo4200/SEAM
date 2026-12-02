/** Whether the dock card around a panel shows its body.
 *
 * A collapsed dock card keeps its content mounted under display:none (audit
 * B3: playback timers and form state must survive), so content that draws
 * outside the card, such as the trajectory preview in the viewport, asks
 * this context instead of assuming it is seen. Default true: a floating
 * window, or anything outside a dock card, is visible.
 * Own module so ResultExplorer can read it without importing PanelHost
 * (which imports ResultExplorer).
 */

import { createContext, useContext } from "react";

export const PanelVisibleContext = createContext(true);

export function usePanelVisible(): boolean {
  return useContext(PanelVisibleContext);
}
