# Firm Workspace: चालू करने और firm जोड़ने के कदम (चरण 1)

इस चरण में firm को समिति से सिर्फ़ हम SQL Editor से जोड़ते हैं। `<...>` वाली जगह असली जानकारी भरें।

## एक बार: चालू करना
1. **Merge से पहले:** SQL Editor में `supabase/migrations/211_firm_workspace.sql` पूरा चलाएँ। आख़िर में यह दिखना चाहिए: `firm_tables 6, switch_on false, unguarded 0, both_sides 0, migration 1`।
   - "lock timeout" आए तो कुछ नहीं बदला है। एक मिनट बाद दोबारा चलाएँ।
   - इसके बाद किसी समिति के login से app खोलकर देखें कि सब पहले जैसा है।
2. **PR merge करें** और site के deploy होने तक रुकें।
3. **Edge Functions deploy करें** (9): `pay-post`, `pay-pay`, `pay-run`, `pay-rollback`, `pay-transition`, `pay-employee`, `create-order`, `member-portal-admin`, `ai-ask`। हर function के लिए वही command और flag लें जो पहले लेते आए हैं।
4. Schema snapshot और DB types ताज़ा करें (यह Claude से करवाएँ)।

Firm की पहुँच अब भी **बंद** है।

## हर firm के लिए
1. Supabase → Authentication → Users → **Add user**: firm के मालिक का ईमेल और एक अस्थायी password, "Auto Confirm User" चालू। यह ईमेल किसी समिति के login में नहीं होना चाहिए।
2. Firm बनाएँ। जवाब में firm का code मिलेगा, उसे लिख लें:
   ```sql
   select public.firm_admin_create('<firm का नाम>', 'ca', '<ईमेल>', '<मालिक का नाम>', '<घोषणा: सरकारी कर्मचारी नहीं>');
   ```
   प्रकार: `accountant`, `ca`, `advocate` या `other`।
3. समिति जोड़ें, समिति की लिखित मंज़ूरी के बाद ही। `write` = लेखन, `audit` = ऑडिट:
   ```sql
   select id, name from public.societies where name ilike '%<समिति का नाम>%';
   select public.firm_admin_link('<firm code>', '<समिति की id>', 'write', '<समिति में किसने मंज़ूरी दी>', 'v1');
   ```
4. Firm के staff के लिए (पहले कदम 1 से उसका login बनाएँ):
   ```sql
   select public.firm_admin_add_user('<firm code>', '<staff का ईमेल>', '<नाम>');
   select public.firm_admin_staff_access('<staff का ईमेल>', '<समिति की id>', true);
   ```

## चालू और बंद
```sql
select public.firm_access_set(true, 'pilot शुरू');        -- सब firm की पहुँच चालू
select public.firm_access_set(false, '<कारण>');           -- सब firm की पहुँच तुरंत बंद
select public.firm_admin_unlink('<firm code>', '<समिति की id>', '<किसने कहा>', '<कारण>');   -- एक समिति से firm हटाना
```

## पहली बार चालू करने के बाद जाँचें (practice समिति पर)
1. Firm के login से 2FA लगाएँ, समिति खोलें, एक वाउचर बनाएँ।
2. एक वाउचर में बिल की फ़ोटो जोड़ें और खोलें। **यह असली storage पर अभी नहीं जाँचा गया है।** न खुले तो बताएँ; इसमें डेटा लीक नहीं होता।
3. दूसरे tab में दूसरी समिति खोलें। पहले tab पर "दूसरे tab में दूसरी समिति खुली है" दिखना चाहिए।

## पूरा वापस लेना
`supabase/migrations/211_firm_workspace_down.sql`। इससे firm, उनके user और जुड़ाव का रिकॉर्ड मिट जाता है, इसलिए पहले सिर्फ़ `firm_access_set(false, ...)` से काम चलाएँ।
