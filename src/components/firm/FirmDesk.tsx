/**
 * /firm, the owner's part (migration 212): the firm's code for a society's Admin, setting up a new society, and the
 * societies still waiting for their office-bearer. The invitation link is mailed to the office-bearer and never shown here.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useLanguage } from '@/contexts/LanguageContext';
import { INDIAN_STATES, SOCIETY_TYPES } from '@/lib/constants';
import { presetChoice, presetsForState, resolveTypeChoice } from '@/lib/societyPresets';
import { fullChartForType } from '@/lib/storage';
import { fmtDate } from '@/lib/dateUtils';
import { createSociety, linkErrorText, mailSoonText, readFirmDesk, resendInvite, type FirmDeskData, type WaitingSociety } from '@/lib/firm/links';

const selectClass = 'h-10 w-full rounded-md border border-input bg-background px-3 text-sm';
const fyOptions = (): string[] => {
  const now = new Date();
  const y = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1;
  return [y, y - 1, y - 2, y - 3].map((s) => `${s}-${String(s + 1).slice(-2)}`);
};
const EMPTY = { name: '', nameHi: '', registrationNo: '', district: '', state: '', phone: '', address: '', type: '', bearerName: '', bearerEmail: '' };
type Field = keyof typeof EMPTY;

export const FirmDesk: React.FC<{ onCreated: () => void }> = ({ onCreated }) => {
  const { language } = useLanguage();
  const L = (hi: string, en: string) => (language === 'hi' ? hi : en);
  const [desk, setDesk] = useState<FirmDeskData | null>(null);
  const [failed, setFailed] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [f, setF] = useState(EMPTY);
  const [fy, setFy] = useState(() => fyOptions()[0]);
  const [fix, setFix] = useState<{ id: string; email: string; name: string } | null>(null);

  const load = useCallback(async () => {
    const r = await readFirmDesk();
    if (r.ok === false) { setFailed(linkErrorText(r.error)); return; }
    setFailed('');
    setDesk(r);
  }, []);
  useEffect(() => { void load(); }, [load]);

  // A preset type belongs to one state, so changing the state asks for the type again.
  const set = (k: Field) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setF((p) => ({ ...p, [k]: e.target.value, ...(k === 'state' ? { type: '' } : {}) }));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const type = resolveTypeChoice(f.type);
    if (!type.societyType) return;
    setBusy(true); setError(''); setNote('');
    const name = f.name.trim(), mail = f.bearerEmail.trim();
    const r = await createSociety({
      p_society_id: crypto.randomUUID(),
      p_society: {
        name, name_hi: f.nameHi.trim() || null, registration_no: f.registrationNo.trim(), address: f.address.trim() || null,
        district: f.district.trim(), state: f.state, phone: f.phone.trim() || null, financial_year: fy,
      },
      p_settings: {
        nameHi: f.nameHi.trim() || name, financialYear: fy, financialYearStart: `${fy.split('-')[0]}-04-01`, address: f.address.trim(),
        district: f.district.trim(), state: f.state, phone: f.phone.trim(), pinCode: '', societyType: type.societyType,
        ...(type.societyVariant ? { societyVariant: type.societyVariant } : {}),
      },
      p_accounts: fullChartForType(type.societyType),
      p_bearer_name: f.bearerName.trim(),
      p_bearer_email: mail,
    });
    setBusy(false);
    if (r.ok === false) { setError(linkErrorText(r.error)); return; }
    setNote(`${L(`"${name}" बन गई। न्योता ${mail} पर भेजा जा रहा है। ऊपर की सूची से समिति खोलकर काम शुरू करें।`, `"${name}" is ready. The invitation is being sent to ${mail}. Open the society from the list above to start work.`)} ${mailSoonText()}`);
    setF(EMPTY);
    setFormOpen(false);
    void load();
    onCreated();
  };

  const resend = async (w: WaitingSociety, email?: string, name?: string) => {
    setBusy(true); setError(''); setNote('');
    const r = await resendInvite(w.societyId, email, name);
    setBusy(false);
    if (r.ok === false) { setError(linkErrorText(r.error)); return; }
    setNote(`${L(`न्योता ${email ?? w.bearerEmail} पर भेजा जा रहा है। पहले वाला link अब नहीं चलेगा।`, `The invitation is being sent to ${email ?? w.bearerEmail}. The earlier link no longer works.`)} ${mailSoonText()}`);
    setFix(null);
    void load();
  };

  if (failed) {
    return (
      <section className="space-y-3 rounded-lg border bg-card p-5">
        <p role="alert" className="text-sm text-destructive">{failed}</p>
        <Button size="sm" variant="outline" onClick={() => void load()}>{L('दोबारा कोशिश करें', 'Try again')}</Button>
      </section>
    );
  }
  if (!desk) return null;

  const star = <span className="text-destructive"> *</span>;
  const text = (k: Field, label: string, more: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <div className="space-y-1">
      <Label htmlFor={`ns-${k}`}>{label}{more.required && star}</Label>
      <Input id={`ns-${k}`} value={f[k]} onChange={set(k)} maxLength={200} {...more} />
    </div>
  );

  return (
    <>
      {note && <p role="status" className="rounded-md border border-green-300 bg-green-50 p-3 text-sm text-green-900">{note}</p>}
      {error && <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">{error}</p>}

      {desk.waiting.length > 0 && (
        <section className="space-y-3 rounded-lg border bg-card p-5">
          <h2 className="font-semibold">{L('पदाधिकारी का इंतज़ार', 'Waiting for the office-bearer')}</h2>
          {desk.waiting.map((w) => (
            <div key={w.societyId} className="space-y-2 rounded-md border p-3 text-sm">
              <p className="font-medium">{w.societyName}</p>
              <p className={w.viewOnly ? 'text-destructive' : 'text-muted-foreground'}>
                {w.viewOnly
                  ? L('30 दिन पूरे हुए। पदाधिकारी के जुड़ने तक आप सिर्फ़ देख सकते हैं।', 'The 30 days are over. You can only view until the office-bearer joins.')
                  : L(`${fmtDate(w.setupUntil)} तक एंट्री और opening balance भर सकते हैं। फिर पदाधिकारी के जुड़ने तक सिर्फ़ देख सकेंगे।`, `You can make entries and fill opening balances until ${fmtDate(w.setupUntil)}. After that you can only view until the office-bearer joins.`)}
              </p>
              <p className="text-muted-foreground">
                {L('न्योता', 'Invited')}: {w.bearerName}, <span className="break-all">{w.bearerEmail}</span> ({new Date(w.linkExpiresAt) > new Date()
                  ? L(`link ${fmtDate(w.linkExpiresAt)} तक चलेगा`, `link works until ${fmtDate(w.linkExpiresAt)}`)
                  : L('link की अवधि खत्म', 'link expired')})
              </p>
              {fix?.id === w.societyId ? (
                <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); void resend(w, fix.email, fix.name); }}>
                  <Label htmlFor="fix-name">{L('पदाधिकारी का नाम', "Office-bearer's name")}</Label>
                  <Input id="fix-name" required value={fix.name} onChange={(e) => setFix({ ...fix, name: e.target.value })} />
                  <Label htmlFor="fix-email">{L('पदाधिकारी का ईमेल', "Office-bearer's email")}</Label>
                  <Input id="fix-email" type="email" required value={fix.email} onChange={(e) => setFix({ ...fix, email: e.target.value })} />
                  <div className="flex gap-2">
                    <Button size="sm" type="submit" disabled={busy}>{L('इस पते पर भेजें', 'Send to this address')}</Button>
                    <Button size="sm" type="button" variant="outline" onClick={() => setFix(null)}>{L('रद्द करें', 'Cancel')}</Button>
                  </div>
                </form>
              ) : (
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => void resend(w)}>{L('न्योता दोबारा भेजें', 'Send again')}</Button>
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => setFix({ id: w.societyId, email: w.bearerEmail, name: w.bearerName })}>{L('ईमेल बदलें', 'Change the email')}</Button>
                </div>
              )}
            </div>
          ))}
        </section>
      )}

      <section className="space-y-3 rounded-lg border bg-card p-5">
        <h2 className="font-semibold">{L('समिति जोड़ें', 'Add a society')}</h2>
        <p className="text-sm">{L('समिति सहकार लेखा पर पहले से है? उसके Admin को यह code दें। Admin इसे User Management में "Firm जोड़ें" दबाकर डालेगा।', 'Is the society already on SahakarLekha? Give this code to its Admin, who enters it in User Management under "Link a firm".')}</p>
        <p className="select-all rounded-md bg-muted px-3 py-2 text-center font-mono text-lg tracking-widest">{desk.code}</p>
        {!formOpen ? (
          <Button variant="outline" onClick={() => { setFormOpen(true); setError(''); setNote(''); }}>{L('नई समिति बनाएँ', 'Set up a new society')}</Button>
        ) : (
          <form onSubmit={submit} className="space-y-3 border-t pt-4">
            <h3 className="font-medium">{L('नई समिति', 'New society')}</h3>
            {text('name', L('समिति का नाम (अंग्रेज़ी)', 'Society name (English)'), { required: true, minLength: 3 })}
            {text('nameHi', L('समिति का नाम (हिंदी)', 'Society name (Hindi)'))}
            {text('registrationNo', L('पंजीकरण संख्या', 'Registration number'), { required: true, maxLength: 100 })}
            <div className="space-y-1">
              <Label htmlFor="ns-state">{L('राज्य', 'State')}{star}</Label>
              <select id="ns-state" required className={selectClass} value={f.state} onChange={set('state')}>
                <option value="">{L('चुनें', 'Select')}</option>
                {INDIAN_STATES.map((s) => <option key={s.value} value={s.value}>{L(s.labelHi, s.label)}</option>)}
              </select>
            </div>
            {text('district', L('ज़िला', 'District'), { required: true })}
            <div className="space-y-1">
              <Label htmlFor="ns-type">{L('समिति का प्रकार', 'Society type')}{star}</Label>
              <select id="ns-type" required className={selectClass} value={f.type} onChange={set('type')}>
                <option value="">{L('चुनें', 'Select')}</option>
                {SOCIETY_TYPES.map((t) => <option key={t.value} value={t.value}>{L(t.labelHi, t.label)}</option>)}
                {f.state && presetsForState(f.state).map((p) => <option key={p.variant} value={presetChoice(p.variant)}>{L(p.labelHi, p.label)}</option>)}
              </select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="ns-fy">{L('वित्तीय वर्ष', 'Financial year')}</Label>
              <select id="ns-fy" className={selectClass} value={fy} onChange={(e) => setFy(e.target.value)}>{fyOptions().map((y) => <option key={y} value={y}>{y}</option>)}</select>
            </div>
            {text('phone', L('फ़ोन', 'Phone'), { type: 'tel', maxLength: 20 })}
            {text('address', L('पता', 'Address'))}
            <div className="space-y-3 rounded-md bg-muted p-3">
              <p className="text-sm">{L('यह पदाधिकारी समिति का Admin बनेगा। अपनी firm का ईमेल न दें।', "This office-bearer becomes the society's Admin. Do not give your firm's own email.")}</p>
              {text('bearerName', L('पदाधिकारी का नाम', "Office-bearer's name"), { required: true, minLength: 2, maxLength: 100 })}
              {text('bearerEmail', L('पदाधिकारी का ईमेल', "Office-bearer's email"), { required: true, type: 'email' })}
            </div>
            <p className="text-xs text-muted-foreground">{L('न्योता सिर्फ़ इसी ईमेल पर जाएगा। 30 दिन तक आप एंट्री और opening balance भर सकते हैं।', 'The invitation goes only to this email. You can make entries and fill opening balances for 30 days.')}</p>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={busy}>{L('समिति बनाएँ और न्योता भेजें', 'Create and send invitation')}</Button>
              <Button type="button" variant="outline" disabled={busy} onClick={() => setFormOpen(false)}>{L('रद्द करें', 'Cancel')}</Button>
            </div>
          </form>
        )}
      </section>
    </>
  );
};
