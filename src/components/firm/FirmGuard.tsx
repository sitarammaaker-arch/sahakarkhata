/**
 * Firm Workspace (migration 211): what a firm user sees when the server refuses this tab. Renders nothing for anyone else.
 *  - another society opened in another tab / access ended → the whole screen is covered: what is behind it is not the
 *    society the server would write to, so nothing may be read or typed there.
 *  - a delete or an opening balance → a toast; the page keeps working.
 * It also marks the page with data-firm, which hides the delete buttons (index.css). The server refuses them either way.
 */
import React, { useEffect, useLayoutEffect, useSyncExternalStore } from 'react';
import { AlertTriangle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { toast } from '@/hooks/use-toast';
import { useAuth } from '@/contexts/AuthContext';
import { useLanguage } from '@/contexts/LanguageContext';
import { getFirmBlock, setFirmRefusalHandler, subscribeFirmBlock } from '@/lib/firm/session';
import { firmClosedText, firmMessage } from '@/lib/firm/messages';

export const FirmGuard: React.FC = () => {
  const block = useSyncExternalStore(subscribeFirmBlock, getFirmBlock, getFirmBlock);
  const hi = useLanguage().language === 'hi';
  const isFirm = !!useAuth().user?.firm;
  useLayoutEffect(() => {
    document.documentElement.toggleAttribute('data-firm', isFirm);
    return () => document.documentElement.removeAttribute('data-firm');
  }, [isFirm]);
  useEffect(() => {
    setFirmRefusalHandler((code) => toast({ ...firmMessage(code), variant: 'destructive', duration: 10000 }));
    return () => setFirmRefusalHandler(null);
  }, []);
  if (!block) return null;
  const m = firmMessage(block);
  return (
    <div role="alertdialog" aria-modal="true" aria-labelledby="firm-block-title" aria-describedby="firm-block-text"
      className="fixed inset-0 z-[200] flex items-center justify-center bg-background p-6">
      <div className="w-full max-w-md space-y-4 rounded-lg border bg-card p-6 text-center shadow-lg">
        <AlertTriangle className="mx-auto h-10 w-10 text-destructive" />
        <h2 id="firm-block-title" className="text-lg font-bold">{m.title}</h2>
        <p id="firm-block-text" className="text-sm text-muted-foreground">{m.description}</p>
        <div className="flex flex-col gap-2">
          {block === 'firm_other_society_open' && (
            <Button autoFocus onClick={() => window.location.reload()}>{hi ? 'खुली हुई समिति यहाँ दिखाएँ' : 'Show the open society here'}</Button>
          )}
          <Button variant={block === 'firm_other_society_open' ? 'outline' : 'default'} onClick={() => window.location.assign('/firm')}>
            {hi ? 'समितियों की सूची पर जाएँ' : 'Go to the list of societies'}
          </Button>
        </div>
      </div>
    </div>
  );
};

/** Screens closed to firm logins in this version. */
export const isClosedToFirm = (pathname: string): boolean => /^\/payroll(\/|$)/.test(pathname);

export const FirmClosedNotice: React.FC = () => (
  <div className="mx-auto mt-10 max-w-md rounded-lg border bg-card p-6 text-center text-sm">{firmClosedText()}</div>
);
