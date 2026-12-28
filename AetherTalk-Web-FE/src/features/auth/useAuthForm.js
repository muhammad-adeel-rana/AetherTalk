import { useState } from 'react';
import { login, register, requestOtp } from '../../api/auth';
import { setSession } from '../../api/session';
import { ensureDeviceKeys, generateAndStoreKeys } from '../../utils/keys';
import { normalizePhone } from '../../utils/phone';

export function useAuthForm(onLogin) {
    const [isLogin, setIsLogin] = useState(true);
    const [step, setStep] = useState('details'); // signup: details -> otp
    const [phone, setPhone] = useState('');
    const [name, setName] = useState('');
    const [password, setPassword] = useState('');
    const [otp, setOtp] = useState('');
    const [devCode, setDevCode] = useState(null);
    const [error, setError] = useState('');
    const [busy, setBusy] = useState('');

    const updatePhone = value => setPhone(value.replace(/\D/g, ''));
    const updateOtp = value => setOtp(value.replace(/\D/g, ''));

    const switchMode = (loginMode) => {
        setIsLogin(loginMode);
        setStep('details');
        setError('');
        setOtp('');
        setDevCode(null);
    };

    const changeNumber = () => {
        setStep('details');
        setError('');
    };

    const validate = () => {
        if (!phone.trim() || !password) return 'Please fill in all fields.';
        if (!normalizePhone(phone)) return 'Invalid number. Use a Pakistani mobile number (e.g. 03001234567).';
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

    const submit = async () => {
        if (busy) return;
        setError('');
        const problem = step === 'otp' ? '' : validate();
        if (problem) { setError(problem); return; }

        try {
            if (isLogin) await handleLogin();
            else if (step === 'details') await handleSendCode();
            else await handleRegister();
        } catch (err) {
            setError(err?.message || 'Something went wrong.');
        } finally {
            setBusy('');
        }
    };

    return {
        isLogin, step, phone, name, password, otp, devCode, error, busy,
        switchMode, changeNumber, submit, updatePhone, updateOtp, setName, setPassword,
    };
}
