/**
 * The advance a party already holds, offered while its bill is being made (बिक्री / खरीद form). On a credit bill: how
 * much of it to use, suggested in full and open to change. On a cash / bank bill: a notice, because that mode records
 * new money. The bill is saved first; only then is the advance set against it (applyAdvance), so a refusal there can
 * never cost the bill.
 */
import React from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import type { BillAdvanceOffer, BillSide } from '@/lib/advances';

const money = (n: number) => '₹' + n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

interface Props {
  side: BillSide;
  offer: BillAdvanceOffer;
  billTotal: number;
  credit: boolean;
  /** What the user typed; null = take the suggestion. */
  text: string | null;
  onText: (v: string) => void;
  onUseCredit: () => void;
  hi: boolean;
}

const AdvanceOnBill: React.FC<Props> = ({ side, offer, billTotal, credit, text, onText, onUseCredit, hi }) => {
  if (!(offer.left > 0)) return null;
  const who = side === 'sale' ? (hi ? 'इस ग्राहक का' : 'This customer has') : (hi ? 'इस आपूर्तिकर्ता को दिया' : 'You have paid this supplier');
  return (
    <div className="rounded-md border border-primary/30 bg-primary/5 p-3 space-y-2 text-sm">
      <p>{hi ? <>{who} <strong className="tabular-nums">{money(offer.left)}</strong> अग्रिम उपलब्ध है।</> : <>{who} an advance of <strong className="tabular-nums">{money(offer.left)}</strong>.</>}</p>
      {credit ? (
        <>
          <div className="flex items-center justify-between gap-3">
            <Label htmlFor="bill-advance">{hi ? 'इस बिल में लगाएँ (₹)' : 'Use on this bill (₹)'}</Label>
            <Input id="bill-advance" type="number" inputMode="decimal" min={0} className="w-36 h-9 text-right" value={text ?? String(offer.amount)} onChange={e => onText(e.target.value)} />
          </div>
          {offer.error ? (
            <p role="alert" className="text-destructive">{offer.error === 'bill' ? (hi ? 'रकम बिल से ज़्यादा है।' : 'More than the bill.') : (hi ? 'रकम उपलब्ध अग्रिम से ज़्यादा है।' : 'More than the advance available.')}</p>
          ) : (
            <p className="text-xs text-muted-foreground">{hi ? `बिल में बकाया रहेगा: ${money(Math.max(0, Math.round((billTotal - offer.amount) * 100) / 100))}। बैंक में दोबारा एंट्री नहीं होगी। न लगाना हो तो 0 लिखें।` : `Still due on the bill: ${money(Math.max(0, Math.round((billTotal - offer.amount) * 100) / 100))}. Nothing is posted to the bank again. Enter 0 to leave it.`}</p>
          )}
        </>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-muted-foreground flex-1 min-w-[12rem]">{hi ? 'नकद/बैंक चुनने पर यह नया पैसा माना जाएगा और अग्रिम नहीं लगेगा।' : 'Cash / bank records new money; the advance is not used.'}</p>
          <Button type="button" size="sm" variant="outline" onClick={onUseCredit}>{hi ? 'अग्रिम से चुकाएँ' : 'Pay from the advance'}</Button>
        </div>
      )}
    </div>
  );
};

export default AdvanceOnBill;
