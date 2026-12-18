import { useState, useMemo, useEffect } from 'react';
import { useData } from '@/contexts/DataContext';
import { useAuth } from '@/contexts/AuthContext';
import { useLanguage } from '@/contexts/LanguageContext';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useToast } from '@/hooks/use-toast';
import { Plus, Download, Vote, Trophy, Users, FileSpreadsheet } from 'lucide-react';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import { downloadCSV, downloadExcelSingle } from '@/lib/exportUtils';
import { addHeader, addPageNumbers, addSignatureBlock, getSignatoryNames, pdfFileName } from '@/lib/pdf';
import { electionSelect, electionInsert, electionUpdate } from '@/lib/supabaseService';
import { voterRoll } from '@/lib/members/voters';
import { MemberPicker } from '@/components/MemberPicker';
import { candidateDisqualifications, electionResultIssues, electionStatusOn, hasElectionResult, electionOutcome, type ElectionStatus } from '@/lib/members/legal';
import { fmtDate, todayStr } from '@/lib/dateUtils';
import { ELECTION_EXPORT_COLUMNS, pick } from '@/lib/members/exportHeaders';

type PostType = 'president' | 'vice_president' | 'secretary' | 'treasurer' | 'director' | 'other';

interface Candidate {
  id: string;
  name: string;
  memberId?: string;
  votes: number;
  /** Re-audit leftovers: per-candidate outcome, stored in the candidates JSON (no new column). */
  elected?: boolean;
  tiedAtCutoff?: boolean;
}

interface Election {
  id: string;
  electionNo: string;
  title: string;
  post: PostType;
  electionDate: string;
  nominationDeadline: string;
  status: ElectionStatus;
  candidates: Candidate[];
  totalVoters: number;
  votesCast: number;
  winnerId?: string;
  remarks?: string;
  createdAt: string;
  createdBy: string;
}

const postLabel: Record<PostType, { hi: string; en: string }> = {
  president:       { hi: 'अध्यक्ष',          en: 'President' },
  vice_president:  { hi: 'उपाध्यक्ष',         en: 'Vice President' },
  secretary:       { hi: 'सचिव',              en: 'Secretary' },
  treasurer:       { hi: 'कोषाध्यक्ष',        en: 'Treasurer' },
  director:        { hi: 'संचालक',            en: 'Director' },
  other:           { hi: 'अन्य',              en: 'Other' },
};

const statusColor: Record<ElectionStatus, string> = {
  upcoming: 'bg-blue-100 text-blue-800',
  ongoing:  'bg-yellow-100 text-yellow-800',
  completed:'bg-green-100 text-green-800',
};

export default function ElectionModule() {
  const { members, society, loans, kccLoans } = useData();
  const { user } = useAuth();
  const { language } = useLanguage();
  const { toast } = useToast();
  const hi = language === 'hi';
  // Re-audit leftovers: no demo-society fallback — without the user's society nothing is loaded or saved.
  const societyId = user?.societyId || '';

  const [elections, setElections] = useState<Election[]>([]);
  const [showDialog, setShowDialog] = useState(false);
  const [showVoteDialog, setShowVoteDialog] = useState<Election | null>(null);
  const [form, setForm] = useState({ title: '', post: 'director' as PostType, electionDate: '', nominationDeadline: '', totalVoters: '', remarks: '' });
  const [candidates, setCandidates] = useState<{ name: string; memberId: string }[]>([{ name: '', memberId: '' }]);

  // Load from Supabase
  useEffect(() => {
    if (!societyId) return;
    electionSelect(societyId).then(({ data, error }) => {
      if (error) {
        toast({ title: hi ? 'चुनाव लोड नहीं हुए' : 'Elections could not be loaded', description: error, variant: 'destructive', duration: 10000 });
        return;
      }
      setElections((data as Election[]).map(e => ({ ...e, candidates: Array.isArray(e.candidates) ? e.candidates : [] })));
    });
  }, [societyId]); // eslint-disable-line react-hooks/exhaustive-deps -- hi/toast only word the error

  // Stage C: voters and candidates come from the SAME roll as the Voters List (voters.ts — approved, joined by the
  // election date, not ceased, not associate/nominal, not in default), as on the election date. r.27(a): a defaulter
  // cannot stand for the committee, so the candidate picker offers voters only.
  const rollDate = form.electionDate || todayStr();
  const roll = useMemo(() => voterRoll(members, loans, kccLoans, rollDate), [members, loans, kccLoans, rollDate]);
  const activeMembers = roll.voters;
  const candidateIssues = candidateDisqualifications(candidates.map(c => c.memberId).filter(id => id && id !== '__none__'), roll);
  const nextNo = () => `ELECT-${new Date().getFullYear()}-${String(elections.length + 1).padStart(3, '0')}`;

  const handleCreate = async () => {
    if (!societyId) {
      toast({ title: hi ? 'समिति नहीं मिली' : 'No society', description: hi ? 'दोबारा login करें — बिना समिति के चुनाव सेव नहीं होगा।' : 'Sign in again — an election is not saved without a society.', variant: 'destructive', duration: 10000 });
      return;
    }
    if (!form.title || !form.electionDate) {
      toast({ title: hi ? 'शीर्षक और चुनाव तिथि भरें' : 'Enter the title and election date', variant: 'destructive' });
      return;
    }
    // Stored for older readers only — the page computes the status from the date on every render.
    const status: ElectionStatus = electionStatusOn(form.electionDate, todayStr());
    const election: Election & { society_id: string } = {
      id: `elec_${crypto.randomUUID()}`,
      electionNo: nextNo(),
      title: form.title,
      post: form.post,
      electionDate: form.electionDate,
      nominationDeadline: form.nominationDeadline,
      status,
      candidates: candidates.filter(c => c.name.trim()).map((c, i) => ({ id: `c_${i}`, name: c.name, memberId: c.memberId, votes: 0 })),
      totalVoters: parseInt(form.totalVoters) || roll.voters.length,
      votesCast: 0,
      remarks: form.remarks,
      createdAt: new Date().toISOString(),
      createdBy: user?.name || '',
      society_id: societyId,
    };

    const { error } = await electionInsert(election);
    if (error) {
      toast({ title: hi ? 'चुनाव सेव नहीं हुआ' : 'Save failed', description: error, variant: 'destructive', duration: 10000 }); return;
    }
    setElections(prev => [election, ...prev]);
    setShowDialog(false);
    setForm({ title: '', post: 'director', electionDate: '', nominationDeadline: '', totalVoters: '', remarks: '' });
    setCandidates([{ name: '', memberId: '' }]);
    toast({ title: hi ? 'चुनाव दर्ज किया गया' : 'Election created' });
  };

  const handleSaveVotes = async (electionId: string, updatedCandidates: Candidate[], votesCast: number, seats: number) => {
    if (!societyId) return;
    // Stage C + leftovers: the top `seats` are elected; a tie at the cut-off names nobody for those seats — it is
    // decided under the bye-laws / election rules. winnerId keeps the top winner for older readers.
    const outcome = electionOutcome(updatedCandidates, seats);
    const marked = updatedCandidates.map(c => ({ ...c, elected: outcome.winnerIds.includes(c.id), tiedAtCutoff: outcome.tiedIds.includes(c.id) }));
    const updates = { candidates: marked, votesCast, status: 'completed' as ElectionStatus, winnerId: outcome.winnerIds[0] ?? null };

    const { error } = await electionUpdate(electionId, updates);
    if (error) {
      toast({ title: hi ? 'परिणाम सेव नहीं हुआ' : 'Save failed', description: error, variant: 'destructive', duration: 10000 }); return;
    }
    setElections(prev => prev.map(e => e.id !== electionId ? e : { ...e, ...updates }));
    setShowVoteDialog(null);
    toast({ title: hi ? 'परिणाम दर्ज किया गया' : 'Results recorded' });
  };

  // Leftovers: the status follows the date (and a recorded result), never the value frozen at creation.
  const today = todayStr();
  const rows = useMemo(() => elections.map(e => ({ ...e, status: electionStatusOn(e.electionDate, today, hasElectionResult(e)) })), [elections, today]);
  const statusText = (s: ElectionStatus, inHindi: boolean) =>
    s === 'upcoming' ? (inHindi ? 'आगामी' : 'Upcoming') : s === 'ongoing' ? (inHindi ? 'जारी' : 'Ongoing') : (inHindi ? 'पूर्ण' : 'Completed');
  const winnerText = (e: Election, inHindi: boolean) => {
    const w = winnersOf(e);
    const tied = e.candidates.filter(c => c.tiedAtCutoff).map(c => c.name);
    const parts = [w.map(c => c.name).join(', ')].filter(Boolean);
    if (tied.length) parts.push(inHindi ? `बराबरी: ${tied.join(', ')}` : `Tie: ${tied.join(', ')}`);
    return parts.join(' · ') || '—';
  };

  const csvHeaders = pick(ELECTION_EXPORT_COLUMNS, hi);
  const getCsvRows = () =>
    rows.map(e => [e.electionNo, e.title, hi ? postLabel[e.post].hi : postLabel[e.post].en, fmtDate(e.electionDate), e.candidates.length, winnerText(e, hi), statusText(e.status, hi)]);

  const handleCSV = () => downloadCSV(csvHeaders, getCsvRows(), 'election-module');
  const handleExcel = () => downloadExcelSingle(csvHeaders, getCsvRows(), 'election-module', 'Elections');

  const handlePDF = () => {
    const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
    const { startY, font } = addHeader(doc, 'Election Report', society, `Financial Year: ${society.financialYear}`, { reportCode: 'ELC' });
    // PDF headers stay English: the PDF font (helvetica) has no Devanagari.
    autoTable(doc, {
      startY,
      head: [pick(ELECTION_EXPORT_COLUMNS, false)],
      body: rows.map(e => [e.electionNo, e.title, postLabel[e.post].en, fmtDate(e.electionDate), e.candidates.length, winnerText(e, false), statusText(e.status, false)]),
      styles: { fontSize: 8 },
      headStyles: { fillColor: [52, 73, 94] },
    });
    const sigY = (doc as jsPDF & { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 10;
    const sig = getSignatoryNames(society);
    addSignatureBlock(doc, font, ['Secretary', 'Election Officer', 'President'], sigY, undefined,
      [sig.secretary, '', sig.president]);

    addPageNumbers(doc, font, society?.name);
    doc.save(pdfFileName('ElectionReport', society));
  };

  const upcoming = rows.filter(e => e.status === 'upcoming');
  const ongoing = rows.filter(e => e.status === 'ongoing');
  const completed = rows.filter(e => e.status === 'completed');

  return (
    <div className="p-6 space-y-6">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-2xl font-bold">{hi ? 'सहकारी चुनाव मॉड्यूल' : 'Cooperative Election Module'}</h1>
          <p className="text-muted-foreground text-sm">{hi ? 'बोर्ड चुनाव, मतदान और परिणाम प्रबंधन' : 'Board elections, voting and result management'}</p>
        </div>
        <div className="flex gap-2 flex-wrap">
          <Button variant="outline" onClick={handlePDF}><Download className="h-4 w-4 mr-2" />PDF</Button>
          <Button variant="outline" onClick={handleCSV}><FileSpreadsheet className="h-4 w-4 mr-2" />CSV</Button>
          <Button variant="outline" onClick={handleExcel}><FileSpreadsheet className="h-4 w-4 mr-2" />Excel</Button>
          {user?.role === 'admin' && (
            <Button onClick={() => setShowDialog(true)}><Plus className="h-4 w-4 mr-2" />{hi ? 'नया चुनाव' : 'New Election'}</Button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <Card><CardContent className="pt-4"><p className="text-xs text-muted-foreground">{hi ? 'आगामी' : 'Upcoming'}</p><p className="font-bold text-lg text-blue-700">{upcoming.length}</p></CardContent></Card>
        <Card><CardContent className="pt-4"><p className="text-xs text-muted-foreground">{hi ? 'जारी' : 'Ongoing'}</p><p className="font-bold text-lg text-yellow-700">{ongoing.length}</p></CardContent></Card>
        <Card><CardContent className="pt-4"><p className="text-xs text-muted-foreground">{hi ? 'पूर्ण' : 'Completed'}</p><p className="font-bold text-lg text-green-700">{completed.length}</p></CardContent></Card>
      </div>

      <Tabs defaultValue="all">
        <TabsList>
          <TabsTrigger value="upcoming">{hi ? 'आगामी' : 'Upcoming'}</TabsTrigger>
          <TabsTrigger value="ongoing">{hi ? 'जारी' : 'Ongoing'}</TabsTrigger>
          <TabsTrigger value="completed">{hi ? 'पूर्ण' : 'Completed'}</TabsTrigger>
          <TabsTrigger value="all">{hi ? 'सभी' : 'All'}</TabsTrigger>
        </TabsList>
        {(['upcoming', 'ongoing', 'completed', 'all'] as const).map(tab => {
          const data = tab === 'all' ? rows : rows.filter(e => e.status === tab);
          return (
            <TabsContent key={tab} value={tab}>
              <Card><CardContent className="p-0">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{hi ? 'सं.' : 'No.'}</TableHead>
                      <TableHead>{hi ? 'चुनाव' : 'Election'}</TableHead>
                      <TableHead>{hi ? 'पद' : 'Post'}</TableHead>
                      <TableHead>{hi ? 'तिथि' : 'Date'}</TableHead>
                      <TableHead className="text-center">{hi ? 'उम्मीदवार' : 'Candidates'}</TableHead>
                      <TableHead>{hi ? 'विजेता' : 'Winner'}</TableHead>
                      <TableHead>{hi ? 'स्थिति' : 'Status'}</TableHead>
                      <TableHead />
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.length === 0 ? (
                      <TableRow><TableCell colSpan={8} className="text-center text-muted-foreground py-8">
                        <Vote className="h-8 w-8 mx-auto mb-2 opacity-30" />
                        {hi ? 'कोई चुनाव नहीं' : 'No elections'}
                      </TableCell></TableRow>
                    ) : data.map(e => {
                      const winners = winnersOf(e);
                      const tied = e.candidates.filter(c => c.tiedAtCutoff);
                      const resultDone = hasElectionResult(e);
                      return (
                        <TableRow key={e.id}>
                          <TableCell className="font-mono text-xs">{e.electionNo}</TableCell>
                          <TableCell className="font-medium">{e.title}</TableCell>
                          <TableCell>{hi ? postLabel[e.post].hi : postLabel[e.post].en}</TableCell>
                          <TableCell>{fmtDate(e.electionDate)}</TableCell>
                          <TableCell className="text-center">{e.candidates.length}</TableCell>
                          <TableCell>
                            {winners.length ? <span className="flex items-center gap-1 text-green-700"><Trophy className="h-3 w-3" />{winners.map(c => c.name).join(', ')}</span> : (!tied.length && '—')}
                            {tied.length > 0 && (
                              <span className="block text-[11px] text-amber-700">{hi ? `बराबरी (तय नहीं): ${tied.map(c => c.name).join(', ')}` : `Tie (not decided): ${tied.map(c => c.name).join(', ')}`}</span>
                            )}
                          </TableCell>
                          <TableCell>
                            <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${statusColor[e.status]}`}>
                              {statusText(e.status, hi)}
                            </span>
                            {e.status === 'completed' && !resultDone && <span className="block text-[11px] text-amber-700">{hi ? 'परिणाम बाकी' : 'Result pending'}</span>}
                          </TableCell>
                          <TableCell>
                            {!resultDone && user?.role === 'admin' && (
                              <Button size="sm" variant="outline" onClick={() => setShowVoteDialog(e)}>
                                {hi ? 'परिणाम' : 'Results'}
                              </Button>
                            )}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </CardContent></Card>
            </TabsContent>
          );
        })}
      </Tabs>

      {/* Create Election Dialog */}
      <Dialog open={showDialog} onOpenChange={setShowDialog}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader><DialogTitle>{hi ? 'नया चुनाव' : 'New Election'}</DialogTitle></DialogHeader>
          <div className="space-y-4">
            <div><Label>{hi ? 'शीर्षक' : 'Election Title'} *</Label>
              <Input value={form.title} onChange={e => setForm(p => ({ ...p, title: e.target.value }))} placeholder={hi ? 'जैसे: बोर्ड चुनाव 2025' : 'e.g. Board Election 2025'} /></div>
            <div className="grid grid-cols-2 gap-3">
              <div><Label>{hi ? 'पद' : 'Post'}</Label>
                <Select value={form.post} onValueChange={v => setForm(p => ({ ...p, post: v as PostType }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {Object.entries(postLabel).map(([k, v]) => <SelectItem key={k} value={k}>{hi ? v.hi : v.en}</SelectItem>)}
                  </SelectContent>
                </Select></div>
              <div><Label>{hi ? 'चुनाव तिथि' : 'Election Date'} *</Label>
                <Input type="date" value={form.electionDate} onChange={e => setForm(p => ({ ...p, electionDate: e.target.value }))} /></div>
              <div><Label>{hi ? 'नामांकन अंतिम तिथि' : 'Nomination Deadline'}</Label>
                <Input type="date" value={form.nominationDeadline} onChange={e => setForm(p => ({ ...p, nominationDeadline: e.target.value }))} /></div>
              <div><Label>{hi ? 'कुल मतदाता' : 'Total Voters'}</Label>
                <Input type="number" value={form.totalVoters} onChange={e => setForm(p => ({ ...p, totalVoters: e.target.value }))} placeholder={String(roll.voters.length)} />
                <p className="mt-0.5 text-[11px] text-muted-foreground">{hi ? `मतदाता सूची (${rollDate.split('-').reverse().join('/')}): ${roll.voters.length} पात्र, ${roll.excluded.length} बाहर` : `Voters roll (${rollDate}): ${roll.voters.length} eligible, ${roll.excluded.length} excluded`}</p></div>
            </div>
            <div>
              <Label className="mb-2 block">{hi ? 'उम्मीदवार' : 'Candidates'}</Label>
              {candidates.map((c, i) => (
                <div key={i} className="flex gap-2 mb-2">
                  <Input placeholder={hi ? 'नाम' : 'Name'} value={c.name} onChange={e => { const u = [...candidates]; u[i].name = e.target.value; setCandidates(u); }} />
                  {/* Stage D: searchable over the voters roll (a plain dropdown of every member could not be searched). */}
                  <div className="w-48 shrink-0">
                    <MemberPicker value={c.memberId === '__none__' ? '' : c.memberId} options={activeMembers} noneLabel={hi ? 'सदस्य चुनें' : 'Pick member'} triggerClassName="h-10"
                      onChange={v => { const u = [...candidates]; u[i] = { ...u[i], memberId: v }; const m = activeMembers.find(x => x.id === v); if (m) u[i].name = m.name; setCandidates(u); }} />
                  </div>
                  {candidates.length > 1 && <Button size="sm" variant="ghost" onClick={() => setCandidates(candidates.filter((_, j) => j !== i))}>✕</Button>}
                </div>
              ))}
              {candidateIssues.map(ci => (
                <p key={ci.id} className="mb-2 rounded-md border border-amber-300 bg-amber-50 px-2 py-1.5 text-[11px] text-amber-900">⚠ {ci.name}: {ci.reason}</p>
              ))}
              <p className="mb-2 text-[11px] text-muted-foreground">{hi
                ? 'सूची में केवल पात्र मतदाता हैं (नियम 27(a): बक़ायेदार उम्मीदवार नहीं हो सकता)। नियम 27 की बाकी शर्तें — ठेके में हित, समान व्यापार, सज़ा, D-श्रेणी समिति, वेतनभोगी कर्मचारी — नामांकन जाँच में हाथ से देखें।'
                : 'Only eligible voters are listed (r.27(a): a defaulter cannot stand). Check the rest of r.27 — contract interest, same trade, conviction, D-class society, paid employee — at scrutiny.'}</p>
              <Button size="sm" variant="outline" onClick={() => setCandidates([...candidates, { name: '', memberId: '' }])}>
                <Plus className="h-3 w-3 mr-1" />{hi ? 'उम्मीदवार जोड़ें' : 'Add Candidate'}
              </Button>
            </div>
            <div><Label>{hi ? 'टिप्पणी' : 'Remarks'}</Label>
              <Input value={form.remarks} onChange={e => setForm(p => ({ ...p, remarks: e.target.value }))} /></div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setShowDialog(false)}>{hi ? 'रद्द' : 'Cancel'}</Button>
              <Button onClick={handleCreate}>{hi ? 'सहेजें' : 'Save'}</Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Vote Entry Dialog */}
      {showVoteDialog && (
        <VoteEntryDialog election={showVoteDialog} hi={hi} onSave={handleSaveVotes} onClose={() => setShowVoteDialog(null)} />
      )}
    </div>
  );
}

/** Elected candidates: the per-candidate flags, or (rows saved before them) the single winnerId. */
function winnersOf(e: Election): Candidate[] {
  if (e.candidates.some(c => c.elected !== undefined)) return e.candidates.filter(c => c.elected);
  const w = e.winnerId ? e.candidates.find(c => c.id === e.winnerId) : undefined;
  return w ? [w] : [];
}

function VoteEntryDialog({ election, hi, onSave, onClose }: {
  election: Election; hi: boolean;
  onSave: (id: string, candidates: Candidate[], votesCast: number, seats: number) => void;
  onClose: () => void;
}) {
  const [candidates, setCandidates] = useState<Candidate[]>(election.candidates.map(c => ({ ...c })));
  const [votesCast, setVotesCast] = useState(String(election.votesCast || ''));
  // Leftovers: a director election may fill more than one seat — the top N are elected.
  const multiSeat = election.post === 'director';
  const [seatsText, setSeatsText] = useState(String(Math.max(1, winnersOf(election).length)));
  const seats = multiSeat ? Math.max(1, Math.min(candidates.length || 1, parseInt(seatsText) || 1)) : 1;
  const totalVotes = candidates.reduce((s, c) => s + c.votes, 0);
  const issues = electionResultIssues(candidates.map(c => c.votes), parseInt(votesCast) || totalVotes, election.totalVoters || 0, seats);

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle>{hi ? 'परिणाम दर्ज करें' : 'Enter Results'} — {election.title}</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div><Label>{hi ? 'कुल मत डाले गए' : 'Total Votes Cast'}</Label>
            <Input type="number" value={votesCast} onChange={e => setVotesCast(e.target.value)} /></div>
          {multiSeat && (
            <div><Label>{hi ? 'सीटें (कितने संचालक चुने जाने हैं)' : 'Seats (directors to be elected)'}</Label>
              <Input type="number" min="1" value={seatsText} onChange={e => setSeatsText(e.target.value)} />
              <p className="mt-0.5 text-[11px] text-muted-foreground">{hi ? `सबसे ज़्यादा मत वाले ${seats} उम्मीदवार विजेता माने जाएँगे।` : `The top ${seats} by votes are elected.`}</p></div>
          )}
          <p className="text-sm font-medium">{hi ? 'उम्मीदवार-वार मत' : 'Candidate-wise Votes'}</p>
          {candidates.map((c, i) => (
            <div key={c.id} className="flex items-center gap-3">
              <span className="flex-1 text-sm">{c.name}</span>
              <Input type="number" min="0" className="w-24 text-right" value={c.votes}
                onChange={e => { const u = [...candidates]; u[i].votes = parseInt(e.target.value) || 0; setCandidates(u); }} />
            </div>
          ))}
          <p className="text-xs text-muted-foreground">{hi ? 'कुल:' : 'Total:'} {totalVotes}</p>
          {issues.map(w => <p key={w} className="rounded-md border border-amber-300 bg-amber-50 px-2 py-1.5 text-[11px] text-amber-900">⚠ {w}</p>)}
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={onClose}>{hi ? 'रद्द' : 'Cancel'}</Button>
            <Button onClick={() => onSave(election.id, candidates, parseInt(votesCast) || totalVotes, seats)}>
              {hi ? 'परिणाम सहेजें' : 'Save Results'}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
