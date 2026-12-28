import FormField from '../components/ui/FormField';
import { useAuthForm } from '../features/auth/useAuthForm';

const inputClass = 'w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-[#00a884] focus:border-[#00a884] outline-none transition bg-gray-50';

export default function AuthPage({ onLogin }) {
    const {
        isLogin, step, phone, name, password, otp, devCode, error, busy,
        switchMode, changeNumber, submit, updatePhone, updateOtp, setName, setPassword,
    } = useAuthForm(onLogin);

    const handleSubmit = (event) => {
        event.preventDefault();
        void submit();
    };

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
                                    <FormField label="Display Name" name="displayName" autoComplete="name"
                                        className={`${inputClass} uppercase`} placeholder="e.g. ADEEL"
                                        value={name} onChange={(e) => setName(e.target.value)} />
                                )}
                                <FormField label="Phone Number" name="phone" type="tel" autoComplete={isLogin ? 'username' : 'tel'}
                                    className={inputClass} placeholder="e.g. 03001234567"
                                    value={phone} onChange={(e) => updatePhone(e.target.value)} />
                                <FormField label="Password" name="password" type="password"
                                    autoComplete={isLogin ? 'current-password' : 'new-password'} className={inputClass}
                                    placeholder={isLogin ? 'Enter password' : 'At least 8 characters'}
                                    value={password} onChange={(e) => setPassword(e.target.value)} />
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
                                <FormField label="Verification Code" name="otp" inputMode="numeric" maxLength={6}
                                    autoComplete="one-time-code" className={`${inputClass} tracking-widest text-center text-lg`}
                                    placeholder="------" value={otp} onChange={(e) => updateOtp(e.target.value)} autoFocus />
                                <button type="button" onClick={changeNumber}
                                    className="text-xs text-gray-500 hover:text-gray-700 mt-2">← Change number</button>
                            </div>
                        )}

                        {error && (
                            <div role="alert" className="text-red-500 text-sm bg-red-50 p-2 rounded border border-red-100">{error}</div>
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
}
