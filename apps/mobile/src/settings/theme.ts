/** Display colors and text sizes that follow the settings. No Expo imports. */
export type UserTheme = {
  idle: string;
  sos: string;
  sosBadge: string;
  panel: string;
  panelBorder: string;
};

const STANDARD: UserTheme = {
  idle: "#1B4FE0",
  sos: "#C4161C",
  sosBadge: "#E31B23",
  panel: "rgba(255, 255, 255, 0.28)",
  panelBorder: "transparent",
};

const HIGH_CONTRAST: UserTheme = {
  idle: "#000000",
  sos: "#5C0000",
  sosBadge: "#B00000",
  panel: "#000000",
  panelBorder: "#FFFFFF",
};

export function userTheme(highContrast: boolean): UserTheme {
  return highContrast ? HIGH_CONTRAST : STANDARD;
}

/** A font size (and matching line height) multiplied by the text size setting. */
export function scaled(fontSize: number, scale: number) {
  return { fontSize: fontSize * scale, lineHeight: Math.round(fontSize * scale * 1.35) };
}
