/**
 * /firm — an outside firm's login (migration 211): 2FA first, then choose one society. Nothing of any society's books is
 * read here. Opening a society clears this browser's leftovers and reloads the whole app, so no state of the previous
 * society survives in memory.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { Link } from '@/components/LocalLink';
import QRCode from 'qrcode';
import { LogOut, ShieldCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useAuth } from '@/contexts/AuthContext';
import { useLanguage } from '@/contexts/LanguageContext';
import { useNoIndex } from '@/lib/useDocumentMeta';
import { formatSecret, generateSecret, otpauthUri } from '@/lib/totp';
import { setAuthSession } from '@/lib/authSession';
import { clearSocietyStorage } from '@/lib/firm/session';
import { ConfirmHost } from '@/components/ConfirmHost';
import { FirmDesk } from '@/components/firm/FirmDesk';
import { FirmSocieties } from '@/components/firm/FirmSocieties';
import { FirmStaff } from '@/components/firm/FirmStaff';
import { linkErrorText, readOverview } from '@/lib/firm/links';
import type { SocietySummary } from '@/lib/firm/overview';
import {
  enrollFirmMfa, newFirmRecoveryCodes, openFirmSociety, readFirmStatus, verifyFirmMfa, verifyFirmRecovery,
  type CodeResult, type FirmStatus,
} from '@/lib/firm/api';

type View = 'loading' | 'unreachable' | 'stranger' | FirmStatus;

const FirmHome: React.FC = () => {
  useNoIndex();
  const { logout } = useAuth();
  const { language } = useLanguage();
  const L = (hi: string, en: string) => (language === 'hi' ? hi : en);
  const [view, setView] = useState<View>('loading');
  const [societies, setSocieties] = useState<SocietySummary[]>([]);
  const [listError, setListError] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [code, setCode] = useState('');
  const [useRecovery, setUseRecovery] = useState(false);
  const [secret] = useState(generateSecret);
  const [qr, setQr] = useState('');
  const [recovery, setRecovery] = useState<string[] | null>(null);
  const [askRecovery, setAskRecovery] = useState(false);

  const load = useCallback(async () => {
    const s = await readFirmStatus();
    if (s === 'unreachable') { setView('unreachable'); return; }
    if (!s) { setView('stranger'); return; }
    // A 2FA reset leaves this tab's token "passed" until it is renewed; the user still has to set 2FA up.
    if (!s.mfaEnabled) s.mfaPending = true;
    if (s.active && s.accessOn && !s.mfaPending) {
      const o = await readOverview();
      setListError(o.ok === false ? linkErrorText(o.error) : '');
      if (o.ok) setSocieties(o.societies);
    }
    setView(s);
  }, []);
  useEffect(() => { void load(); }, [load]);

  const enrolling = typeof view === 'object' && !view.mfaEnabled;
  const email = typeof view === 'object' ? view.email : '';
  useEffect(() => {
    if (enrolling) QRCode.toDataURL(otpauthUri(secret, email), { margin: 1, width: 200 }).then(setQr).catch(() => setQr(''));
  }, [enrolling, secret, email]);

  if (view === 'stranger') return <Navigate to="/login" replace />;

  const signOut = async () => { await logout(); window.location.assign('/login'); };
  const unreachable = L('सर्वर से जवाब नहीं मिला। इंटरनेट देखकर दोबारा कोशिश करें।', 'The server did not answer. Check the internet and try again.');

  const submitCode = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setError('');
    const first = enrolling;
    const r: CodeResult = first ? await enrollFirmMfa(secret, code) : useRecovery ? await verifyFirmRecovery(code) : await verifyFirmMfa(code);
    if (r === 'ok') { setCode(''); setUseRecovery(false); if (first) setAskRecovery(true); await load(); }
    else setError(r === 'unreachable' ? unreachable : r === 'sign-in-again' ? L('आपका 2FA दोबारा शुरू किया गया है। ऊपर से logout करें, फिर password से login करके 2FA लगाएँ।', 'Your 2FA was reset. Log out above, sign in again with your password, then set up 2FA.') : L('गलत कोड। App में दिख रहा नया कोड डालें। 5 गलत कोशिशों पर 15 मिनट रुकना पड़ता है।', 'Wrong code. Enter the code the app shows now. After 5 wrong tries you must wait 15 minutes.'));
    setBusy(false);
  };

  const makeRecovery = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setError('');
    const codes = await newFirmRecoveryCodes(code);
    if (codes) { setRecovery(codes); setCode(''); } else setError(L('कोड सही नहीं है, या सर्वर से जवाब नहीं मिला।', 'The code is not right, or the server did not answer.'));
    setBusy(false);
  };

  const open = async (s: SocietySummary) => {
    if (typeof view !== 'object') return;
    setBusy(true); setError('');
    const r = await openFirmSociety(s.societyId);
    if (r.ok === false) {
      setError(r.reason === 'no-access' ? L('इस समिति में आपकी पहुँच अब नहीं है।', 'You no longer have access to this society.') : unreachable);
      setBusy(false);
      void load();
      return;
    }
    clearSocietyStorage(window.localStorage, window.sessionStorage);
    setAuthSession({ email: view.email, name: view.name, role: r.role, societyId: s.societyId, firm: { name: view.firmName, setup: r.setup } });
    window.location.assign('/dashboard');   // a full load, on purpose
  };

  const codeInput = (
    <div className="space-y-2">
      <Label htmlFor="firm-code">{useRecovery ? L('Recovery कोड', 'Recovery code') : L('Authenticator कोड (6 अंक)', 'Authenticator code (6 digits)')}</Label>
      <Input id="firm-code" autoFocus autoComplete="one-time-code" inputMode={useRecovery ? 'text' : 'numeric'} value={code} className="text-center font-mono text-lg"
        onChange={(e) => setCode(useRecovery ? e.target.value.slice(0, 16) : e.target.value.replace(/\D/g, '').slice(0, 6))} />
    </div>
  );
  const codeReady = useRecovery ? code.replace(/[^a-zA-Z0-9]/g, '').length >= 8 : code.length === 6;

  return (
    <div className="flex min-h-screen flex-col items-center bg-background p-4 sm:p-8">
      <ConfirmHost />{/* this page is outside AppDataShell, which draws the dialogs of the rest of the app */}
      <div className="w-full max-w-2xl space-y-5">
        <header className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h1 className="truncate text-xl font-bold">{typeof view === 'object' ? view.firmName : L('Firm login', 'Firm login')}</h1>
            {typeof view === 'object' && <p className="truncate text-sm text-muted-foreground">{view.name} · {view.email}</p>}
          </div>
          <Button variant="outline" size="sm" className="gap-2" onClick={signOut}><LogOut className="h-4 w-4" />{L('लॉगआउट', 'Logout')}</Button>
        </header>

        {error && <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">{error}</p>}

        {view === 'loading' && <p role="status" className="text-sm text-muted-foreground">{L('जाँच हो रही है...', 'Checking...')}</p>}

        {view === 'unreachable' && (
          <div className="space-y-3 rounded-lg border bg-card p-5">
            <p className="text-sm">{unreachable}</p>
            <Button onClick={() => { setView('loading'); void load(); }}>{L('दोबारा कोशिश करें', 'Try again')}</Button>
          </div>
        )}

        {typeof view === 'object' && !view.active && (
          <p className="rounded-lg border bg-card p-5 text-sm">{L('यह firm login अभी बंद है। अपनी firm के मालिक या सहकार लेखा support से बात करें।', 'This firm login is switched off. Please ask your firm owner or SahakarLekha support.')}</p>
        )}

        {typeof view === 'object' && view.active && view.mfaPending && (
          <form onSubmit={submitCode} className="space-y-4 rounded-lg border bg-card p-5">
            <h2 className="flex items-center gap-2 font-semibold"><ShieldCheck className="h-5 w-5 text-primary" />
              {enrolling ? L('पहले 2FA चालू करें', 'Turn on 2FA first') : L('2FA कोड डालें', 'Enter your 2FA code')}</h2>
            {enrolling && (
              <div className="space-y-3">
                <p className="text-sm text-muted-foreground">{L('Firm का एक login कई समितियाँ खोलता है, इसलिए 2FA ज़रूरी है। Google Authenticator जैसी app में यह QR scan करें, फिर app का कोड नीचे डालें।', 'One firm login opens many societies, so 2FA is required. Scan this QR in an app such as Google Authenticator, then enter the code it shows.')}</p>
                {qr && <img src={qr} alt="2FA QR code" width={180} height={180} className="mx-auto rounded-md border bg-white p-1" />}
                <p className="text-xs text-muted-foreground">{L('QR न चले तो यह key app में लिखें:', 'If the QR does not work, type this key in the app:')}</p>
                <code className="block break-all rounded-md bg-muted px-3 py-2 text-center font-mono text-sm">{formatSecret(secret)}</code>
              </div>
            )}
            {codeInput}
            <Button type="submit" className="w-full" disabled={busy || !codeReady}>{L('आगे बढ़ें', 'Continue')}</Button>
            {!enrolling && (
              <button type="button" className="w-full text-sm text-primary underline" onClick={() => { setUseRecovery(!useRecovery); setCode(''); setError(''); }}>
                {useRecovery ? L('Authenticator कोड डालें', 'Use the authenticator code') : L('फ़ोन पास नहीं? Recovery कोड डालें', 'No phone? Use a recovery code')}
              </button>
            )}
          </form>
        )}

        {typeof view === 'object' && view.active && !view.mfaPending && (
          <>
            <section className="space-y-3 rounded-lg border bg-card p-5">
              <h2 className="font-semibold">{L('मेरी समितियाँ', 'My societies')}</h2>
              {!view.accessOn && <p className="text-sm text-destructive">{L('Firm की पहुँच अभी रोकी गई है। थोड़ी देर बाद देखें या सहकार लेखा support से बात करें।', 'Firm access is paused for now. Please check later or contact SahakarLekha support.')}</p>}
              {view.accessOn && listError && (
                <div className="space-y-2">
                  <p role="alert" className="text-sm text-destructive">{listError}</p>
                  <Button size="sm" variant="outline" onClick={() => void load()}>{L('दोबारा कोशिश करें', 'Try again')}</Button>
                </div>
              )}
              {view.accessOn && !listError && societies.length === 0 && (
                <p className="text-sm text-muted-foreground">{view.role === 'owner'
                  ? L('अभी कोई समिति आपकी firm से जुड़ी नहीं है। नीचे "समिति जोड़ें" देखें।', 'No society is linked to your firm yet. See "Add a society" below.')
                  : L('अभी आपको कोई समिति नहीं दी गई है। अपनी firm के मालिक से कहें।', 'You have not been given a society yet. Please ask your firm owner.')}</p>
              )}
              {view.accessOn && !listError && societies.length > 0 && (
                <>
                  <p className="text-sm text-muted-foreground">{L('खोलने के लिए समिति पर दबाएँ। जिसमें सबसे ज़्यादा दिन से एंट्री नहीं हुई, वह सबसे ऊपर है।', 'Press a society to open it. The one longest without an entry is at the top.')}</p>
                  <FirmSocieties societies={societies} openId={view.open?.societyId ?? null} busy={busy} onOpen={(s) => void open(s)} />
                </>
              )}
              <p className="text-xs text-muted-foreground">{L('एक बार में एक ही समिति खुलती है। दूसरे tab में दूसरी समिति खोलने पर यह tab रुक जाएगा।', 'Only one society is open at a time. Opening another one in a second tab stops the first tab.')}</p>
            </section>

            <p className="text-sm"><Link to="/help/firm-many-societies" target="_blank" className="text-primary underline">{L('मदद: firm एक login से कई समितियाँ कैसे सँभाले', 'Help: how a firm handles many societies with one login')}</Link></p>

            {view.role === 'owner' && view.accessOn && <FirmDesk onCreated={() => void load()} />}
            {view.role === 'owner' && view.accessOn && <FirmStaff societies={societies} />}

            <section className="space-y-3 rounded-lg border bg-card p-5">
              <h2 className="font-semibold">{L('Recovery कोड', 'Recovery codes')}</h2>
              {recovery ? (
                <>
                  <p className="text-sm">{L('ये 8 कोड लिखकर सुरक्षित रखें। फ़ोन खोने पर हर कोड एक बार चलेगा। ये दोबारा नहीं दिखेंगे।', 'Write down these 8 codes and keep them safe. Each works once if you lose your phone. They will not be shown again.')}</p>
                  <div className="grid grid-cols-2 gap-2 font-mono text-sm">{recovery.map((c) => <code key={c} className="rounded bg-muted px-2 py-1 text-center">{c}</code>)}</div>
                </>
              ) : askRecovery ? (
                <form onSubmit={makeRecovery} className="space-y-3">
                  <p className="text-sm text-muted-foreground">{L('फ़ोन खो जाए तो इन्हीं से login होगा। App में दिख रहा नया कोड डालें।', 'You will need these if you lose your phone. Enter the code the app shows now.')}</p>
                  {codeInput}
                  <Button type="submit" disabled={busy || code.length !== 6}>{L('कोड बनाएँ', 'Create codes')}</Button>
                </form>
              ) : (
                <Button variant="outline" size="sm" onClick={() => setAskRecovery(true)}>{L('नए recovery कोड बनाएँ', 'Create new recovery codes')}</Button>
              )}
            </section>
          </>
        )}
      </div>
    </div>
  );
};
export default FirmHome;
