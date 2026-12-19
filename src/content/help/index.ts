/**
 * Help Center — the DO layer (task-oriented "kaise kare" articles), distinct from
 * the /guide course (LEARN) and /blog (narrative). This is the first consumer of
 * the Knowledge Object model: each HelpTask is a typed KO with the standard envelope
 * (Constitution Art. VI / X) PLUS the two things that make this layer unique —
 *   1. a deep-link CTA into the exact app screen (Product-Led Growth loop), and
 *   2. a canonical-by-intent link DOWN to the in-depth guide chapter (Law L7),
 *      so the how-to stays short and never duplicates the guide.
 *
 * Slugs are English (per the project convention); titles/body are everyday Hinglish
 * (per the writing-style rule). Keep articles short (<= ~600 words, steps-first, L8).
 */
import { HELP_EXTRAS, HELP_UPDATED } from './extras';

export interface HelpFaq { q: string; a: string }
export interface HelpPrereq { label: string; slug?: string }
export interface HelpTrouble { problem: string; fix: string }

export interface HelpTask {
  /** English, stable URL slug → /help/<slug> */
  slug: string;
  /** <title> + og:title */
  metaTitle: string;
  /** meta description + og:description */
  metaDescription: string;
  /** category chip (Hindi) */
  category: string;
  /** on-page H1 (Hinglish) */
  title: string;
  /** the literal search query this answers (e.g. "member kaise jode") */
  intent: string;
  difficulty: 'beginner' | 'intermediate' | 'advanced';
  /** e.g. "3 मिनट" */
  estTime: string;
  /** 1–2 line atomic answer shown at top + used by AI engines (Art. VIII/IX) */
  tldr: string;
  prerequisites?: HelpPrereq[];
  /** numbered steps, each a short Hinglish line */
  steps: string[];
  commonMistakes?: string[];
  faqs?: HelpFaq[];
  /** PLG CTA: the exact app route to perform this task + button label */
  deepLink: { route: string; label: string };
  /** "पूरा समझें" → in-depth guide chapter slug (canonical-by-intent, L7) */
  guideSlug?: string;
  /** related help-task slugs */
  related?: string[];
  /** ISO date of the last real content change — drives the sitemap <lastmod> */
  updated?: string;
  /** "अगर दिक्कत आए" — real guards/messages the user may hit, with the fix */
  troubleshooting?: HelpTrouble[];
}

const BASE_TASKS: HelpTask[] = [
  {
    slug: 'add-member',
    metaTitle: 'सहकारी समिति में Member कैसे जोड़ें — स्टेप बाय स्टेप | SahakarLekha',
    metaDescription: 'नया सदस्य जोड़ना, शेयर पूँजी व प्रवेश शुल्क की एंट्री और अप्रूवल — 3 मिनट में। शेयर पूँजी का receipt voucher अपने-आप बनता है।',
    category: 'सदस्य व शेयर',
    title: 'Member कैसे जोड़ें',
    intent: 'member kaise jode',
    difficulty: 'beginner',
    estTime: '3 मिनट',
    tldr: 'Members पेज खोलें → "नया सदस्य" → नाम, सदस्य ID, शेयर पूँजी व प्रवेश शुल्क भरें → सेव करें। शेयर पूँजी का receipt voucher अपने-आप बन जाता है।',
    prerequisites: [{ label: 'समिति सेटअप एक बार पूरा कर लें', slug: undefined }],
    steps: [
      'बाईं ओर के मेन्यू से **Members (सदस्य)** पेज खोलें।',
      '**"नया सदस्य / Add Member"** बटन दबाएँ।',
      'सदस्य का नाम, अलग सदस्य ID, और जॉइनिंग तारीख भरें।',
      '**शेयर पूँजी** और (अगर लागू हो) **प्रवेश शुल्क** की राशि अलग-अलग भरें — दोनों एक नहीं हैं।',
      '**सेव** करें। शेयर पूँजी व प्रवेश शुल्क का receipt voucher अपने-आप बन जाता है, इसलिए अलग से voucher बनाने की ज़रूरत नहीं।',
      'अगर अप्रूवल ज़रूरी है तो सदस्य "pending" दिखेगा — अप्रूव करने पर ही उसके voucher बनते हैं।',
    ],
    commonMistakes: [
      'शेयर पूँजी और प्रवेश शुल्क को एक ही फ़ील्ड में जोड़ देना — इन्हें अलग रखें, वरना रिपोर्ट में हिसाब गड़बड़ होगा।',
      'सदस्य जोड़ने के बाद उसी का अलग से manual share-capital voucher भी बना देना — इससे डबल एंट्री हो जाती है। App खुद voucher बनाता है।',
    ],
    faqs: [
      { q: 'क्या शेयर पूँजी का voucher अलग से बनाना पड़ता है?', a: 'नहीं। सदस्य सेव करते ही (या अप्रूव करते ही) शेयर पूँजी और प्रवेश शुल्क का receipt voucher अपने-आप बन जाता है।' },
      { q: 'सदस्य ID क्या होनी चाहिए?', a: 'कोई भी यूनिक नंबर/कोड — पर हर सदस्य की अलग होनी चाहिए, वरना app डुप्लिकेट की चेतावनी देगा।' },
    ],
    deepLink: { route: '/members', label: 'SahakarLekha में अभी Member जोड़ें' },
    guideSlug: 'member-management',
    related: ['opening-balances', 'first-voucher'],
  },
  {
    slug: 'opening-balances',
    metaTitle: 'Opening Balance कैसे डालें — सहकारी समिति लेखांकन | SahakarLekha',
    metaDescription: 'पिछले साल के क्लोज़िंग बैलेंस इस साल के ओपनिंग बैलेंस में डालना — Dr=Cr मिलान सहित। "बैलेंस शीट क्यों नहीं मिल रही" की जड़ यहीं है।',
    category: 'शुरुआत',
    title: 'Opening Balance कैसे डालें',
    intent: 'opening balance kaise dale',
    difficulty: 'beginner',
    estTime: '5 मिनट',
    tldr: 'Society Setup → Opening Balances खोलें → हर खाते का पिछले साल का बंद बैलेंस उसके Dr/Cr साइड में भरें → कुल Dr = कुल Cr होना चाहिए → सेव करें।',
    prerequisites: [
      { label: 'Chart of Accounts (लेजर हेड) तैयार हों', slug: undefined },
      { label: 'पिछले साल की बैलेंस शीट सामने रखें', slug: undefined },
    ],
    steps: [
      '**Society Setup → Opening Balances** पेज खोलें।',
      'हर खाते के सामने उसका पिछले साल का **बंद (closing) बैलेंस** भरें।',
      'खाता संपत्ति/खर्च है तो **Dr** साइड, देनदारी/पूँजी/आय है तो **Cr** साइड में राशि डालें।',
      'नीचे दिख रहे **कुल Dr और कुल Cr को बराबर** करें — अगर बराबर नहीं, तो कोई बैलेंस छूटा है।',
      '**सेव** करें। अब इस साल की बैलेंस शीट सही base से शुरू होगी।',
    ],
    commonMistakes: [
      'Dr और Cr का कुल बराबर न होना — यही "बैलेंस शीट नहीं मिल रही" की सबसे आम वजह है।',
      'किसी खाते को गलत साइड (Dr की जगह Cr) में डालना — संपत्ति हमेशा Dr, देनदारी/पूँजी हमेशा Cr।',
    ],
    faqs: [
      { q: 'ओपनिंग बैलेंस कब डालें?', a: 'नई समिति शुरू करते समय या किसी पुरानी समिति को पहली बार app में लाते समय — पिछले साल के बंद बैलेंस से।' },
      { q: 'बैलेंस शीट नहीं मिल रही, क्या करूँ?', a: 'सबसे पहले Opening Balances में कुल Dr = कुल Cr जाँचें — ज़्यादातर अंतर यहीं से आता है।' },
    ],
    deepLink: { route: '/opening-balances', label: 'SahakarLekha में Opening Balance डालें' },
    guideSlug: 'opening-balances',
    related: ['add-member', 'first-voucher'],
  },
  {
    slug: 'first-voucher',
    metaTitle: 'पहला Voucher कैसे करें — Receipt, Payment, Journal | SahakarLekha',
    metaDescription: '"पैसा आया या गया" से Dr/Cr तय करना, और receipt/payment/journal voucher सही भरना — उदाहरण सहित, सहकारी समिति के लिए।',
    category: 'वाउचर एंट्री',
    title: 'पहला Voucher कैसे करें',
    intent: 'voucher kaise kare',
    difficulty: 'beginner',
    estTime: '4 मिनट',
    tldr: 'Vouchers पेज खोलें → प्रकार चुनें (पैसा आया = Receipt, पैसा गया = Payment) → तारीख, खाता और राशि भरें → सेव। Cash Book, Bank Book व रिपोर्ट अपने-आप अपडेट हो जाती हैं।',
    prerequisites: [{ label: 'ज़रूरी लेजर हेड बने हों', slug: undefined }],
    steps: [
      'मेन्यू से **Vouchers (वाउचर)** पेज खोलें।',
      'प्रकार चुनें: पैसा **आया** तो **Receipt**, पैसा **गया** तो **Payment**, सिर्फ़ खातों के बीच समायोजन तो **Journal**, और नकद↔बैंक हेर-फेर तो **Contra**।',
      'तारीख, सामने वाला खाता, और राशि भरें — "आसान मोड" में app खुद Dr/Cr लगा देता है।',
      'विवरण (narration) में छोटा-सा कारण लिखें, ताकि बाद में समझ आए।',
      '**सेव** करें। Cash/Bank Book और सभी रिपोर्ट अपने-आप अपडेट हो जाती हैं।',
    ],
    commonMistakes: [
      'Receipt और Payment में उलझ जाना — हमेशा सोचें "पैसा आया या गया"।',
      'FY लॉक होने पर एंट्री करने की कोशिश — पहले उसी वर्ष को अनलॉक करें।',
    ],
    faqs: [
      { q: 'कौन-सा voucher कब?', a: 'पैसा आया → Receipt, पैसा गया → Payment, खातों के बीच बिना नकदी समायोजन → Journal, नकद↔बैंक → Contra।' },
      { q: 'क्या मुझे खुद Dr/Cr तय करना होगा?', a: 'आसान मोड में नहीं — app खुद लगा देता है। विशेषज्ञ मोड में आप multi-line एंट्री खुद कर सकते हैं।' },
    ],
    deepLink: { route: '/vouchers', label: 'SahakarLekha में अभी Voucher करें' },
    guideSlug: 'voucher-types',
    related: ['add-member', 'opening-balances'],
  },
  {
    slug: 'add-ledger',
    metaTitle: 'Ledger (खाता) कैसे बनाएं — सहकारी समिति लेखांकन | SahakarLekha',
    metaDescription: 'नया लेजर हेड बनाना, सही समूह (संपत्ति/देनदारी/आय/व्यय/पूँजी) चुनना और कोड देना — ताकि खाता हर voucher व रिपोर्ट में सही जगह दिखे।',
    category: 'खाता-बही',
    title: 'Ledger (खाता) कैसे बनाएं',
    intent: 'ledger kaise banaye',
    difficulty: 'beginner',
    estTime: '3 मिनट',
    tldr: 'Ledger Heads पेज खोलें → "नया खाता" → नाम और सही समूह (संपत्ति/देनदारी/आय/व्यय/पूँजी) चुनें → सेव। अब यह खाता voucher entry व रिपोर्ट में दिखेगा।',
    prerequisites: [{ label: 'मानक चार्ट पहले से बना मिलता है — पहले देख लें कि खाता मौजूद तो नहीं', slug: undefined }],
    steps: [
      'मेन्यू से **Ledger Heads (लेजर हेड)** पेज खोलें।',
      '**"नया खाता / Add"** दबाएँ।',
      'खाते का नाम लिखें और उसका सही **समूह** चुनें — संपत्ति, देनदारी, आय, व्यय या पूँजी।',
      'ज़रूरत हो तो parent समूह और कोड चुनें (मानक चार्ट पहले से तैयार रहता है)।',
      '**सेव** करें। अब यह खाता voucher entry व सभी रिपोर्ट में उपलब्ध रहेगा।',
    ],
    commonMistakes: [
      'खाते को गलत समूह में डालना — इससे वह गलत रिपोर्ट में (जैसे आय की जगह व्यय) चला जाता है।',
      'सिस्टम के बने-बनाए खाते (Cash, Bank आदि) की नकल बनाना — पहले जाँचें कि खाता पहले से तो नहीं है।',
    ],
    faqs: [
      { q: 'खाता किस समूह में डालूँ?', a: 'जो आपके पास है/मिलना है = संपत्ति; जो देना है = देनदारी; कमाई = आय; खर्च = व्यय; सदस्यों की पूँजी/रिज़र्व = पूँजी।' },
    ],
    deepLink: { route: '/ledger-heads', label: 'SahakarLekha में नया खाता बनाएं' },
    guideSlug: 'chart-of-accounts',
    related: ['first-voucher', 'opening-balances'],
  },
  {
    slug: 'view-trial-balance',
    metaTitle: 'Trial Balance कैसे देखें — सहकारी समिति | SahakarLekha',
    metaDescription: 'ट्रायल बैलेंस खोलना, "as on" तारीख चुनना और कुल Dr = कुल Cr जाँचना — और PDF डाउनलोड। न मिलने पर सबसे पहले कहाँ देखें।',
    category: 'रिपोर्ट्स',
    title: 'Trial Balance कैसे देखें',
    intent: 'trial balance kaise dekhe',
    difficulty: 'beginner',
    estTime: '2 मिनट',
    tldr: 'Trial Balance पेज खोलें → "as on" तारीख चुनें → हर खाते का Dr/Cr बैलेंस दिखेगा। नीचे कुल Dr = कुल Cr होना चाहिए। PDF बटन से डाउनलोड करें।',
    steps: [
      'मेन्यू से **Trial Balance** पेज खोलें।',
      'जिस तारीख तक का हिसाब चाहिए वह **"as on" तारीख** चुनें।',
      'हर खाते का Dr या Cr बैलेंस सूची में दिखेगा।',
      'नीचे **कुल Dr और कुल Cr बराबर** होने चाहिए — यही दोहरी-एंट्री के सही होने का सबूत है।',
      '**PDF** बटन से समिति के नाम व हस्ताक्षर ब्लॉक सहित डाउनलोड करें।',
    ],
    commonMistakes: [
      'Dr=Cr न मिलने पर घबराना — आमतौर पर Opening Balance का अंतर होता है; वहाँ पहले जाँचें।',
    ],
    faqs: [
      { q: 'Trial Balance क्यों ज़रूरी है?', a: 'यह जल्दी दिखा देता है कि सारी एंट्रियाँ संतुलित (Dr=Cr) हैं या नहीं — बैलेंस शीट बनाने से पहले का ज़रूरी चेक।' },
    ],
    deepLink: { route: '/trial-balance', label: 'SahakarLekha में Trial Balance देखें' },
    guideSlug: 'trial-balance',
    related: ['cash-book', 'opening-balances'],
  },
  {
    slug: 'cash-book',
    metaTitle: 'Cash Book कैसे देखें — नकद बही सहकारी समिति | SahakarLekha',
    metaDescription: 'नकद की हर आवक-जावक और चलता बैलेंस देखना। Cash Book vouchers से अपने-आप बनती है — हाथ से भरने की ज़रूरत नहीं।',
    category: 'रिपोर्ट्स',
    title: 'Cash Book कैसे देखें',
    intent: 'cash book kaise dekhe',
    difficulty: 'beginner',
    estTime: '2 मिनट',
    tldr: 'Cash Book पेज खोलें → तारीख-सीमा चुनें → नकद की हर आवक-जावक व चलता बैलेंस दिखेगा। यह receipt/payment vouchers से अपने-आप बनता है।',
    steps: [
      'मेन्यू से **Cash Book** पेज खोलें।',
      'जिस अवधि का नकद हिसाब चाहिए वह **तारीख-सीमा** चुनें।',
      'हर नकद रसीद (आवक) व भुगतान (जावक) और साथ में **चलता बैलेंस** दिखेगा।',
      'यह आप अलग से नहीं भरते — receipt/payment vouchers से अपने-आप बनता है।',
    ],
    commonMistakes: [
      'Cash Book को हाथ से मिलाने की कोशिश — गड़बड़ी लगे तो voucher entry में ढूँढें, यहाँ नहीं।',
    ],
    faqs: [
      { q: 'Cash Book और Bank Book में फ़र्क?', a: 'Cash Book सिर्फ़ नकद (Cash खाता) दिखाती है, Bank Book बैंक खाते की आवक-जावक।' },
    ],
    deepLink: { route: '/cash-book', label: 'SahakarLekha में Cash Book देखें' },
    guideSlug: 'daybook-and-ledger',
    related: ['view-trial-balance', 'first-voucher'],
  },
  {
    slug: 'bank-reconciliation',
    metaTitle: 'Bank Reconciliation (BRS) कैसे करें — सहकारी समिति | SahakarLekha',
    metaDescription: 'बैंक स्टेटमेंट और बही का मिलान — अनभुनाए चेक, बैंक प्रभार व छूटी एंट्रियाँ पहचानकर बैंक-बैलेंस मिनटों में मिलाएँ।',
    category: 'बैंक',
    title: 'Bank Reconciliation कैसे करें',
    intent: 'bank reconciliation kaise kare',
    difficulty: 'intermediate',
    estTime: '6 मिनट',
    tldr: 'Bank Reconciliation पेज खोलें → बैंक खाता व तारीख चुनें → स्टेटमेंट से मिलान करें; अनभुनाए चेक व बैंक प्रभार पहचानें ताकि बही-बैलेंस और बैंक-बैलेंस मिल जाएँ।',
    steps: [
      'मेन्यू से **Bank Reconciliation (BRS)** पेज खोलें।',
      'जिस **बैंक खाते** का मिलान करना है वह और तारीख चुनें।',
      'बैंक स्टेटमेंट से entries मिलाएँ — जो दोनों में हैं उन्हें cleared मार्क करें।',
      'अंतर की वजहें पहचानें: **अनभुनाए चेक, बैंक प्रभार/ब्याज, या छूटी एंट्रियाँ।**',
      'छूटी एंट्रियाँ (जैसे बैंक प्रभार) voucher से जोड़ें — फिर दोनों बैलेंस मिल जाएँगे।',
    ],
    commonMistakes: [
      'बैंक प्रभार/ब्याज को बही में डालना भूल जाना — यही सबसे आम अंतर है।',
    ],
    faqs: [
      { q: 'बैलेंस क्यों नहीं मिल रहा?', a: 'आमतौर पर अनभुनाए चेक या बैंक प्रभार की वजह से — दोनों को पहचानकर एडजस्ट करें।' },
    ],
    deepLink: { route: '/bank-reconciliation', label: 'SahakarLekha में BRS करें' },
    related: ['cash-book'],
  },
  {
    slug: 'loan-entry',
    metaTitle: 'Loan Entry कैसे करें — सदस्य ऋण सहकारी समिति | SahakarLekha',
    metaDescription: 'नया ऋण दर्ज करना — सदस्य, राशि, ब्याज दर व तारीख। ऋण-वितरण का voucher अपने-आप बनता है ताकि ऋण संपत्ति की तरह बैलेंस शीट में दिखे।',
    category: 'लोन',
    title: 'Loan Entry कैसे करें',
    intent: 'loan entry kaise kare',
    difficulty: 'intermediate',
    estTime: '4 मिनट',
    tldr: 'Loan Register पेज खोलें → "नया ऋण" → सदस्य, राशि, ब्याज दर व तारीख भरें → सेव। ऋण-वितरण का voucher अपने-आप बनता है।',
    steps: [
      'मेन्यू से **Loan Register (ऋण रजिस्टर)** पेज खोलें।',
      '**"नया ऋण"** दबाएँ।',
      'सदस्य, ऋण राशि, ब्याज दर, प्रकार और वितरण तारीख भरें।',
      '**सेव** करें — ऋण-वितरण का payment voucher (Dr: Loans & Advances) अपने-आप बन जाता है।',
      'बाद में ब्याज व वसूली अलग vouchers से दर्ज करें।',
    ],
    commonMistakes: [
      'ऋण को खर्च मान लेना — ऋण **संपत्ति** है (वापस आना है), खर्च नहीं।',
    ],
    faqs: [
      { q: 'क्या ऋण का voucher अलग से बनाना होगा?', a: 'नहीं, वितरण का voucher अपने-आप बनता है। ब्याज व वसूली बाद में अलग से दर्ज करें।' },
    ],
    deepLink: { route: '/loan-register', label: 'SahakarLekha में Loan दर्ज करें' },
    related: ['add-member', 'first-voucher'],
  },
  {
    slug: 'user-permissions',
    metaTitle: 'User Permission कैसे दें — भूमिका आधारित पहुँच | SahakarLekha',
    metaDescription: 'नए user को भूमिका (admin/accountant/viewer/auditor) देना ताकि कौन क्या कर सकता है यह तय रहे — गलती व छेड़छाड़ का जोखिम घटाएँ।',
    category: 'सेटिंग्स',
    title: 'User Permission कैसे दें',
    intent: 'user permission kaise de',
    difficulty: 'intermediate',
    estTime: '3 मिनट',
    tldr: 'User Management पेज खोलें → user जोड़ें या चुनें → भूमिका (admin/accountant/viewer/auditor) तय करें → सेव। भूमिका तय करती है कौन क्या कर सकता है।',
    prerequisites: [{ label: 'यह केवल admin भूमिका वाले user के लिए है', slug: undefined }],
    steps: [
      'मेन्यू से **User Management** पेज खोलें।',
      'नया user जोड़ें या मौजूदा user चुनें।',
      'उसकी **भूमिका** चुनें — admin (सब कुछ), accountant (एंट्री), viewer (सिर्फ़ देखना), auditor (सिर्फ़ देखना)।',
      '**सेव** करें — अब वह user अपनी भूमिका के हिसाब से ही काम कर पाएगा।',
    ],
    commonMistakes: [
      'सबको admin बना देना — viewer/accountant भूमिकाएँ देकर गलती व छेड़छाड़ का जोखिम घटाएँ।',
    ],
    faqs: [
      { q: 'Auditor भूमिका क्या कर सकती है?', a: 'सिर्फ़ रिपोर्ट व डेटा देख सकती है, बदल नहीं सकती — ऑडिट के लिए सुरक्षित पहुँच।' },
    ],
    deepLink: { route: '/user-management', label: 'SahakarLekha में User Permission दें' },
    guideSlug: 'data-security-and-backup',
    related: ['audit-report'],
  },
  {
    slug: 'audit-report',
    metaTitle: 'Audit Report/Certificate कैसे निकालें — सहकारी समिति | SahakarLekha',
    metaDescription: 'ऑडिट सर्टिफिकेट निकालना — वित्तीय आँकड़े अपने-आप भरते हैं, ऑडिटर विवरण भरें और PDF डाउनलोड करें। State-wise audit schedules भी।',
    category: 'ऑडिट',
    title: 'Audit Report कैसे निकालें',
    intent: 'audit report kaise nikale',
    difficulty: 'advanced',
    estTime: '5 मिनट',
    tldr: 'Audit Certificate पेज खोलें → वित्तीय आँकड़े अपने-आप भरते हैं → ऑडिटर का विवरण भरें → PDF डाउनलोड करें। State-wise audit schedules (I–X) भी मिलते हैं।',
    prerequisites: [{ label: 'पहले साल बंद (year-end) व FY-lock पूरा कर लें', slug: undefined }],
    steps: [
      'मेन्यू से **Audit Certificate** पेज खोलें।',
      'समिति के वित्तीय आँकड़े (बैलेंस शीट आदि) **अपने-आप भर** जाते हैं।',
      'ऑडिटर का नाम, तारीख व टिप्पणियाँ भरें।',
      '**PDF** डाउनलोड करें — State-wise audit schedules (I–X) भी उपलब्ध हैं।',
    ],
    commonMistakes: [
      'साल बंद किए बिना रिपोर्ट निकालना — पहले year-end व FY-lock करें ताकि आँकड़े स्थिर रहें।',
    ],
    faqs: [
      { q: 'आँकड़े खुद भरने होंगे?', a: 'मुख्य वित्तीय आँकड़े app अपने-आप भरता है; आपको सिर्फ़ ऑडिटर विवरण भरना है।' },
    ],
    deepLink: { route: '/audit-certificate', label: 'SahakarLekha में Audit Report निकालें' },
    guideSlug: 'audit-preparation',
    related: ['user-permissions', 'view-trial-balance'],
  },
  {
    slug: 'record-purchase',
    metaTitle: 'खरीद (Purchase) कैसे दर्ज करें — सहकारी समिति | SahakarLekha',
    metaDescription: 'माल की खरीद दर्ज करना — आपूर्तिकर्ता, आइटम, दर व (ज़रूरत हो तो) GST/TDS। एंट्री करते ही voucher और स्टॉक अपने-आप अपडेट होते हैं।',
    category: 'खरीद-बिक्री',
    title: 'खरीद (Purchase) कैसे दर्ज करें',
    intent: 'purchase kaise darj kare',
    difficulty: 'beginner',
    estTime: '4 मिनट',
    tldr: 'Purchases पेज खोलें → आपूर्तिकर्ता चुनें → आइटम, मात्रा व दर भरें → नकद/उधार चुनें → सेव। voucher और स्टॉक अपने-आप बन/बढ़ जाते हैं।',
    prerequisites: [
      { label: 'आपूर्तिकर्ता (Supplier) पहले से बना हो', slug: undefined },
      { label: 'आइटम (Stock item) बना हो', slug: 'add-stock-item' },
    ],
    steps: [
      'मेन्यू से **Purchases (खरीद)** पेज खोलें।',
      '**आपूर्तिकर्ता** चुनें। अगर सूची में नहीं है तो पहले Suppliers पेज से जोड़ें।',
      'हर **आइटम**, उसकी **मात्रा** और **दर** भरें — कुल राशि अपने-आप जुड़ती जाएगी।',
      'GST/TDS लागू हो तभी वे फ़ील्ड भरें; सामान्य नकद खरीद में इन्हें खाली छोड़ दें।',
      '**नकद या उधार** चुनें और **सेव** करें।',
      'सेव होते ही खरीद का **voucher** और आइटम का **स्टॉक** अपने-आप अपडेट हो जाता है — अलग से entry की ज़रूरत नहीं।',
    ],
    commonMistakes: [
      'अलग से manual voucher भी बना देना — इससे डबल एंट्री हो जाती है; खरीद खुद voucher बनाती है।',
      'GST न लगने पर भी tax फ़ील्ड भर देना — इससे रिपोर्ट में गलत टैक्स दिखता है।',
    ],
    faqs: [
      { q: 'आपूर्तिकर्ता सूची में नहीं है, क्या करूँ?', a: 'पहले Suppliers पेज पर जाकर नया आपूर्तिकर्ता जोड़ें, फिर खरीद दर्ज करें।' },
      { q: 'खरीद हटाने पर क्या स्टॉक वापस घटेगा?', a: 'हाँ — खरीद हटाने पर उसका voucher और स्टॉक दोनों उलट जाते हैं।' },
    ],
    deepLink: { route: '/purchases', label: 'SahakarLekha में खरीद दर्ज करें' },
    guideSlug: 'purchase-entries',
    related: ['record-sale', 'make-payment', 'add-stock-item'],
  },
  {
    slug: 'record-sale',
    metaTitle: 'बिक्री (Sale) कैसे दर्ज करें — सहकारी समिति | SahakarLekha',
    metaDescription: 'माल की बिक्री दर्ज करना — ग्राहक, आइटम, दर। स्टॉक से ज़्यादा बिक्री app खुद रोकता है; voucher व स्टॉक अपने-आप अपडेट होते हैं।',
    category: 'खरीद-बिक्री',
    title: 'बिक्री (Sale) कैसे दर्ज करें',
    intent: 'sale kaise darj kare',
    difficulty: 'beginner',
    estTime: '4 मिनट',
    tldr: 'Sales पेज खोलें → ग्राहक चुनें → आइटम, मात्रा व दर भरें → नकद/उधार चुनें → सेव। स्टॉक व voucher अपने-आप अपडेट; स्टॉक से ज़्यादा बिक्री रुक जाती है।',
    prerequisites: [
      { label: 'आइटम में स्टॉक उपलब्ध हो', slug: 'add-stock-item' },
    ],
    steps: [
      'मेन्यू से **Sales (बिक्री)** पेज खोलें।',
      '**ग्राहक** चुनें (नकद बिक्री के लिए कैश ग्राहक भी चुन सकते हैं)।',
      'हर **आइटम**, **मात्रा** और **दर** भरें।',
      'अगर मात्रा उपलब्ध स्टॉक से ज़्यादा है, तो app आपको **रोक देगा** — पहले स्टॉक जाँचें।',
      '**नकद या उधार** चुनकर **सेव** करें।',
      'voucher और स्टॉक-घटौती अपने-आप हो जाती है।',
    ],
    commonMistakes: [
      'बिना स्टॉक के बिक्री करने की कोशिश — पहले खरीद/समायोजन से स्टॉक दर्ज करें।',
      'उधार बिक्री को नकद में दर्ज कर देना — इससे ग्राहक का बकाया गलत दिखेगा।',
    ],
    faqs: [
      { q: 'स्टॉक से ज़्यादा क्यों नहीं बेच सकते?', a: 'app नेगेटिव स्टॉक रोकता है ताकि रिपोर्ट सही रहे। पहले स्टॉक बढ़ाएँ, फिर बेचें।' },
      { q: 'उधार बिक्री का पैसा बाद में कैसे लें?', a: '"वाउचर" पेज → "ग्राहक से वसूली" से बिल-वाइज़ वसूली दर्ज करें।' },
    ],
    deepLink: { route: '/sales', label: 'SahakarLekha में बिक्री दर्ज करें' },
    guideSlug: 'sales-entries',
    related: ['record-purchase', 'receive-payment', 'add-stock-item'],
  },
  {
    slug: 'receive-payment',
    metaTitle: 'ग्राहक से भुगतान (Receipt) कैसे लें — बिल-वाइज़ | SahakarLekha',
    metaDescription: 'उधार बिक्री की वसूली — बिल-वाइज़ सेटलमेंट से पुराने बिल पहले चुकाएँ, या अग्रिम/On-Account राशि दर्ज करें।',
    category: 'लेन-देन',
    title: 'ग्राहक से भुगतान (Receipt) कैसे लें',
    intent: 'customer se payment kaise le',
    difficulty: 'beginner',
    estTime: '3 मिनट',
    tldr: 'वाउचर → "ग्राहक से वसूली" खोलें → ग्राहक चुनें → खुले बिलों में राशि बाँटें (पुराने पहले) या अग्रिम/On-Account डालें → सेव। रसीद voucher बन जाता है।',
    steps: [
      'मेन्यू से **"वाउचर"** खोलें → **"बिल-वार निपटान"** में **"ग्राहक से वसूली"** दबाएँ।',
      '**ग्राहक** चुनें — उसके खुले बिलों की संख्या साथ में दिखती है।',
      'राशि किन बिलों में लगे, चुनें — या **"पुराने बिल पहले बाँटें"** से अपने-आप बँटवा दें।',
      'बिल बनने से पहले पैसा मिला हो तो **"अग्रिम लिया (ग्राहक)"** बटन से दर्ज करें।',
      'नकद/बैंक चुनकर **सेव** करें — रसीद (receipt) voucher बन जाता है।',
    ],
    commonMistakes: [
      'राशि किसी बिल से न जोड़ना — इससे बिल "बकाया" ही दिखता रहेगा; बिल-वाइज़ बाँटें।',
    ],
    faqs: [
      { q: 'ग्राहक ने पूरा नहीं, आधा दिया तो?', a: 'जितना मिला उतना दर्ज करें — बाकी अपने-आप बकाया रहेगा।' },
      { q: 'बिना बिल के अग्रिम कैसे लें?', a: 'वाउचर → "अग्रिम लिया (ग्राहक)" में राशि दर्ज करें। बिल बनने पर वाउचर → "अग्रिम बिल में लगाएँ / लौटाएँ" खोलें, ग्राहक चुनें, बिल के सामने रकम भरें और "बिल में लगाएँ" दबाएँ। बैंक में दोबारा एंट्री नहीं होती।' },
      { q: 'ऑर्डर रद्द हुआ, अग्रिम कैसे लौटाएँ?', a: 'वाउचर → "अग्रिम बिल में लगाएँ / लौटाएँ" → ग्राहक चुनें → "अग्रिम वापस किया" में रकम, दिनांक और बैंक भरकर "वापसी दर्ज करें" दबाएँ।' },
    ],
    deepLink: { route: '/vouchers?billwise=receive', label: 'SahakarLekha में भुगतान प्राप्ति दर्ज करें' },
    guideSlug: 'receipts-and-payments',
    related: ['record-sale', 'make-payment'],
  },
  {
    slug: 'make-payment',
    metaTitle: 'आपूर्तिकर्ता को भुगतान (Payment) कैसे करें — बिल-वाइज़ | SahakarLekha',
    metaDescription: 'खरीद के बकाया का भुगतान — बिल-वाइज़ सेटलमेंट से पुराने बिल पहले चुकाएँ, या अग्रिम/On-Account दर्ज करें।',
    category: 'लेन-देन',
    title: 'आपूर्तिकर्ता को भुगतान कैसे करें',
    intent: 'supplier ko payment kaise kare',
    difficulty: 'beginner',
    estTime: '3 मिनट',
    tldr: 'वाउचर → "आपूर्तिकर्ता को भुगतान" खोलें → आपूर्तिकर्ता चुनें → खुले बिलों में राशि बाँटें (पुराने पहले) या अग्रिम डालें → नकद/बैंक चुनकर सेव।',
    steps: [
      'मेन्यू से **"वाउचर"** खोलें → **"बिल-वार निपटान"** में **"आपूर्तिकर्ता को भुगतान"** दबाएँ।',
      '**आपूर्तिकर्ता** चुनें — उसके बकाया बिल दिखेंगे।',
      'राशि किन बिलों में लगे चुनें, या **पुराने बिल पहले** से अपने-आप बाँटें।',
      '**नकद या बैंक** चुनें (बैंक से हो तो सही बैंक खाता चुनें)।',
      '**सेव** करें — payment voucher बन जाता है।',
    ],
    commonMistakes: [
      'बैंक से भुगतान पर गलत बैंक खाता चुनना — इससे बैंक बुक मिलान (BRS) गड़बड़ होगा।',
    ],
    faqs: [
      { q: 'बिना बिल के अग्रिम भुगतान कैसे करें?', a: 'वाउचर → "अग्रिम दिया (आपूर्तिकर्ता)" में राशि दर्ज करें। बिल आने पर वाउचर → "अग्रिम बिल में लगाएँ / लौटाएँ" में "आपूर्तिकर्ता" चुनकर उसे बिल में लगाएँ।' },
    ],
    deepLink: { route: '/vouchers?billwise=pay', label: 'SahakarLekha में भुगतान करें' },
    guideSlug: 'receipts-and-payments',
    related: ['record-purchase', 'receive-payment'],
  },
  {
    slug: 'process-salary',
    metaTitle: 'वेतन (Salary) कैसे प्रोसेस करें — सहकारी समिति | SahakarLekha',
    metaDescription: 'कर्मचारी जोड़ना, मासिक वेतन प्रोसेस करना और PF/ESI/PT/TDS कटौती — स्टेप बाय स्टेप। voucher अपने-आप बनता है।',
    category: 'वेतन',
    title: 'वेतन (Salary) कैसे प्रोसेस करें',
    intent: 'salary kaise process kare',
    difficulty: 'intermediate',
    estTime: '5 मिनट',
    tldr: 'Salary पेज → पहले कर्मचारी जोड़ें → "Salary Processing" टैब में महीना चुनें → कटौतियाँ जाँचें → "Process All" से वेतन दर्ज करें।',
    prerequisites: [
      { label: 'कर्मचारी (Employee) जोड़ लिए हों', slug: undefined },
    ],
    steps: [
      'मेन्यू से **Salary (वेतन)** पेज खोलें।',
      '**Employees** टैब में हर कर्मचारी का नाम, पद, जॉइनिंग तिथि व मूल वेतन भरें।',
      '**Salary Processing** टैब खोलें — app अनुमानित PF/ESI/PT/TDS भर देता है।',
      'हर पंक्ति की कटौती जाँचें; गलत हो तो सीधे बदल दें (जैसे TDS)।',
      '**Process All** दबाकर पूरे महीने का वेतन दर्ज करें — voucher अपने-आप बनता है।',
    ],
    commonMistakes: [
      'एक ही महीना दो बार प्रोसेस कर देना — पहले जाँचें कि वह महीना पहले से "processed" तो नहीं।',
      'TDS को हर महीने बराबर मानना — यह सालाना अनुमान से भरता है; ज़रूरत पर बदलें।',
    ],
    faqs: [
      { q: 'क्या वेतन का अलग voucher बनाना पड़ता है?', a: 'नहीं — "Process" करते ही वेतन का journal voucher अपने-आप बन जाता है।' },
      { q: 'प्रोसेस की हुई पंक्ति कैसे सुधारें?', a: 'उस वेतन स्लिप को हटाकर दोबारा प्रोसेस करें।' },
    ],
    deepLink: { route: '/salary', label: 'SahakarLekha में वेतन प्रोसेस करें' },
    guideSlug: 'salary-management',
    related: ['add-member'],
  },
  {
    slug: 'gst-return',
    metaTitle: 'GST सारांश देखना व भुगतान कैसे करें — सहकारी समिति | SahakarLekha',
    metaDescription: 'बिक्री-खरीद से बना GST सारांश देखना और GST भुगतान दर्ज करना — GSTR भरने के लिए ज़रूरी आँकड़े एक जगह।',
    category: 'GST व TDS',
    title: 'GST सारांश व भुगतान कैसे देखें',
    intent: 'gst kaise dekhe',
    difficulty: 'intermediate',
    estTime: '4 मिनट',
    tldr: 'GST Summary पेज खोलें → अवधि चुनें → Output GST, Input GST (ITC) और देय राशि देखें → उतना GST भुगतान voucher दर्ज करें।',
    steps: [
      'मेन्यू से **GST Summary** पेज खोलें।',
      '**अवधि (महीना/तिमाही)** चुनें।',
      'Output GST (बिक्री पर), Input GST/ITC (खरीद पर) और **शुद्ध देय** राशि देखें।',
      'यही आँकड़े GSTR-1 / 3B भरते समय काम आते हैं।',
      'GST जमा करने पर उसका **भुगतान voucher** दर्ज करें ताकि बही मिलती रहे।',
    ],
    commonMistakes: [
      'खरीद में GST न भरने से ITC छूट जाना — पात्र खरीद पर input GST ज़रूर भरें।',
    ],
    faqs: [
      { q: 'क्या SahakarLekha सीधे GSTR फाइल करता है?', a: 'यह सारांश व आँकड़े तैयार करता है; रिटर्न आप GST पोर्टल पर भरते हैं।' },
      { q: 'सहकारी समिति पर GST लगता है क्या?', a: 'टर्नओवर व गतिविधि पर निर्भर — पात्र होने पर लगता है; विस्तार गाइड में देखें।' },
    ],
    deepLink: { route: '/gst-summary', label: 'SahakarLekha में GST सारांश देखें' },
    guideSlug: 'gst-management',
    related: ['tds-deduct'],
  },
  {
    slug: 'tds-deduct',
    metaTitle: 'TDS कटौती व रजिस्टर कैसे देखें — सहकारी समिति | SahakarLekha',
    metaDescription: 'भुगतान पर काटा गया TDS एक जगह देखना और जमा करना — 24Q/26Q व Form 16A के लिए ज़रूरी आँकड़े।',
    category: 'GST व TDS',
    title: 'TDS रजिस्टर कैसे देखें',
    intent: 'tds kaise dekhe',
    difficulty: 'intermediate',
    estTime: '4 मिनट',
    tldr: 'TDS Register खोलें → अवधि चुनें → किस पर, किस दर से, कितना TDS कटा देखें → जमा करने पर भुगतान voucher दर्ज करें।',
    steps: [
      'मेन्यू से **TDS Register** पेज खोलें।',
      '**अवधि** चुनें — काटा गया सारा TDS एक सूची में दिखेगा।',
      'किस पार्टी पर, किस धारा/दर से, कितना TDS कटा — जाँचें।',
      'TDS सरकार में जमा करने पर उसका **भुगतान voucher** दर्ज करें।',
      'यही आँकड़े 24Q/26Q रिटर्न और Form 16A बनाने में काम आते हैं।',
    ],
    commonMistakes: [
      'PAN न भरना — बिना PAN के TDS रिटर्न व Form 16A अधूरे रहते हैं।',
    ],
    faqs: [
      { q: 'TDS किस दर से काटें?', a: 'भुगतान के प्रकार व धारा पर निर्भर; app पात्रता पर दर सुझाता है, पर अंतिम ज़िम्मेदारी आपकी है।' },
    ],
    deepLink: { route: '/tds-register', label: 'SahakarLekha में TDS रजिस्टर देखें' },
    guideSlug: 'tds-and-26q',
    related: ['gst-return'],
  },
  {
    slug: 'add-stock-item',
    metaTitle: 'स्टॉक आइटम कैसे जोड़ें — इन्वेंटरी | SahakarLekha',
    metaDescription: 'नया आइटम, इकाई, दर व प्रारंभिक स्टॉक जोड़ना, और बिक्री/खरीद खाता चुनना — ताकि खरीद-बिक्री सही खाते में जाए।',
    category: 'इन्वेंटरी',
    title: 'स्टॉक आइटम कैसे जोड़ें',
    intent: 'stock item kaise jode',
    difficulty: 'beginner',
    estTime: '3 मिनट',
    tldr: 'Inventory पेज → "नया आइटम" → नाम, इकाई, दर व प्रारंभिक स्टॉक भरें → बिक्री/खरीद खाता चुनें (न पता हो तो डिफ़ॉल्ट रखें) → सेव।',
    steps: [
      'मेन्यू से **Inventory (इन्वेंटरी)** पेज खोलें।',
      '**"नया आइटम"** दबाएँ।',
      'आइटम का **नाम**, **इकाई** (किलो/नग आदि) और **दर** भरें।',
      'अगर पुराना स्टॉक है तो **प्रारंभिक स्टॉक** की मात्रा डालें।',
      '**बिक्री खाता / खरीद खाता** चुनें — ठीक से न पता हो तो सुझाया गया डिफ़ॉल्ट (4101/5101) रहने दें।',
      '**सेव** करें — अब यह आइटम खरीद/बिक्री में चुना जा सकता है।',
    ],
    commonMistakes: [
      'गलत बिक्री/खरीद खाता चुनना — इससे Trading A/c में श्रेणी गलत दिखती है; ठीक न पता हो तो डिफ़ॉल्ट रखें।',
      'प्रारंभिक स्टॉक व दर खाली छोड़ना — इससे मूल्यांकन (valuation) अधूरा रहता है।',
    ],
    faqs: [
      { q: 'बिक्री/खरीद खाता क्यों माँगा जाता है?', a: 'ताकि हर आइटम की बिक्री-खरीद सही श्रेणी के खाते में जाए और रिपोर्ट अलग-अलग दिखे। न पता हो तो डिफ़ॉल्ट रखें।' },
      { q: 'स्टॉक बढ़ाना/घटाना कैसे करें?', a: 'खरीद से स्टॉक बढ़ता है, बिक्री से घटता है; सीधा सुधार "समायोजन" से करें।' },
    ],
    deepLink: { route: '/inventory', label: 'SahakarLekha में स्टॉक आइटम जोड़ें' },
    guideSlug: 'inventory-management',
    related: ['record-purchase', 'record-sale'],
  },
  {
    slug: 'view-balance-sheet',
    metaTitle: 'Balance Sheet कैसे देखें — सहकारी समिति | SahakarLekha',
    metaDescription: 'बैलेंस शीट खोलना, तारीख चुनना और संपत्ति = देनदारी + पूँजी का मिलान देखना — PDF डाउनलोड सहित। न मिलने पर सबसे पहले कहाँ देखें।',
    category: 'रिपोर्ट्स',
    title: 'Balance Sheet कैसे देखें',
    intent: 'balance sheet kaise dekhe',
    difficulty: 'beginner',
    estTime: '2 मिनट',
    tldr: 'Balance Sheet पेज खोलें → "as on" तारीख चुनें → एक ओर संपत्ति, दूसरी ओर देनदारी व पूँजी दिखेगी। दोनों बराबर होने चाहिए। PDF बटन से डाउनलोड करें।',
    steps: [
      'मेन्यू से **Balance Sheet** पेज खोलें।',
      'जिस तारीख की स्थिति चाहिए वह **"as on" तारीख** चुनें।',
      'एक ओर **संपत्ति** (नकद, बैंक, स्टॉक, ऋण, भवन) और दूसरी ओर **देनदारी व पूँजी** (जमा, उधार, शेयर पूँजी, रिज़र्व) दिखेगी।',
      'दोनों पक्ष **बराबर** होने चाहिए — यह बैलेंस शीट के "मिलने" का सबूत है।',
      '**PDF** बटन से समिति के नाम व हस्ताक्षर ब्लॉक सहित डाउनलोड करें।',
    ],
    commonMistakes: [
      'बैलेंस शीट न मिलने पर घबराना — सबसे पहले Opening Balances में कुल Dr = कुल Cr जाँचें; ज़्यादातर अंतर वहीं से आता है।',
      'क्लोज़िंग स्टॉक का दो बार गिना जाना — इससे संपत्ति पक्ष बढ़ जाता है।',
    ],
    faqs: [
      { q: 'बैलेंस शीट अपने-आप बनती है?', a: 'हाँ — आपके vouchers व ओपनिंग बैलेंस से यह अपने-आप बनती है; अलग से भरने की ज़रूरत नहीं।' },
      { q: 'दोनों पक्ष क्यों बराबर होते हैं?', a: 'क्योंकि हर लेन-देन दोहरी-एंट्री (Dr=Cr) से दर्ज होता है — इसलिए संपत्ति = देनदारी + पूँजी हमेशा टिका रहता है।' },
    ],
    deepLink: { route: '/balance-sheet', label: 'SahakarLekha में Balance Sheet देखें' },
    guideSlug: 'balance-sheet',
    related: ['view-trial-balance', 'view-profit-loss', 'opening-balances'],
  },
  {
    slug: 'view-profit-loss',
    metaTitle: 'आय-व्यय / Profit & Loss कैसे देखें — सहकारी समिति | SahakarLekha',
    metaDescription: 'आय-व्यय (लाभ-हानि) खाता खोलना, अवधि चुनना और शुद्ध लाभ/घाटा देखना — PDF सहित। यह vouchers से अपने-आप बनता है।',
    category: 'रिपोर्ट्स',
    title: 'आय-व्यय (P&L) कैसे देखें',
    intent: 'profit loss kaise dekhe',
    difficulty: 'beginner',
    estTime: '2 मिनट',
    tldr: 'Profit & Loss पेज खोलें → अवधि चुनें → कुल आय, कुल व्यय और शुद्ध लाभ/घाटा दिखेगा। यह vouchers से अपने-आप बनता है। PDF से डाउनलोड करें।',
    steps: [
      'मेन्यू से **Profit & Loss (आय-व्यय)** पेज खोलें।',
      'जिस अवधि का हिसाब चाहिए वह **तारीख-सीमा** चुनें।',
      'ऊपर **आय** (ब्याज, अनुदान, अन्य कमाई) और नीचे **व्यय** (वेतन, किराया, ब्याज आदि) दिखेंगे।',
      'सबसे नीचे **शुद्ध लाभ या घाटा** दिखता है — यही साल भर का परिणाम है।',
      '**PDF** बटन से डाउनलोड करें।',
    ],
    commonMistakes: [
      'लाभ-वितरण से पहले शुद्ध लाभ न जाँचना — पहले P&L का शुद्ध लाभ पक्का करें, फिर वितरण करें।',
      'खरीद-बिक्री समिति में Trading A/c के ग्रॉस प्रॉफ़िट को अनदेखा करना — वह पहले बनता है, फिर P&L में आता है।',
    ],
    faqs: [
      { q: 'आय-व्यय और Trading A/c में फ़र्क?', a: 'Trading A/c सिर्फ़ माल से ग्रॉस प्रॉफ़िट दिखाता है; आय-व्यय उसमें बाकी आय जोड़ और सारे खर्च घटाकर शुद्ध लाभ/घाटा निकालता है।' },
      { q: 'क्या यह अपने-आप बनता है?', a: 'हाँ — आपके vouchers से; अलग से कुछ भरना नहीं पड़ता।' },
    ],
    deepLink: { route: '/profit-loss', label: 'SahakarLekha में आय-व्यय देखें' },
    guideSlug: 'income-and-expenditure',
    related: ['view-balance-sheet', 'distribute-profit', 'view-trial-balance'],
  },
  {
    slug: 'view-day-book',
    metaTitle: 'Day Book कैसे देखें — दैनिक बही सहकारी समिति | SahakarLekha',
    metaDescription: 'किसी दिन/अवधि के सारे vouchers एक जगह देखना — तारीख चुनें, हर एंट्री जाँचें। Day Book vouchers से अपने-आप बनती है।',
    category: 'रिपोर्ट्स',
    title: 'Day Book कैसे देखें',
    intent: 'day book kaise dekhe',
    difficulty: 'beginner',
    estTime: '2 मिनट',
    tldr: 'Day Book पेज खोलें → तारीख या अवधि चुनें → उस दौरान के सारे vouchers (receipt/payment/journal/contra) क्रम से दिखेंगे। यह अपने-आप बनती है।',
    steps: [
      'मेन्यू से **Day Book (दैनिक बही)** पेज खोलें।',
      'जिस दिन/अवधि की एंट्रियाँ देखनी हैं वह **तारीख-सीमा** चुनें।',
      'उस दौरान के **सारे vouchers** — प्रकार, खाता, राशि व विवरण सहित — क्रम से दिखेंगे।',
      'किसी एंट्री पर क्लिक कर उसका पूरा voucher खोल/जाँच सकते हैं।',
    ],
    commonMistakes: [
      'Day Book को हाथ से बदलने की कोशिश — यह सिर्फ़ दिखाती है; सुधार उसी voucher में जाकर करें।',
    ],
    faqs: [
      { q: 'Day Book और Ledger में फ़र्क?', a: 'Day Book तारीख के क्रम से सारी एंट्रियाँ दिखाती है; Ledger एक खाते की सारी एंट्रियाँ एक जगह।' },
    ],
    deepLink: { route: '/day-book', label: 'SahakarLekha में Day Book देखें' },
    guideSlug: 'daybook-and-ledger',
    related: ['view-ledger', 'first-voucher', 'cash-book'],
  },
  {
    slug: 'view-ledger',
    metaTitle: 'Ledger (खाता-बही) कैसे देखें — सहकारी समिति | SahakarLekha',
    metaDescription: 'किसी एक खाते की सारी आवक-जावक और चलता बैलेंस देखना — खाता चुनें, अवधि चुनें, PDF डाउनलोड करें।',
    category: 'रिपोर्ट्स',
    title: 'Ledger (खाता-बही) कैसे देखें',
    intent: 'ledger kaise dekhe',
    difficulty: 'beginner',
    estTime: '2 मिनट',
    tldr: 'Ledger पेज खोलें → खाता चुनें → अवधि चुनें → उस खाते की हर Dr/Cr एंट्री व चलता बैलेंस दिखेगा। PDF से डाउनलोड करें।',
    steps: [
      'मेन्यू से **Ledger (खाता-बही)** पेज खोलें।',
      'जिस **खाते** का ब्योरा चाहिए वह चुनें (जैसे किसी सदस्य, आपूर्तिकर्ता या खर्च खाता)।',
      '**तारीख-सीमा** चुनें।',
      'उस खाते की हर **Dr/Cr एंट्री** और साथ में **चलता बैलेंस** दिखेगा।',
      '**PDF** बटन से डाउनलोड करें।',
    ],
    commonMistakes: [
      'गलत खाता चुनकर "बैलेंस गलत है" समझ लेना — पहले सही खाता व अवधि जाँचें।',
    ],
    faqs: [
      { q: 'किसी सदस्य/पार्टी का बकाया कैसे देखें?', a: 'उसका खाता Ledger में चुनें — नीचे का बैलेंस ही उसका बकाया/जमा है।' },
    ],
    deepLink: { route: '/ledger', label: 'SahakarLekha में Ledger देखें' },
    guideSlug: 'daybook-and-ledger',
    related: ['view-day-book', 'view-trial-balance'],
  },
  {
    slug: 'share-certificate',
    metaTitle: 'Share Certificate कैसे निकालें — शेयर रजिस्टर | SahakarLekha',
    metaDescription: 'सदस्य की शेयर पूँजी देखना और शेयर प्रमाणपत्र (share certificate) निकालना — शेयर रजिस्टर से, PDF सहित।',
    category: 'सदस्य व शेयर',
    title: 'Share Certificate कैसे निकालें',
    intent: 'share certificate kaise nikale',
    difficulty: 'beginner',
    estTime: '3 मिनट',
    tldr: 'Share Register पेज खोलें → सदस्य चुनें → उसकी शेयर संख्या व पूँजी दिखेगी → Share Certificate / PDF बटन से प्रमाणपत्र निकालें।',
    prerequisites: [
      { label: 'सदस्य व उसकी शेयर पूँजी पहले जुड़ी हो', slug: 'add-member' },
    ],
    steps: [
      'मेन्यू से **Share Register (शेयर रजिस्टर)** पेज खोलें।',
      'सूची में **सदस्य** ढूँढें — उसकी शेयर संख्या, राशि व तारीख दिखेगी।',
      'शेयर पूँजी सही न हो तो पहले Members पेज से सुधारें (यहाँ यह अपने-आप जुड़ती है)।',
      '**Share Certificate / प्रमाणपत्र** या **PDF** बटन दबाएँ।',
      'प्रमाणपत्र समिति व सदस्य विवरण सहित डाउनलोड हो जाता है।',
    ],
    commonMistakes: [
      'शेयर संख्या सीधे रजिस्टर में बदलने की कोशिश — शेयर पूँजी Members/receipt से जुड़ती है; वहीं से सुधारें।',
    ],
    faqs: [
      { q: 'शेयर पूँजी यहाँ से बदल सकते हैं?', a: 'सीधे नहीं — यह सदस्य की शेयर पूँजी entry से जुड़ती है, ताकि रजिस्टर और लेखा एक जैसे रहें।' },
      { q: 'नए सदस्य का प्रमाणपत्र कब मिलेगा?', a: 'सदस्य जुड़ते (और अप्रूव होते) ही उसकी शेयर पूँजी रजिस्टर में आ जाती है, फिर प्रमाणपत्र निकाल सकते हैं।' },
    ],
    deepLink: { route: '/share-register', label: 'SahakarLekha में Share Certificate निकालें' },
    guideSlug: 'member-management',
    related: ['add-member', 'distribute-profit'],
  },
  {
    slug: 'distribute-profit',
    metaTitle: 'लाभ वितरण (Profit Distribution) कैसे करें — सहकारी समिति | SahakarLekha',
    metaDescription: 'साल के शुद्ध लाभ को रिज़र्व फंड, लाभांश व अन्य निधियों में बायलॉज़ अनुसार बाँटना — appropriation voucher सहित।',
    category: 'वर्ष-अंत',
    title: 'लाभ वितरण (Profit Distribution) कैसे करें',
    intent: 'labh vitran kaise kare',
    difficulty: 'advanced',
    estTime: '5 मिनट',
    tldr: 'Profit Distribution पेज खोलें → शुद्ध लाभ अपने-आप आता है → रिज़र्व फंड, लाभांश व अन्य निधियों में बायलॉज़ अनुसार बाँटें → सेव। appropriation voucher बन जाता है।',
    prerequisites: [
      { label: 'साल बंद (year-end) की ओर बढ़ें व शुद्ध लाभ पक्का कर लें', slug: 'view-profit-loss' },
    ],
    steps: [
      'मेन्यू से **Profit Distribution (लाभ वितरण)** पेज खोलें।',
      'साल का **शुद्ध लाभ** अपने-आप आ जाता है (आय-व्यय से)।',
      'अपनी समिति की **उपविधि (bye-laws)** अनुसार हिस्से भरें — रिज़र्व फंड, सहकारी शिक्षा निधि, लाभांश आदि।',
      'बचा हुआ अधिशेष अगले साल आगे बढ़ता (carry-forward) है।',
      '**सेव** करें — वितरण का appropriation voucher अपने-आप बन जाता है।',
    ],
    commonMistakes: [
      'रिज़र्व फंड में क़ानूनी न्यूनतम हिस्सा डालना भूल जाना — यह उपविधि/अधिनियम अनुसार अनिवार्य होता है (दर राज्य अनुसार)।',
      'घाटे के साल में वितरण करना — घाटा हो तो वितरण नहीं होता; वह आगे समायोजित होता है।',
    ],
    faqs: [
      { q: 'कितना हिस्सा रिज़र्व में जाए?', a: 'यह आपकी उपविधि व राज्य सहकारी अधिनियम तय करता है — app जगह देता है, पर दर आप अपने नियमों अनुसार भरें।' },
      { q: 'क्या वितरण का voucher अलग बनाना होगा?', a: 'नहीं — सेव करते ही appropriation voucher अपने-आप बन जाता है।' },
    ],
    deepLink: { route: '/surplus-appropriation', label: 'SahakarLekha में लाभ विनियोजन करें' },
    guideSlug: 'profit-distribution',
    related: ['view-profit-loss', 'view-balance-sheet'],
  },
  {
    slug: 'link-accounting-firm',
    metaTitle: 'CA या accountant की firm को समिति से कैसे जोड़ें और हटाएँ | SahakarLekha',
    metaDescription: 'समिति का Admin बाहरी accountant, CA या advocate की firm को code से कैसे जोड़े, लेखन या ऑडिट कैसे चुने और firm को तुरंत कैसे हटाए।',
    category: 'सेटिंग्स',
    title: 'CA या accountant की firm को कैसे जोड़ें और हटाएँ',
    intent: 'ca ya accountant ko samiti me kaise jode',
    difficulty: 'beginner',
    estTime: '3 मिनट',
    tldr: 'Firm से उसका code लें → "उपयोगकर्ता प्रबंधन" → "Firm जोड़ें" → code डालें → लेखन या ऑडिट चुनें → अनुमति दें। जब चाहें वहीं से "हटाएँ" दबाएँ, पहुँच उसी समय बंद। यह सुविधा अभी चुनी हुई firm के साथ परीक्षण में है।',
    prerequisites: [{ label: 'यह काम सिर्फ़ समिति का Admin कर सकता है' }],
    steps: [
      'Firm से उसका **code** लें। Firm के मालिक को यह अपने login पर "समिति जोड़ें" में दिखता है।',
      'मेन्यू से **"उपयोगकर्ता प्रबंधन"** खोलें और "जुड़ी हुई firm" में **"Firm जोड़ें"** दबाएँ।',
      'Code डालकर **"आगे बढ़ें"** दबाएँ। Firm का नाम दिखेगा, जाँच लें कि यह वही firm है जिसे आप काम दे रहे हैं।',
      '"Firm क्या करेगी?" में **लेखन** (एंट्री, सुधार और रिपोर्ट) या **ऑडिट** (देखना, रिपोर्ट और आपत्ति) चुनें। एक firm दोनों नहीं कर सकती।',
      'अनुमति के शब्द पढ़ें, सही का निशान लगाएँ और **"Firm जोड़ें"** दबाएँ।',
      'हटाने के लिए उसी सूची में firm के सामने **"हटाएँ"** दबाएँ। पहुँच उसी समय बंद होती है; firm का किया काम और सारा डेटा समिति के पास रहता है।',
    ],
    commonMistakes: [
      'Firm को समिति का Admin login दे देना। ऐसा न करें: firm अपने login से काम करती है और समिति का password नहीं माँगती।',
      'जिस firm ने खाते लिखे, उसी से उन सालों का ऑडिट करवाना।',
    ],
    faqs: [
      { q: 'क्या firm समिति का डेटा मिटा सकती है?', a: 'नहीं। Firm किसी register की पंक्ति नहीं मिटा सकती, साल lock नहीं कर सकती और user नहीं जोड़ सकती।' },
      { q: 'क्या firm हमारे users की गिनती में आती है?', a: 'नहीं। Firm के लोग आपके प्लान की user सीमा में नहीं गिने जाते।' },
      { q: 'कैसे पता चले कि firm ने समिति कब खोली?', a: 'Audit Trail में दर्ज होता है कि firm के किस व्यक्ति ने समिति कब खोली।' },
    ],
    troubleshooting: [
      { problem: '"Firm जोड़ें" नहीं दिख रहा।', fix: 'यह सुविधा अभी चुनी हुई firm के साथ परीक्षण में है, इसलिए हर समय चालू नहीं रहती। यह भी देखें कि आप Admin के login में हैं।' },
      { problem: '"इस code की कोई firm नहीं मिली" लिखा आया।', fix: 'Firm से code दोबारा पूछें। एक घंटे में 10 गलत code के बाद एक घंटा रुकना पड़ता है।' },
      { problem: '"यह firm पहले से जुड़ी है" लिखा आया।', fix: 'Firm सूची में पहले से है। काम का प्रकार (लेखन या ऑडिट) बदलना हो तो पहले उसे "हटाएँ" से हटाएँ, फिर दोबारा जोड़ें।' },
    ],
    updated: '2026-12-19',
    deepLink: { route: '/user-management', label: 'SahakarLekha में Firm जोड़ें' },
    guideSlug: 'data-security-and-backup',
    related: ['user-permissions', 'audit-report', 'firm-many-societies'],
  },
  {
    slug: 'firm-many-societies',
    metaTitle: 'एक login से कई समितियों के खाते कैसे सँभालें: CA और accountant | SahakarLekha',
    metaDescription: 'CA, accountant और advocate की firm एक login से कई सहकारी समितियाँ कैसे खोले, नई समिति कैसे बनाए और अपने staff को समितियाँ कैसे दे।',
    category: 'CA और accountant firm',
    title: 'Firm एक login से कई समितियाँ कैसे सँभाले',
    intent: 'ek login se kai samiti ka khata',
    difficulty: 'intermediate',
    estTime: '5 मिनट',
    tldr: 'Firm के login में "मेरी समितियाँ" खोलें → समिति पर दबाएँ → काम करें → ऊपर "समिति बदलें"। मालिक "Staff जोड़ें" से लोगों को न्योता देता है और तय करता है कि कौन किस समिति में काम करे। यह सुविधा अभी चुनी हुई firm के साथ परीक्षण में है।',
    prerequisites: [
      { label: 'Firm का login, जो अभी सहकार लेखा support बनाता है' },
      { label: 'फ़ोन में Google Authenticator जैसी app, क्योंकि 2FA ज़रूरी है' },
    ],
    steps: [
      'Firm के ईमेल से login करें और app का **6 अंकों का कोड** डालें। पहली बार QR scan करके 2FA लगाएँ और recovery कोड लिखकर सुरक्षित रखें।',
      '**"मेरी समितियाँ"** में हर समिति की आख़िरी एंट्री, इस महीने के वाउचर, रुकी मंज़ूरी, खुली आपत्तियाँ और प्लान दिखता है। जिसमें सबसे ज़्यादा दिन से एंट्री नहीं हुई, वह सबसे ऊपर है।',
      'समिति पर दबाकर उसे खोलें। दूसरी समिति में जाने के लिए ऊपर **"समिति बदलें"** दबाएँ। एक बार में एक ही समिति खुलती है।',
      'समिति पहले से सहकार लेखा पर है तो **"समिति जोड़ें"** में दिख रहा code उसके Admin को दें। Admin ही firm को जोड़ता है।',
      'समिति नई है तो **"नई समिति बनाएँ"** दबाएँ और पदाधिकारी का अपना ईमेल दें। न्योता स्वीकार करके वही Admin बनता है। तब तक 30 दिन आप एंट्री और opening balance भर सकते हैं।',
      'Staff के लिए मालिक **"Staff जोड़ें"** दबाकर नाम और ईमेल दे। वह व्यक्ति ईमेल के link से password बनाता है।',
      'Staff के नाम पर **"समितियाँ चुनें"** दबाएँ और निशान लगाएँ। नए staff के पास शुरू में कोई समिति नहीं होती।',
    ],
    commonMistakes: [
      'पूरी firm का एक ही login चलाना। हर व्यक्ति का अपना login बनाएँ, तभी पता चलेगा कि एंट्री किसने की।',
      'नई समिति में पदाधिकारी की जगह firm का अपना ईमेल देना। समिति का Admin समिति का ही व्यक्ति होना चाहिए।',
    ],
    faqs: [
      { q: 'Staff काम छोड़ दे तो क्या करें?', a: '"Login बंद करें" दबाएँ। वह उसी समय हर समिति से बाहर हो जाता है। उसकी की हुई एंट्री बनी रहती है।' },
      { q: 'Staff का फ़ोन खो जाए तो?', a: 'उसके पास recovery कोड हो तो वह उसी से login कर सकता है। न हो तो मालिक "2FA दोबारा शुरू करें" दबाए; फिर staff logout करके password से login करे और नए फ़ोन पर 2FA लगाए।' },
      { q: 'एक firm में कितने staff हो सकते हैं?', a: 'अभी 10 तक। भेजे हुए न्योते भी इसी में गिने जाते हैं।' },
    ],
    troubleshooting: [
      { problem: '"दूसरे tab में दूसरी समिति खुली है" लिखा आया।', fix: 'एक बार में एक ही समिति खुलती है, ताकि एंट्री गलत समिति में न जाए। जिस tab में काम करना है, उसी में समिति दोबारा खोलें।' },
      { problem: '"इस समिति में आपकी पहुँच बंद है" लिखा आया।', fix: 'समिति ने firm को हटाया है, या firm की पहुँच अभी रोकी गई है। पहले सेव किया काम समिति के पास सुरक्षित है। समिति के Admin से बात करें।' },
      { problem: 'Staff को "अभी आपको कोई समिति नहीं दी गई है" दिख रहा है।', fix: 'मालिक अपने login में उस staff के नाम पर "समितियाँ चुनें" दबाकर समिति दे।' },
    ],
    updated: '2026-12-19',
    deepLink: { route: '/firm', label: 'Firm के login में जाएँ' },
    related: ['link-accounting-firm', 'opening-balances', 'first-voucher'],
  },
];

/* Content refresh 2026-10-04: steps re-checked against the app's real screens, plus troubleshooting.
   Merged by slug from extras.ts so the base task list stays readable. */
export const HELP_TASKS: HelpTask[] = BASE_TASKS.map((t) => {
  const x = HELP_EXTRAS[t.slug];
  if (!x) return t;
  const drop = new Set(x.dropFaqs ?? []);
  const faqs = [...(t.faqs ?? []).filter((f) => !drop.has(f.q)), ...(x.faqs ?? [])]
    .filter((f, i, arr) => arr.findIndex((g) => g.q === f.q) === i);
  return {
    ...t,
    tldr: x.tldr ?? t.tldr,
    steps: x.steps,
    commonMistakes: x.commonMistakes ?? t.commonMistakes,
    troubleshooting: x.troubleshooting,
    faqs,
    updated: t.updated ?? HELP_UPDATED,
  };
});

export function findHelpTask(slug: string): HelpTask | null {
  return HELP_TASKS.find((t) => t.slug === slug) ?? null;
}

/**
 * Contextual help: the task whose deep-link points at this app route (the reverse
 * of the PLG CTA). Lets an in-app screen link OUT to its matching how-to, closing
 * the acquisition↔activation↔support loop from one place (no per-page edits).
 */
export function helpForRoute(pathname: string): HelpTask | null {
  // Match the task whose deep-link route is the current route or a parent of it
  // (so `/members/123` and `/vouchers` sub-routes still resolve). Query strings
  // are already excluded from react-router's location.pathname. When several
  // tasks match, prefer the most specific (longest) route.
  const matches = HELP_TASKS.filter(
    (t) => pathname === t.deepLink.route || pathname.startsWith(t.deepLink.route + '/'),
  );
  if (matches.length === 0) return null;
  return matches.reduce((best, t) =>
    t.deepLink.route.length > best.deepLink.route.length ? t : best,
  );
}

/** Distinct categories in first-seen order, for the hub. */
export const HELP_CATEGORIES: string[] = HELP_TASKS.reduce<string[]>((acc, t) => {
  if (!acc.includes(t.category)) acc.push(t.category);
  return acc;
}, []);

export function relatedHelpTasks(slug: string): HelpTask[] {
  const self = findHelpTask(slug);
  if (!self?.related) return [];
  return self.related.map(findHelpTask).filter((t): t is HelpTask => !!t);
}
