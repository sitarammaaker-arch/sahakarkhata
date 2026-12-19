# Firm Workspace: चालू करने और firm जोड़ने के कदम (चरण 1 से 3)

चरण 2 से समिति का Admin खुद firm जोड़ता और हटाता है, और firm नई समिति बना सकती है। `<...>` वाली जगह असली जानकारी भरें।

## एक बार: चरण 2 चालू करना
1. **Merge से पहले:** Supabase → SQL Editor में `supabase/migrations/212_firm_links_and_invites.sql` पूरा चलाएँ। आख़िर में यह दिखना चाहिए: `new_tables 4, consent_texts 2, links_without_record 0, setup_links 0, switch_on false, migration 1`।
   - "lock timeout" आए तो कुछ नहीं बदला है। एक मिनट बाद दोबारा चलाएँ।
   - इसके बाद किसी समिति के login से app खोलकर एक वाउचर देखें कि सब पहले जैसा है।
2. Schema snapshot और DB types ताज़ा करें (यह Claude से करवाएँ)। ये उसी PR में जाते हैं।
3. **PR merge करें** और site के deploy होने तक रुकें।
4. **Edge Function deploy करें** (1): `send-worker`। इसके बिना न्योते का ईमेल नहीं जाएगा। वही command और flag लें जो पहले लेते आए हैं।

Firm की पहुँच अब भी **बंद** है।

## एक बार: चरण 3 चालू करना
1. **Merge से पहले:** SQL Editor में `supabase/migrations/214_firm_staff_and_overview.sql` पूरा चलाएँ। आख़िर में यह दिखना चाहिए: `new_tables 2, new_functions 9, staff_invites 0, switch_on false, migration 1`।
2. Schema snapshot और DB types ताज़ा करें (यह Claude से करवाएँ)। ये उसी PR में जाते हैं।
3. **PR merge करें** और site के deploy होने तक रुकें।
4. **`send-worker` deploy करें।** इसके बिना staff के न्योते का ईमेल नहीं जाएगा।

चरण 1 में यही काम `211_firm_workspace.sql` और 9 Edge Functions से हुआ था (PR 972, 19-12-2026)।

## Pilot से पहले ज़रूरी
- **सहमति के शब्द** अभी `draft-1` हैं। CA/वकील से जँचवाएँ। बदले हुए शब्द ऐसे डालें (दोनों प्रकार के लिए, एक साथ):
  ```sql
  begin;
  update public.firm_consent_texts set is_current = false where is_current;
  insert into public.firm_consent_texts (version, kind, text_hi, text_en) values
    ('v1', 'write', '<लेखन के शब्द हिंदी में>', '<English>'),
    ('v1', 'audit', '<ऑडिट के शब्द हिंदी में>', '<English>');
  commit;
  ```
  पुराने रिकॉर्ड में पुराने शब्द ही रहेंगे।
- Pilot की शर्तों में लिखें: **firm पदाधिकारी की जगह अपना ईमेल नहीं देगी।** Software इसे नहीं पकड़ सकता।

## हर firm के लिए
1. Supabase → Authentication → Users → **Add user**: firm के मालिक का ईमेल और एक अस्थायी password, "Auto Confirm User" चालू। यह ईमेल किसी समिति के login में नहीं होना चाहिए।
2. Firm बनाएँ। जवाब में firm का code मिलेगा। मालिक को यह अपनी `/firm` स्क्रीन पर भी दिखेगा:
   ```sql
   select public.firm_admin_create('<firm का नाम>', 'ca', '<ईमेल>', '<मालिक का नाम>', '<घोषणा: सरकारी कर्मचारी नहीं>');
   ```
   प्रकार: `accountant`, `ca`, `advocate` या `other`।
3. Firm का staff मालिक खुद जोड़ता है: `/firm` → "Staff जोड़ें" (10 तक)। वही तय करता है कि कौन किस समिति में काम करे, और login बंद कर सकता है।
4. **मालिक का फ़ोन खो जाए और recovery कोड भी न हों:** staff का 2FA मालिक खोलता है, मालिक का सिर्फ़ हम। पहले फ़ोन पर बात करके पहचान पक्की करें, फिर:
   ```sql
   begin;
   update public.firm_users set mfa_enabled = false, mfa_reset_at = now() where email = '<मालिक का ईमेल>' and role = 'owner';
   delete from public.user_mfa where email = '<मालिक का ईमेल>';
   delete from public.user_mfa_recovery where email = '<मालिक का ईमेल>';
   delete from public.mfa_verified_sessions where email = '<मालिक का ईमेल>';
   commit;
   ```
   फिर मालिक logout करके password से login करे और नए फ़ोन पर 2FA लगाए।

Firm के मालिक ने staff के साथ क्या किया, यह देखना:
```sql
select g.at, g.by_email, g.action, g.target, g.detail from public.firm_log g join public.firms f on f.id = g.firm_id where f.code = '<firm code>' order by g.id desc;
```

## समिति और firm को जोड़ना
- **समिति पहले से है:** firm अपना code समिति के Admin को देती है। Admin: सेटिंग्स → उपयोगकर्ता प्रबंधन → "Firm जोड़ें"।
- **नई समिति:** firm का मालिक `/firm` पर "नई समिति बनाएँ" दबाता है। न्योता पदाधिकारी के ईमेल पर जाता है (7 दिन चलता है)। 30 दिन तक firm एंट्री और opening balance भर सकती है, फिर सिर्फ़ देख सकती है।
- हम SQL से भी जोड़ सकते हैं, पर सिर्फ़ तब जब समिति का Admin खुद न कर पाए और लिखित मंज़ूरी हो:
   ```sql
   select id, name from public.societies where name ilike '%<समिति का नाम>%';
   select public.firm_admin_link('<firm code>', '<समिति की id>', 'write', '<समिति में किसने मंज़ूरी दी>', 'draft-1');
   ```

## चालू और बंद
```sql
select public.firm_access_set(true, 'pilot शुरू');        -- सब firm की पहुँच चालू
select public.firm_access_set(false, '<कारण>');           -- सब firm की पहुँच तुरंत बंद
select public.firm_admin_unlink('<firm code>', '<समिति की id>', '<किसने कहा>', '<कारण>');   -- एक समिति से firm हटाना
```
Switch बंद हो तब भी समिति का Admin firm को हटा सकता है।

## सहमति का रिकॉर्ड देखना
```sql
select at, action, kind, version, by_name, by_email, firm_name, reason from public.firm_consents where society_id = '<समिति की id>' order by id;
```
`setup` = firm ने समिति बनाई, `granted` = समिति ने अनुमति दी, `declined` = न्योते पर मना किया, `ended` = हटाई।

## पहली बार चालू करने के बाद जाँचें (practice समिति पर)
1. Practice समिति के Admin से firm जोड़ें, firm के login से समिति खोलें, एक वाउचर बनाएँ। Delete के बटन नहीं दिखने चाहिए।
2. Admin से firm हटाएँ। Firm की खुली स्क्रीन पर अगले काम में "इस समिति में आपकी पहुँच बंद है" आना चाहिए।
3. `/firm` से एक practice समिति बनाएँ और न्योता **अपने किसी दूसरे ईमेल** पर भेजें। ईमेल आना चाहिए और उसके link से Admin बनना चाहिए। **असली ईमेल भेजना अभी नहीं जाँचा गया है।**
4. एक वाउचर में बिल की फ़ोटो जोड़ें और खोलें।
5. दूसरे tab में दूसरी समिति खोलें। पहले tab पर "दूसरे tab में दूसरी समिति खुली है" दिखना चाहिए।
6. जाँच के बाद switch बंद करें।

## वापस लेना
पहले सिर्फ़ `firm_access_set(false, ...)` से काम चलाएँ। पूरा वापस लेना हो तो इसी क्रम में:
1. `supabase/migrations/214_firm_staff_and_overview_down.sql`: रुके न्योते और `firm_log` मिट जाते हैं। जुड़ चुके staff का login और समितियाँ बनी रहती हैं।
2. `supabase/migrations/212_firm_links_and_invites_down.sql`: सहमति का रिकॉर्ड मिट जाता है, इसलिए पहले `firm_consents` की copy रखें। जिन समितियों को पदाधिकारी ने स्वीकार नहीं किया, उनसे firm हट जाती है।
3. `supabase/migrations/211_firm_workspace_down.sql`: firm, उनके user और जुड़ाव भी मिट जाते हैं।
