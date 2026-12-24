// Delivery channel for one-time codes. Swap ConsoleOtpSender for an SMS provider later.
export interface OtpSender { send(phone: string, code: string): Promise<void> }

export const consoleOtpSender: OtpSender = {
  async send(phone, code) { console.log(`[OTP stub] ${phone} -> ${code}`); },
};
