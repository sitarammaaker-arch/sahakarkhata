/**
 * Firm Workspace (migration 211): what the server's refusals mean, in the reader's language. PURE.
 * The codes are the exact exception messages raised in migrations 211 and 212 (test:firm-workspace compares them).
 * Texts must stay free of " and \ : they are placed inside a JSON error body (see session.ts).
 */
import { tr } from '../uiLang.ts';

/** This tab can no longer work: the whole screen is covered. */
export const FIRM_BLOCK_CODES = ['firm_other_society_open', 'firm_token_stale', 'firm_access_ended'] as const;
/** One action was refused; the tab keeps working. */
export const FIRM_REFUSAL_CODES = ['firm_delete_refused', 'firm_opening_refused', 'firm_view_only'] as const;
export type FirmBlockCode = (typeof FIRM_BLOCK_CODES)[number];
export type FirmCode = FirmBlockCode | (typeof FIRM_REFUSAL_CODES)[number];

/** The firm code inside a server error body, or null. */
export function firmCodeIn(body: string): FirmCode | null {
  return [...FIRM_BLOCK_CODES, ...FIRM_REFUSAL_CODES].find((c) => body.includes(c)) ?? null;
}
export const isFirmBlock = (c: FirmCode): c is FirmBlockCode => (FIRM_BLOCK_CODES as readonly string[]).includes(c);

export function firmMessage(code: FirmCode): { title: string; description: string } {
  switch (code) {
    case 'firm_other_society_open':
      return {
        title: tr('दूसरे tab में दूसरी समिति खुली है', 'Another society is open in another tab'),
        description: tr('अब इस tab से कुछ सेव नहीं होगा। एक बार में एक ही समिति खुलती है। पहले सेव किया काम सुरक्षित है।', 'This tab can no longer save. Only one society can be open at a time. Work saved earlier is safe.'),
      };
    case 'firm_token_stale':
      return {
        title: tr('समिति दोबारा खोलनी होगी', 'Please open the society again'),
        description: tr('इस समिति में आपके काम का प्रकार बदला है, या login पूरा नहीं हुआ। अब इस tab से कुछ सेव नहीं होगा।', 'Your type of work in this society changed, or the sign-in did not finish. This tab can no longer save.'),
      };
    case 'firm_access_ended':
      return {
        title: tr('इस समिति में आपकी पहुँच बंद है', 'Your access to this society has ended'),
        description: tr('समिति ने firm को हटाया है, या firm की पहुँच अभी रोकी गई है। अब कुछ सेव नहीं होगा। पहले सेव किया काम समिति के पास सुरक्षित है।', 'The society removed the firm, or firm access is paused. Nothing more can be saved. Work saved earlier is safe with the society.'),
      };
    case 'firm_delete_refused':
      return {
        title: tr('मिटाया नहीं गया', 'Not deleted'),
        description: tr('Firm का user किसी register की पंक्ति नहीं मिटा सकता। समिति के Admin से कहें।', 'A firm user cannot delete any record. Please ask the society Admin.'),
      };
    case 'firm_view_only':
      return {
        title: tr('अभी सिर्फ़ देख सकते हैं', 'View only for now'),
        description: tr('30 दिन पूरे हो गए हैं। समिति के पदाधिकारी के जुड़ने तक आप सिर्फ़ देख सकते हैं।', 'The 30 days are over. You can only view until the office-bearer of the society joins.'),
      };
    case 'firm_opening_refused':
      return {
        title: tr('Opening balance नहीं बदला', 'Opening balance not changed'),
        description: tr('Firm का user opening balance नहीं बदल सकता। समिति के Admin से कहें।', 'A firm user cannot change an opening balance. Please ask the society Admin.'),
      };
  }
}

/** Closed to firms in this version (phase 1). */
export const firmClosedText = (): string =>
  tr('यह सुविधा firm के login के लिए अभी बंद है। समिति का Admin इसे चला सकता है।', 'This feature is not open to firm logins yet. The society Admin can use it.');
