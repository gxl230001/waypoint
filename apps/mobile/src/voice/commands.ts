/**
 * Turns what the user said into one app command. Pure logic with no Expo
 * imports so it can be unit tested in Node.
 *
 * The match is keyword based on purpose: it is predictable, works offline and
 * is easy to extend. Order matters, and safety wins: anything that sounds like
 * a request for emergency help is checked first.
 */
export type VoiceCommand =
  | "cancelSos"
  | "sos"
  | "repeat"
  | "settings"
  | "status"
  | "stopNavigation"
  | "startNavigation"
  | "help"
  | "unknown";

const RULES: ReadonlyArray<{ command: VoiceCommand; pattern: RegExp }> = [
  {
    command: "cancelSos",
    pattern:
      /\b(cancel sos|false alarm|i am okay|im okay|i am ok|im ok|i am fine|im fine)\b/,
  },
  {
    command: "sos",
    pattern:
      /\b(sos|emergency|help me|need help|call 911|call for help|i fell|i have fallen|i fell down)\b/,
  },
  { command: "repeat", pattern: /\b(repeat|say that again|again|what did you say)\b/ },
  { command: "settings", pattern: /\b(settings?|options|preferences)\b/ },
  { command: "status", pattern: /\b(status|where am i|what is happening)\b/ },
  { command: "stopNavigation", pattern: /\b(stop|end|pause|quit)\b/ },
  // "begin navigation" is the demo's start phrase; the rest are synonyms.
  { command: "startNavigation", pattern: /\b(begin navigation|start|begin|go|navigate|navigation)\b/ },
  { command: "help", pattern: /\b(help|commands|what can i say)\b/ },
];

export function normalizeSpeech(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s']/g, " ")
    .replace(/'/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function parseCommand(text: string): VoiceCommand {
  const normalized = normalizeSpeech(text);
  if (normalized === "") return "unknown";
  for (const rule of RULES) {
    if (rule.pattern.test(normalized)) return rule.command;
  }
  return "unknown";
}

export const HELP_TEXT =
  "You can say: begin navigation, stop, repeat, status, settings, I am okay, or help me for emergencies.";

/**
 * What the user said while SOS is asking "Please respond".
 * - "fine": they are okay, cancel SOS.
 * - "no": they need help, contact the emergency contact.
 * A negated "fine" ("not fine", "I'm not fine") counts as "no", and so does
 * "no" without "fine". "No, I'm fine" means fine.
 */
export type SosReply = "fine" | "no" | "unknown";

export function parseSosReply(text: string): SosReply {
  const normalized = normalizeSpeech(text);
  if (/\b(not|isnt|arent|im not|am not) (feeling )?fine\b/.test(normalized)) {
    return "no";
  }
  if (/\bfine\b/.test(normalized)) return "fine";
  if (/\bno\b/.test(normalized)) return "no";
  return "unknown";
}

/** Short emergency-service numbers we must never dial from the app. */
const EMERGENCY_SERVICE_NUMBERS = new Set(["911", "112", "999", "000", "110", "119", "100", "101", "102", "108", "933"]);

/**
 * Turns a saved contact number into a tel: URL, or null when it must not be
 * dialed: empty, or an emergency-service number such as 911.
 */
export function contactTelUrl(phone: string): string | null {
  const dialable = phone.replace(/[^0-9+]/g, "");
  const digits = dialable.replace(/\D/g, "");
  if (digits.length < 4) return null;
  if (EMERGENCY_SERVICE_NUMBERS.has(digits.replace(/^1(?=911$)/, ""))) return null;
  return `tel:${dialable}`;
}
