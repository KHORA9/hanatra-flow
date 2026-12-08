import { createContext } from "react";

/**
 * Whether the floating panel that owns this content is focused and visible.
 * Embedded terminals use it to decide autofocus/input, so a split task space
 * never lets every area steal the keyboard.
 */
export const PanelActiveContext = createContext(true);
