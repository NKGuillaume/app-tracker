/* authuser opens the inbox that was actually synced. A fixed /u/0/ is whichever
   Google account happens to be signed in first in this browser. */
export function gmailThreadUrl(email: string, threadId: string): string {
  return `https://mail.google.com/mail/?authuser=${encodeURIComponent(email)}#all/${threadId}`;
}
