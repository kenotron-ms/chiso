import type { SDKHarnessName } from './sdk-chats.js';
import { providerOnlyUI } from './native-phone.js';
import { apiPath } from './base-path.js';
import crushMark from '../assets/agent-library/icons/crush.png?url';
import codexMark from '../assets/harness/codex.svg?url';
import claudeMark from '../assets/harness/claude.svg?url';
import copilotMark from '../assets/harness/copilot.svg?url';
import amplifierMark from '../assets/harness/amplifier.png?url';
import piMark from '../assets/harness/pi.svg?url';
import opencodeMark from '../assets/harness/opencode.svg?url';
import deepseekMark from '../assets/harness/deepseek.svg?url';
import geminiMark from '../assets/harness/gemini.svg?url';

export const harnessMarks: Record<SDKHarnessName, string> = {
  get crush() { return providerOnlyUI() ? apiPath('/pwa/icon-192.png') : crushMark; }, codex: codexMark, claude: claudeMark, copilot: copilotMark, amplifier: amplifierMark,
  'amplifier-unified': amplifierMark,
  pi: piMark, opencode: opencodeMark, deepseek: deepseekMark, gemini: geminiMark,
  antigravity: geminiMark, 'antigravity-sdk': geminiMark,
};
