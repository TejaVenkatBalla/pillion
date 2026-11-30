// One-time-password providers for phone login.
// - OTP_PROVIDER=console (default): the server makes the code, logs it, and the API returns it so the
//   app can show it on screen. Fine for a prototype; NOT real security (anyone can log in as anyone).
// - OTP_PROVIDER=twilio: Twilio Verify sends a real SMS and checks the code. Twilio handles India's
//   DLT/template rules, so no sender registration is needed on our side.
import { randomInt, createHash } from 'node:crypto';

const CODE_TTL_MS = 5 * 60_000;
const MAX_ATTEMPTS = 5;
const sha256 = (s) => createHash('sha256').update(String(s)).digest('hex');

export function createOtp(env) {
  const provider = (env.OTP_PROVIDER || 'console').toLowerCase();
  if (provider === 'twilio') return twilioVerify(env);
  if (provider !== 'console') throw new Error(`Unknown OTP_PROVIDER "${provider}" (use console or twilio)`);
  return consoleOtp();
}

function consoleOtp() {
  const pending = new Map(); // phone -> { hash, expiresAt, attempts }
  return {
    name: 'console',
    demo: true,
    async send(phone) {
      const code = String(randomInt(100000, 1000000));
      pending.set(phone, { hash: sha256(code), expiresAt: Date.now() + CODE_TTL_MS, attempts: 0 });
      console.log(`[otp] +91 ${phone} → ${code}`);
      return { demoCode: code };
    },
    async check(phone, code) {
      const p = pending.get(phone);
      if (!p || p.expiresAt < Date.now()) return false;
      if (++p.attempts > MAX_ATTEMPTS) { pending.delete(phone); return false; }
      const ok = sha256(code) === p.hash;
      if (ok) pending.delete(phone);
      return ok;
    },
  };
}

function twilioVerify(env) {
  const { TWILIO_ACCOUNT_SID: sid, TWILIO_AUTH_TOKEN: token, TWILIO_VERIFY_SID: service } = env;
  if (!sid || !token || !service) {
    throw new Error('OTP_PROVIDER=twilio needs TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and TWILIO_VERIFY_SID');
  }
  const auth = `Basic ${Buffer.from(`${sid}:${token}`).toString('base64')}`;
  const call = async (path, params) => {
    const res = await fetch(`https://verify.twilio.com/v2/Services/${service}/${path}`, {
      method: 'POST',
      headers: { authorization: auth, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params),
    });
    return { ok: res.ok, status: res.status, body: await res.json().catch(() => ({})) };
  };
  return {
    name: 'twilio',
    demo: false,
    async send(phone) {
      const r = await call('Verifications', { To: `+91${phone}`, Channel: 'sms' });
      if (!r.ok) {
        console.error('[otp] twilio send failed:', r.status, r.body?.message);
        return { error: 'Could not send the code right now. Please try again in a minute.' };
      }
      return {};
    },
    async check(phone, code) {
      // Twilio answers 404 once a verification has expired or was already used.
      const r = await call('VerificationCheck', { To: `+91${phone}`, Code: String(code) });
      return r.ok && r.body?.status === 'approved';
    },
  };
}
