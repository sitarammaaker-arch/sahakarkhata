/**
 * /society-invite?token=… — the link mailed to the office-bearer of a society a firm set up (migration 212). They see which
 * society and which firm, choose whether the firm stays, set a password and become the Admin. The token is the only key;
 * it is not stored in the browser, and the server decides everything.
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
import { acceptInvite, firmKindLabel, linkErrorText, readInvite, type SocietyInvite as Invite } from '@/lib/firm/links';

const SocietyInvite: React.FC = () => {
  useNoIndex();
  const navigate = useNavigate();
  const { login } = useAuth();
  const hi = useLanguage().language === 'hi';
  const L = (h: string, e: string) => (hi ? h : e);
  const token = useSearchParams()[0].get('token') ?? '';
  const [invite, setInvite] = useState<Invite | null>(null);
  const [problem, setProblem] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [keep, setKeep] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);

  useEffect(() => {
    let live = true;
    void readInvite(token).then((r) => {
      if (!live) return;
      if (r.ok === false) { setProblem(r.error); return; }
      setInvite(r);
      setName(r.name);
    });
    return () => { live = false; };
  }, [token]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!invite) return;
    if (keep === null) { setError(linkErrorText('choose_firm')); return; }
    setBusy(true); setError('');
    const r = await acceptInvite(token, name.trim(), password, keep, invite.consent.version);
    if (r.ok === false) { setError(linkErrorText(r.error)); setBusy(false); return; }
    setDone(true);
    try {
      if ((await login(r.email, password)).status === 'ok') { navigate('/dashboard', { replace: true }); return; }
    } catch { /* the login button below */ }
    setBusy(false);
  };

  const card = 'space-y-3 rounded-lg border bg-card p-5';
  const choice = 'flex cursor-pointer items-start gap-3 rounded-md border p-3 text-sm';
  return (
    <div className="flex min-h-screen flex-col items-center bg-background p-4 sm:p-8">
      <main className="w-full max-w-lg space-y-5">
        <h1 className="text-xl font-bold">{L('सहकार लेखा पर अपनी समिति सँभालें', 'Take charge of your society on SahakarLekha')}</h1>
        {!invite && !problem && <p role="status" className="text-sm text-muted-foreground">{L('जाँच हो रही है...', 'Checking...')}</p>}
        {problem && (
          <div className={card}>
            <p role="alert" className="text-sm">{linkErrorText(problem)}</p>
            <Button asChild variant="outline"><Link to="/login">{L('लॉगिन पेज पर जाएँ', 'Go to the sign-in page')}</Link></Button>
          </div>
        )}
        {done && (
          <div className={card}>
            <p role="status" className="text-sm">{L('आप इस समिति के Admin बन गए हैं।', 'You are now the Admin of this society.')}</p>
            {!busy && <Button asChild><Link to="/login">{L('लॉगिन करें', 'Sign in')}</Link></Button>}
          </div>
        )}
        {invite && !done && (
          <form onSubmit={submit} className="space-y-5 rounded-lg border bg-card p-5">
            <div>
              <p className="text-lg font-semibold">{invite.societyName}</p>
              <p className="text-sm text-muted-foreground">{L('पंजीकरण संख्या', 'Registration number')}: {invite.registrationNo}</p>
              <p className="mt-2 text-sm">{L(`यह समिति "${invite.firmName}" (${firmKindLabel(invite.firmKind)}) ने यहाँ बनाई है। न्योता स्वीकार करने पर आप इसके Admin होंगे।`, `"${invite.firmName}" (${firmKindLabel(invite.firmKind)}) set up this society here. When you accept the invitation, you become its Admin.`)}</p>
            </div>
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">{L('क्या यह firm आगे भी काम करे?', 'Should this firm keep working?')}</legend>
              <label className={choice}>
                <input type="radio" name="keep" className="mt-1" checked={keep === true} onChange={() => setKeep(true)} />
                <span>
                  <span className="font-medium">{L('हाँ, अनुमति है', 'Yes, I give permission')}</span>
                  <span className="mt-1 block text-muted-foreground">{hi ? invite.consent.hi : invite.consent.en}</span>
                </span>
              </label>
              <label className={choice}>
                <input type="radio" name="keep" className="mt-1" checked={keep === false} onChange={() => setKeep(false)} />
                <span>
                  <span className="font-medium">{L('नहीं, firm को हटाएँ', 'No, remove the firm')}</span>
                  <span className="mt-1 block text-muted-foreground">{L('उसकी पहुँच इसी समय बंद होगी। अब तक भरा डेटा आपके पास रहेगा।', 'Its access ends right away. The data entered so far stays with you.')}</span>
                </span>
              </label>
            </fieldset>
            <div className="space-y-1">
              <Label htmlFor="inv-name">{L('आपका नाम', 'Your name')}</Label>
              <Input id="inv-name" autoComplete="name" required minLength={2} maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="inv-email">{L('ईमेल (इसी से login होगा)', 'Email (you sign in with this)')}</Label>
              <Input id="inv-email" autoComplete="username" readOnly value={invite.email} className="bg-muted" />
            </div>
            <div className="space-y-1">
              <Label htmlFor="inv-password">{L('नया पासवर्ड (कम से कम 6 अक्षर)', 'New password (at least 6 characters)')}</Label>
              <Input id="inv-password" type="password" autoComplete="new-password" required minLength={6} value={password} onChange={(e) => setPassword(e.target.value)} />
            </div>
            {error && <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">{error}</p>}
            <Button type="submit" className="w-full" disabled={busy}>{L('स्वीकार करें और Admin बनें', 'Accept and become Admin')}</Button>
          </form>
        )}
      </main>
    </div>
  );
};
export default SocietyInvite;
