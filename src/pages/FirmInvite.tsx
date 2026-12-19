/**
 * /firm-invite?token=… — the link mailed to a new staff user of a firm (migration 214). They set a password and go to /firm,
 * where 2FA comes first. The token is the only key; it is not stored in the browser, and the server decides everything.
 */
import React, { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Link } from '@/components/LocalLink';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useAuth } from '@/contexts/AuthContext';
import { useLanguage } from '@/contexts/LanguageContext';
import { useNoIndex } from '@/lib/useDocumentMeta';
import { acceptStaffInvite, firmKindLabel, linkErrorText, readStaffInvite, type StaffInvitation } from '@/lib/firm/links';

const FirmInvite: React.FC = () => {
  useNoIndex();
  const navigate = useNavigate();
  const { login } = useAuth();
  const hi = useLanguage().language === 'hi';
  const L = (h: string, e: string) => (hi ? h : e);
  const token = useSearchParams()[0].get('token') ?? '';
  const [invite, setInvite] = useState<StaffInvitation | null>(null);
  const [problem, setProblem] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);

  useEffect(() => {
    let live = true;
    void readStaffInvite(token).then((r) => {
      if (!live) return;
      if (r.ok === false) { setProblem(r.error); return; }
      setInvite(r);
      setName(r.name);
    });
    return () => { live = false; };
  }, [token]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setError('');
    const r = await acceptStaffInvite(token, name.trim(), password);
    if (r.ok === false) { setError(linkErrorText(r.error)); setBusy(false); return; }
    setDone(true);
    try {
      if ((await login(r.email, password)).status === 'firm') { navigate('/firm', { replace: true }); return; }
    } catch { /* the login button below */ }
    setBusy(false);
  };

  return (
    <div className="flex min-h-screen flex-col items-center bg-background p-4 sm:p-8">
      <main className="w-full max-w-lg space-y-5">
        <h1 className="text-xl font-bold">{L('सहकार लेखा पर firm का login बनाएँ', 'Create your firm login on SahakarLekha')}</h1>
        {!invite && !problem && <p role="status" className="text-sm text-muted-foreground">{L('जाँच हो रही है...', 'Checking...')}</p>}
        {problem && (
          <div className="space-y-3 rounded-lg border bg-card p-5">
            <p role="alert" className="text-sm">{linkErrorText(problem)}</p>
            <Button asChild variant="outline"><Link to="/login">{L('लॉगिन पेज पर जाएँ', 'Go to the sign-in page')}</Link></Button>
          </div>
        )}
        {done && (
          <div className="space-y-3 rounded-lg border bg-card p-5">
            <p role="status" className="text-sm">{L('आपका login बन गया है।', 'Your login is ready.')}</p>
            {!busy && <Button asChild><Link to="/login">{L('लॉगिन करें', 'Sign in')}</Link></Button>}
          </div>
        )}
        {invite && !done && (
          <form onSubmit={submit} className="space-y-5 rounded-lg border bg-card p-5">
            <div>
              <p className="text-lg font-semibold">{invite.firmName}</p>
              <p className="text-sm text-muted-foreground">{firmKindLabel(invite.firmKind)}</p>
              <p className="mt-2 text-sm">{L('इस firm ने आपको अपने staff में जोड़ा है। Password बनाने के बाद फ़ोन की authenticator app से 2FA लगाना होगा। किस समिति में काम करना है, यह firm का मालिक तय करेगा।', 'This firm has added you to its staff. After setting a password you must set up 2FA with an authenticator app on your phone. The firm owner decides which societies you work in.')}</p>
            </div>
            <div className="space-y-1">
              <Label htmlFor="fi-name">{L('आपका नाम', 'Your name')}</Label>
              <Input id="fi-name" autoComplete="name" required minLength={2} maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="fi-email">{L('ईमेल (इसी से login होगा)', 'Email (you sign in with this)')}</Label>
              <Input id="fi-email" autoComplete="username" readOnly value={invite.email} className="bg-muted" />
            </div>
            <div className="space-y-1">
              <Label htmlFor="fi-password">{L('नया पासवर्ड (कम से कम 6 अक्षर)', 'New password (at least 6 characters)')}</Label>
              <Input id="fi-password" type="password" autoComplete="new-password" required minLength={6} value={password} onChange={(e) => setPassword(e.target.value)} />
            </div>
            {error && <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">{error}</p>}
            <Button type="submit" className="w-full" disabled={busy}>{L('Login बनाएँ', 'Create login')}</Button>
          </form>
        )}
      </main>
    </div>
  );
};
export default FirmInvite;
