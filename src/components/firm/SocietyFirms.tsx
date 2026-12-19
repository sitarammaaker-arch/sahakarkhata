/**
 * User Management → linked firms (migration 212). The Admin links an outside firm by the code the firm gives, and removes
 * it; the Secretary sees the list. Hidden while firm access is off and the society never had a firm.
 */
import { useCallback, useEffect, useState } from 'react';
import { Briefcase } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useToast } from '@/hooks/use-toast';
import { confirmAction } from '@/lib/confirmAction';
import { fmtDateTime } from '@/lib/dateUtils';
import {
  firmKindLabel, linkErrorText, linkFirm, linkKindLabel, listSocietyFirms, lookUpFirm, removeFirm,
  type FirmPreview, type LinkKind, type SocietyFirmLink, type SocietyFirms as Data,
} from '@/lib/firm/links';

export default function SocietyFirms({ hi }: { hi: boolean }) {
  const { toast } = useToast();
  const [data, setData] = useState<Data | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState('');
  const [firm, setFirm] = useState<FirmPreview | null>(null);
  const [kind, setKind] = useState<LinkKind | null>(null);
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState('');

  const load = useCallback(async () => {
    const r = await listSocietyFirms();
    if (r.ok === false) { setFailed(true); return; }
    setFailed(false);
    setData(r);
  }, []);
  useEffect(() => { void load(); }, [load]);

  const start = () => { setCode(''); setFirm(null); setKind(null); setAgreed(false); setFormError(''); setOpen(true); };

  const find = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setFormError('');
    const r = await lookUpFirm(code);
    if (r.ok === false) setFormError(linkErrorText(r.error));
    else if (r.linked) setFormError(linkErrorText('already_linked'));
    else setFirm(r);
    setBusy(false);
  };

  const link = async () => {
    if (!firm || !kind || !agreed) return;
    setBusy(true); setFormError('');
    const r = await linkFirm(code, kind, firm.consent[kind].version);
    setBusy(false);
    if (r.ok === false) { setFormError(linkErrorText(r.error)); return; }
    setOpen(false);
    toast({
      title: hi ? 'Firm जुड़ गई' : 'Firm linked',
      description: hi ? `${r.firmName} अब इस समिति को खोल सकती है। जब चाहें यहीं से हटा सकते हैं।` : `${r.firmName} can now open this society. You can remove it here at any time.`,
    });
    void load();
  };

  const remove = async (l: SocietyFirmLink) => {
    const yes = await confirmAction(hi
      ? `"${l.firmName}" को हटाएँ? उसकी पहुँच इसी समय बंद हो जाएगी। उसका किया काम और सारा डेटा आपके पास रहेगा।`
      : `Remove "${l.firmName}"? Its access ends right away. The work it did and all data stay with you.`);
    if (!yes) return;
    setBusy(true);
    const r = await removeFirm(l.id);
    setBusy(false);
    if (r.ok === false) toast({ title: hi ? 'Firm नहीं हटी' : 'Firm was not removed', description: linkErrorText(r.error), variant: 'destructive', duration: 10000 });
    else toast({ title: hi ? 'Firm हटा दी गई' : 'Firm removed', description: hi ? `${r.firmName} अब इस समिति को नहीं खोल सकती।` : `${r.firmName} can no longer open this society.` });
    void load();
  };

  // Nothing to say: no card. A failure IS shown — a society must know when it cannot see who has access.
  if (!data && !failed) return null;
  if (data && !failed && !data.accessOn && data.links.length === 0) return null;
  const consent = firm && kind ? firm.consent[kind] : null;

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-base">
          <Briefcase className="h-4 w-4" /> {hi ? 'जुड़ी हुई firm' : 'Linked firms'}
          {data?.canChange && data.accessOn && <Button size="sm" variant="outline" className="ml-auto" onClick={start}>{hi ? 'Firm जोड़ें' : 'Link a firm'}</Button>}
        </CardTitle>
        <p className="text-xs text-muted-foreground">
          {hi ? 'CA, बाहरी accountant या advocate की firm, जो अपने login से इस समिति में काम करती है।' : 'A CA, outside accountant or advocate firm that works in this society with its own login.'}
        </p>
      </CardHeader>
      <CardContent className="space-y-2">
        {failed && (
          <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-destructive">
            <span>{hi ? 'जुड़ी हुई firm की सूची नहीं आई।' : 'The list of linked firms did not load.'}</span>
            <Button size="sm" variant="outline" onClick={() => void load()}>{hi ? 'दोबारा कोशिश करें' : 'Try again'}</Button>
          </div>
        )}
        {data && data.links.length === 0 && <p className="text-sm text-muted-foreground">{hi ? 'अभी कोई firm जुड़ी नहीं है।' : 'No firm is linked yet.'}</p>}
        {data?.links.map((l) => (
          <div key={l.id} className="flex flex-wrap items-center gap-3 rounded-md border p-3">
            <div className="min-w-0 flex-1">
              <p className="font-medium">{l.firmName} <span className="text-xs font-normal text-muted-foreground">({firmKindLabel(l.firmKind)})</span></p>
              <p className="text-xs text-muted-foreground">{linkKindLabel(l.kind)}</p>
              <p className="text-xs text-muted-foreground">
                {hi ? 'अनुमति' : 'Approved by'}: {l.approvedBy ?? '—'}, {fmtDateTime(l.approvedAt)}
                {l.endedAt && <> · {hi ? 'हटाई' : 'Removed by'}: {l.endedBy ?? '—'}, {fmtDateTime(l.endedAt)}</>}
              </p>
            </div>
            {l.status === 'ended' && <Badge variant="secondary">{hi ? 'हटाई गई' : 'Removed'}</Badge>}
            {l.status === 'active' && !data.canChange && <Badge>{hi ? 'जुड़ी है' : 'Linked'}</Badge>}
            {l.status === 'active' && data.canChange && <Button size="sm" variant="destructive" disabled={busy} onClick={() => void remove(l)}>{hi ? 'हटाएँ' : 'Remove'}</Button>}
          </div>
        ))}
      </CardContent>

      <Dialog open={open} onOpenChange={(o) => { if (!busy) setOpen(o); }}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{hi ? 'Firm जोड़ें' : 'Link a firm'}</DialogTitle>
            <DialogDescription>{hi ? 'Firm से उसका code लें और यहाँ डालें।' : 'Get the code from the firm and enter it here.'}</DialogDescription>
          </DialogHeader>
          {formError && <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">{formError}</p>}
          {!firm ? (
            <form onSubmit={find} className="space-y-3">
              <Label htmlFor="firm-link-code">{hi ? 'Firm का code' : 'Firm code'}</Label>
              <Input id="firm-link-code" autoFocus autoComplete="off" className="font-mono uppercase" value={code} onChange={(e) => setCode(e.target.value.slice(0, 20))} />
              <Button type="submit" className="w-full" disabled={busy || code.trim().length < 5}>{hi ? 'आगे बढ़ें' : 'Continue'}</Button>
            </form>
          ) : (
            <div className="space-y-4">
              <div className="rounded-md border p-3">
                <p className="text-lg font-semibold">{firm.firmName}</p>
                <p className="text-sm text-muted-foreground">{firmKindLabel(firm.firmKind)}</p>
                <p className="mt-1 text-xs text-muted-foreground">{hi ? 'नाम जाँच लें। यह वही firm होनी चाहिए जिसे आप काम दे रहे हैं।' : 'Check the name. It must be the firm you are giving the work to.'}</p>
              </div>
              <fieldset className="space-y-2">
                <legend className="text-sm font-medium">{hi ? 'Firm क्या करेगी?' : 'What will the firm do?'}</legend>
                {(['write', 'audit'] as const).map((k) => (
                  <label key={k} className="flex cursor-pointer items-center gap-3 rounded-md border p-3 text-sm">
                    <input type="radio" name="firm-kind" checked={kind === k} onChange={() => { setKind(k); setAgreed(false); }} />
                    {linkKindLabel(k)}
                  </label>
                ))}
              </fieldset>
              {kind === 'audit' && firm.wroteBefore && (
                <p role="alert" className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
                  {hi ? 'यह firm पहले इसी समिति के खाते लिख चुकी है। जिन सालों के खाते इसने लिखे, उनका ऑडिट दूसरी firm से करवाएँ।' : 'This firm has written the books of this society before. For the years it wrote, have another firm do the audit.'}
                </p>
              )}
              {consent && (
                <label className="flex cursor-pointer items-start gap-3 rounded-md bg-muted p-3 text-sm">
                  <Checkbox checked={agreed} onCheckedChange={(c) => setAgreed(c === true)} className="mt-0.5" />
                  <span>{hi ? consent.hi : consent.en}</span>
                </label>
              )}
              <div className="flex justify-end gap-2">
                <Button variant="outline" disabled={busy} onClick={() => setOpen(false)}>{hi ? 'रद्द करें' : 'Cancel'}</Button>
                <Button disabled={busy || !kind || !agreed} onClick={() => void link()}>{hi ? 'Firm जोड़ें' : 'Link firm'}</Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </Card>
  );
}
