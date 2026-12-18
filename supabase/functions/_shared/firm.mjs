/**
 * 211 (Firm Workspace): is this the token of an outside firm's login? Payroll, online payment, the AI assistant and the
 * member-portal admin are closed to firms in this version. Pure — also run by scripts/test-firm-workspace.mjs (Node).
 *
 * The payload is read without checking the signature, and only to refuse MORE. Every one of these functions still looks the
 * caller up in society_users (by the verified email), where a firm user has no row — so a forged or missing claim gains nothing.
 */
export const isFirmToken = (token) => {
  try {
    return JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).firm_user === true;
  } catch { return false; }
};
export const FIRM_CLOSED = 'यह सुविधा firm के login के लिए अभी बंद है। समिति का Admin इसे चला सकता है। / Not open to firm logins yet — the society Admin can use it.';
