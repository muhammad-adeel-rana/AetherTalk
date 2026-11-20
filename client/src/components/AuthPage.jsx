import { useState } from 'react';
import { ApiError } from '../api/client';
import { login, register, requestOtp } from '../api/auth';
import { setSession } from '../api/session';
import { ensureDeviceKeys, generateAndStoreKeys } from '../utils/keys';
import { normalizePhone } from '../utils/phone';

const PHONE_RE = /^(03|923)\d{9}$/; // Pakistani mobile (server is the source of truth)

const AuthPage = ({ onLogin }) => {
    const [isLogin, setIsLogin] = useState(true);
    const [step, setStep] = useState('details'); // signup: details -> otp
    const [phone, setPhone] = useState('');
    const [name, setName] = useState('');
    const [password, setPassword] = useState('');
    const [otp, setOtp] = useState('');
    const [devCode, setDevCode] = useState(null);
    const [error, setError] = useState('');
    const [busy, setBusy] = useState('');

    const handlePhoneChange = (e) => setPhone(e.target.value.replace(/\D/g, ''));

    const switchMode = (loginMode) => {
        setIsLogin(loginMode);
        setStep('details');
        setError('');
        setOtp('');
        setDevCode(null);
    };

    const fail = (e) => setError(e instanceof ApiError ? e.message : (e?.message || 'Something went wrong.'));

    const validate = () => {
        if (!phone.trim() || !password) return 'Please fill in all fields.';
        if (!PHONE_RE.test(phone)) return 'Invalid number. Use a Pakistani mobile number (e.g. 03001234567).';
        if (!isLogin && !name.trim()) return 'Display name is required.';
        if (!isLogin && password.length < 8) return 'Password must be at least 8 characters.';
        return '';
    };

    const handleLogin = async () => {
        setBusy('Signing in…');
        const session = await login(phone, password);
        setSession(session);                 // needed so the next call is authenticated
        try {
            const publicKey = await ensureDeviceKeys(session);
            session.user.publicKey = publicKey;
        } catch (e) {
            setSession(null);
            throw e;
        }
        onLogin(session);
    };

    const handleSendCode = async () => {
        setBusy('Sending code…');
        const res = await requestOtp(phone);
        setDevCode(res.devCode ?? null);
        setStep('otp');
    };

    const handleRegister = async () => {
        if (!/^\d{6}$/.test(otp)) { setError('Enter the 6-digit code.'); return; }
        setBusy('Generating secure keys…');
        const canonical = normalizePhone(phone);
        const publicKey = await generateAndStoreKeys(canonical);
        setBusy('Creating account…');
        const session = await register({ phone, otp, displayName: name.trim().toUpperCase(), password, publicKey });
        onLogin(session);
    };

    const handleSubmit = async (e) => {
        e.preventDefault();
        setError('');
        const problem = step === 'otp' ? '' : validate();
        if (problem) { setError(problem); return; }

        try {
            if (isLogin) await handleLogin();
            else if (step === 'details') await handleSendCode();
            else await handleRegister();
        } catch (err) {
            fail(err);
        } finally {
            setBusy('');
        }
    };

    const inputClass = 'w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-[#00a884] focus:border-[#00a884] outline-none transition bg-gray-50';
    const buttonLabel = isLogin ? 'Login' : (step === 'details' ? 'Send verification code' : 'Verify & create account');

    return (
        <div className="min-h-screen flex items-center justify-center bg-gray-100 p-4">
            <div className="bg-white w-full max-w-md rounded-2xl shadow-xl overflow-hidden">
                <div className="bg-[#00a884] p-8 text-center">
                    <h1 className="text-3xl font-bold text-white mb-2">AetherTalk</h1>
                    <p className="text-green-100 opacity-90">Secure messaging with your phone number</p>
                </div>

                <div className="p-8">
                    <div className="flex gap-4 mb-6 bg-gray-100 p-1 rounded-lg">
                        {['Login', 'Signup'].map((label) => {
                            const active = (label === 'Login') === isLogin;
                            return (
                                <button
                                    key={label}
                                    type="button"
                                    className={`flex-1 py-2 rounded-md text-sm font-medium transition ${active ? 'bg-white shadow text-[#00a884]' : 'text-gray-500 hover:text-gray-700'}`}
                                    onClick={() => switchMode(label === 'Login')}
                                >
                                    {label}
                                </button>
                            );
                        })}
                    </div>

                    <form onSubmit={handleSubmit} className="space-y-4">
                        {step === 'details' && (
                            <>
                                {!isLogin && (
                                    <div>
                                        <label className="block text-sm font-medium text-gray-700 mb-1">Display Name</label>
                                        <input type="text" className={`${inputClass} uppercase`} placeholder="e.g. ADEEL"
                                            value={name} onChange={(e) => setName(e.target.value)} />
                                    </div>
                                )}
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 mb-1">Phone Number</label>
                                    <input type="tel" className={inputClass} placeholder="e.g. 03001234567"
                                        value={phone} onChange={handlePhoneChange} />
                                </div>
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 mb-1">Password</label>
                                    <input type="password" className={inputClass}
                                        placeholder={isLogin ? 'Enter password' : 'At least 8 characters'}
                                        value={password} onChange={(e) => setPassword(e.target.value)} />
                                </div>
                            </>
                        )}

                        {step === 'otp' && (
                            <div>
                                <p className="text-sm text-gray-600 mb-3">We sent a 6-digit code to <b>{phone}</b>.</p>
                                {devCode && (
                                    <div className="text-xs bg-yellow-50 border border-yellow-200 text-yellow-800 rounded p-2 mb-3">
                                        Development mode: SMS is stubbed. Your code is <b className="font-mono">{devCode}</b>
                                    </div>
                                )}
                                <label className="block text-sm font-medium text-gray-700 mb-1">Verification Code</label>
                                <input type="text" inputMode="numeric" maxLength={6} className={`${inputClass} tracking-widest text-center text-lg`}
                                    placeholder="------" value={otp} onChange={(e) => setOtp(e.target.value.replace(/\D/g, ''))} autoFocus />
                                <button type="button" onClick={() => { setStep('details'); setError(''); }}
                                    className="text-xs text-gray-500 hover:text-gray-700 mt-2">← Change number</button>
                            </div>
                        )}

                        {error && (
                            <div className="text-red-500 text-sm bg-red-50 p-2 rounded border border-red-100">{error}</div>
                        )}

                        <button type="submit" disabled={!!busy}
                            className="w-full bg-[#00a884] hover:bg-[#008f6f] text-white font-bold py-3 rounded-lg transition transform active:scale-95 shadow-lg disabled:opacity-50">
                            {busy || buttonLabel}
                        </button>
                    </form>
                </div>
            </div>
        </div>
    );
};

export default AuthPage;
