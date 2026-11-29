/** Expected configuration/precondition failures are client errors, not server crashes. */
export const isPreconditionError = (message: string): boolean =>
  /not connected|not set|connect-compose|is off|disabled|approve this email|daily cap|search daily cap|Gmail compose/i.test(message);
