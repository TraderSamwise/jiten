/** Imported by a test whose user has allowed AI features. */
import { setAiConsent } from "@/lib/ai-consent";

export const allowAi = () => setAiConsent({ isAllowed: () => true, ask: async () => true });
allowAi();
