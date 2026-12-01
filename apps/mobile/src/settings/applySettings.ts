import { setHapticsEnabled } from "../services/haptics";
import { setSpeechRateProvider } from "../services/speech";
import { getSettings, subscribeSettings } from "./settingsStore";

/** Hands saved settings to the speech and haptic services, now and on change. */
export function applySettings(): () => void {
  setSpeechRateProvider(() => getSettings().speechRate);
  const apply = () => setHapticsEnabled(getSettings().hapticsEnabled);
  apply();
  return subscribeSettings(apply);
}
