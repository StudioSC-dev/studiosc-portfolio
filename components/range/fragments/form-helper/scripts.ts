/** The customer's message, as the boards draw it. */
export const MESSAGE =
  "Our invoices keep going out late, and two clients have asked why.";

/** Script A: the reply the Range boards draw (`ai.a`). */
export const SCRIPT_A =
  "Thanks for raising this, and sorry for the wait. Invoices now go out the same day they are approved, because approval has moved out of email and into the billing screen. If either client wants a copy resent, reply here and I will send it today.";

/** Script B: the second reply; the draft button alternates A, B, A. */
export const SCRIPT_B =
  "Thanks for flagging the late invoices. I'll check what held them up and follow up with an update today.";

/** The demo's fixed labels, as the boards draw them. */
export const LABELS = [
  "Customer message",
  "Reply draft",
  "The draft appears here as it is written.",
  "Nothing is sent until you say so.",
] as const;
