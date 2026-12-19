/**
 * /firm, "my societies" (migration 214): what each linked society needs today. The server sends counts and dates only, the
 * society longest without an entry first.
 */
import React, { useState } from 'react';
import { Building2 } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { useLanguage } from '@/contexts/LanguageContext';
import { fmtDate } from '@/lib/dateUtils';
import { planLine, type SocietySummary } from '@/lib/firm/overview';

export const FirmSocieties: React.FC<{ societies: SocietySummary[]; openId: string | null; busy: boolean; onOpen: (s: SocietySummary) => void }> = ({ societies, openId, busy, onOpen }) => {
  const { language } = useLanguage();
  const L = (hi: string, en: string) => (language === 'hi' ? hi : en);
  const [find, setFind] = useState('');
  const shown = societies.filter((s) => s.name.toLowerCase().includes(find.trim().toLowerCase()));

  return (
    <div className="space-y-3">
      {societies.length > 5 && <Input type="search" aria-label={L('समिति खोजें', 'Find a society')} placeholder={L('समिति खोजें', 'Find a society')} value={find} onChange={(e) => setFind(e.target.value)} />}
      {shown.length === 0 && <p className="text-sm text-muted-foreground">{L('इस नाम की कोई समिति नहीं मिली।', 'No society with this name.')}</p>}
      {shown.map((s) => {
        const plan = planLine(s.plan, s.planStatus, s.planEnd);
        const facts: [string, string, boolean][] = [
          [L('आख़िरी एंट्री', 'Last entry'), s.lastEntry ? fmtDate(s.lastEntry) : L('कोई नहीं', 'None'), !s.lastEntry],
          [L('इस महीने के वाउचर', 'Vouchers this month'), String(s.monthEntries), false],
          [L('रुकी मंज़ूरी', 'Waiting for approval'), String(s.pending), s.pending > 0],
          [L('खुली आपत्तियाँ', 'Open objections'), String(s.objections), s.objections > 0],
        ];
        return (
          <button key={s.societyId} type="button" disabled={busy} onClick={() => onOpen(s)} className="block w-full space-y-3 rounded-md border p-3 text-left hover:bg-muted disabled:opacity-60">
            <span className="flex items-start gap-3">
              <Building2 className="mt-0.5 h-5 w-5 shrink-0 text-primary" />
              <span className="min-w-0 flex-1">
                <span className="block break-words font-medium">{s.name}</span>
                <span className="block text-xs text-muted-foreground">
                  {s.role === 'viewer' ? L('अभी सिर्फ़ देख सकते हैं', 'View only for now') : s.kind === 'write' ? L('लेखन: एंट्री और रिपोर्ट', 'Writing: entries and reports') : L('ऑडिट: देखना और आपत्ति', 'Audit: view and objections')}
                  {plan && <> · <span className={plan.warn ? 'font-medium text-destructive' : ''}>{plan.text}</span></>}
                </span>
              </span>
              {openId === s.societyId && <span className="shrink-0 text-xs font-medium text-primary">{L('अभी खुली है', 'Open now')}</span>}
            </span>
            <span className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-4">
              {facts.map(([label, value, mark]) => (
                <span key={label}>
                  <span className="block text-xs text-muted-foreground">{label}</span>
                  <span className={`block tabular-nums ${mark ? 'font-semibold text-destructive' : 'font-medium'}`}>{value}</span>
                </span>
              ))}
            </span>
          </button>
        );
      })}
    </div>
  );
};
