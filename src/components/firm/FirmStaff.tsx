/**
 * /firm, the owner's staff (migration 214): invite by email, give or take a society, switch off, start 2FA over. Every
 * change is saved at once and the list is read again from the server, so what is shown is what is in force.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useLanguage } from '@/contexts/LanguageContext';
import { confirmAction } from '@/lib/confirmAction';
import { fmtDate } from '@/lib/dateUtils';
import { cancelStaffInvite, inviteStaff, linkErrorText, listStaff, mailSoonText, resetStaff2fa, setStaffAccess, setStaffActive, type Answer, type StaffData, type StaffUser } from '@/lib/firm/links';
import type { SocietySummary } from '@/lib/firm/overview';

export const FirmStaff: React.FC<{ societies: SocietySummary[] }> = ({ societies }) => {
  const { language } = useLanguage();
  const L = (hi: string, en: string) => (language === 'hi' ? hi : en);
  const [data, setData] = useState<StaffData | null>(null);
  const [failed, setFailed] = useState('');
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await listStaff();
    if (r.ok === false) { setFailed(linkErrorText(r.error)); return; }
    setFailed('');
    setData(r);
  }, []);
  useEffect(() => { void load(); }, [load]);

  const run = async (work: Promise<Answer<object>>, done = ''): Promise<boolean> => {
    setBusy(true); setError(''); setNote('');
    const r = await work;
    if (r.ok === false) setError(linkErrorText(r.error)); else setNote(done);
    await load();
    setBusy(false);
    return r.ok;
  };
  const sent = (to: string) => `${L(`न्योता ${to} पर भेजा जा रहा है।`, `The invitation is being sent to ${to}.`)} ${mailSoonText()}`;

  const invite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (await run(inviteStaff(name.trim(), email.trim()), sent(email.trim()))) { setName(''); setEmail(''); setFormOpen(false); }
  };
  const turn = async (s: StaffUser) => {
    if (s.active && !(await confirmAction(L(`"${s.name}" का login बंद करें? वे इसी समय हर समिति से बाहर हो जाएँगे।`, `Switch off "${s.name}"? They lose every society right away.`)))) return;
    await run(setStaffActive(s.id, !s.active));
  };
  const reset = async (s: StaffUser) => {
    if (!(await confirmAction(L(`"${s.name}" का 2FA दोबारा शुरू करें? पहले उनसे बात करके पक्का करें कि यह माँग उन्हीं की है। पुराना फ़ोन और recovery कोड काम नहीं करेंगे।`,
      `Start 2FA over for "${s.name}"? First speak to them and make sure they asked for it. The old phone and recovery codes will stop working.`)))) return;
    await run(resetStaff2fa(s.id), L(`${s.name} logout करके password से login करें और नए फ़ोन पर 2FA लगाएँ।`, `${s.name} must log out, sign in with the password and set up 2FA on the new phone.`));
  };

  return (
    <section className="space-y-3 rounded-lg border bg-card p-5">
      <h2 className="font-semibold">{L('Firm का staff', 'Firm staff')}{data && <span className="ml-2 text-sm font-normal text-muted-foreground">{data.used} / {data.limit}</span>}</h2>
      {failed && (
        <div className="space-y-2">
          <p role="alert" className="text-sm text-destructive">{failed}</p>
          <Button size="sm" variant="outline" onClick={() => void load()}>{L('दोबारा कोशिश करें', 'Try again')}</Button>
        </div>
      )}
      {note && <p role="status" className="rounded-md border border-green-300 bg-green-50 p-3 text-sm text-green-900">{note}</p>}
      {error && <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">{error}</p>}

      {data && !failed && (
        <>
          {data.staff.length === 0 && data.invites.length === 0 && <p className="text-sm text-muted-foreground">{L('अभी कोई staff नहीं है। न्योता भेजें, फिर चुनें कि कौन किस समिति में काम करेगा।', 'No staff yet. Send an invitation, then choose who works in which society.')}</p>}
          {data.staff.map((s) => (
            <div key={s.id} className="space-y-3 rounded-md border p-3 text-sm">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-medium">{s.name}</p>
                  <p className="break-all text-muted-foreground">{s.email}</p>
                </div>
                <div className="flex gap-2">
                  {!s.active && <Badge variant="destructive">{L('बंद', 'Off')}</Badge>}
                  {s.active && !s.mfa && <Badge variant="outline">{L('2FA बाकी', '2FA not set up')}</Badge>}
                </div>
              </div>
              {s.active && s.societies.length === 0 && <p className="text-destructive">{L('अभी कोई समिति नहीं दी गई।', 'No society given yet.')}</p>}
              {openId === s.id && (
                <fieldset className="space-y-2 rounded-md bg-muted p-3">
                  <legend className="sr-only">{L('समितियाँ', 'Societies')}</legend>
                  {societies.length === 0 && <p>{L('Firm से अभी कोई समिति नहीं जुड़ी है।', 'No society is linked to the firm yet.')}</p>}
                  {societies.map((x) => (
                    <div key={x.societyId} className="flex items-center gap-2">
                      <Checkbox id={`${s.id}-${x.societyId}`} disabled={busy} checked={s.societies.includes(x.societyId)} onCheckedChange={(on) => void run(setStaffAccess(s.id, x.societyId, on === true))} />
                      <Label htmlFor={`${s.id}-${x.societyId}`} className="font-normal">{x.name}</Label>
                    </div>
                  ))}
                  <p className="text-xs text-muted-foreground">{L('हर बदलाव इसी समय लागू होता है।', 'Each change takes effect right away.')}</p>
                </fieldset>
              )}
              <div className="flex flex-wrap gap-2">
                {s.active && <Button size="sm" variant="outline" aria-expanded={openId === s.id} onClick={() => setOpenId(openId === s.id ? null : s.id)}>{L('समितियाँ चुनें', 'Choose societies')} ({s.societies.length})</Button>}
                {s.active && s.mfa && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void reset(s)}>{L('2FA दोबारा शुरू करें', 'Start 2FA over')}</Button>}
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => void turn(s)}>{s.active ? L('Login बंद करें', 'Switch off') : L('Login चालू करें', 'Switch on')}</Button>
              </div>
            </div>
          ))}
          {data.invites.map((i) => (
            <div key={i.id} className="space-y-2 rounded-md border border-dashed p-3 text-sm">
              <p className="font-medium">{i.name} <span className="font-normal text-muted-foreground">({L('न्योता भेजा है', 'invited')})</span></p>
              <p className="text-muted-foreground"><span className="break-all">{i.email}</span> · {new Date(i.expiresAt) > new Date() ? L(`link ${fmtDate(i.expiresAt)} तक चलेगा`, `link works until ${fmtDate(i.expiresAt)}`) : L('link की अवधि खत्म', 'link expired')}</p>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(inviteStaff(i.name, i.email), sent(i.email))}>{L('दोबारा भेजें', 'Send again')}</Button>
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run(cancelStaffInvite(i.id))}>{L('न्योता वापस लें', 'Withdraw')}</Button>
              </div>
            </div>
          ))}
          {!formOpen ? (
            <Button variant="outline" onClick={() => { setFormOpen(true); setError(''); setNote(''); }}>{L('Staff जोड़ें', 'Add staff')}</Button>
          ) : (
            <form onSubmit={invite} className="space-y-3 border-t pt-4">
              <div className="space-y-1">
                <Label htmlFor="st-name">{L('नाम', 'Name')}</Label>
                <Input id="st-name" required minLength={2} maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="st-email">{L('ईमेल', 'Email')}</Label>
                <Input id="st-email" type="email" required maxLength={200} value={email} onChange={(e) => setEmail(e.target.value)} />
                <p className="text-xs text-muted-foreground">{L('हर व्यक्ति का अपना ईमेल दें। इस ईमेल से सहकार लेखा पर पहले से कोई login नहीं होना चाहिए।', 'Give each person their own email. It must not already have a login on SahakarLekha.')}</p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button type="submit" disabled={busy}>{L('न्योता भेजें', 'Send invitation')}</Button>
                <Button type="button" variant="outline" disabled={busy} onClick={() => setFormOpen(false)}>{L('रद्द करें', 'Cancel')}</Button>
              </div>
            </form>
          )}
        </>
      )}
    </section>
  );
};
