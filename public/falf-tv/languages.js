/*!
 * FALF TV languages: a language menu for https://www.falf.tv
 *
 * Adds Kiswahili, العربية (Arabic), Hausa, አማርኛ (Amharic) and Yorùbá, the
 * five most-spoken languages in Africa (first and second language speakers),
 * Français and Português, and Igbo, beside English. Picking one translates the
 * site's own words: menus, buttons, the sign-in box, the player and the
 * footer. Chat messages and programme titles stay as they were written.
 *
 * For a programme that NeoLinguaMeet also carries, a "Listen in …" button
 * opens the NeoLinguaMeet player on that language: the French, Portuguese
 * or Arabic interpreter, or live captions read aloud in Kiswahili, Hausa
 * or Igbo.
 * In Kiswahili, Hausa and Igbo the live captions also show on falf.tv's own
 * player, over the picture, and are read aloud while the programme's sound
 * dips under them: Igbo in a natural Igbo voice (Spitch, made by
 * NeoLinguaMeet's /api/video/speak), the others by the browser, as is Igbo
 * when no natural voice can be had. A "Read aloud" button beside the menu
 * turns the voice off and on.
 * Amharic and Yorùbá have no live captions yet (the translation service has
 * no Amharic or Yorùbá), so for them only the page is translated.
 *
 * Paste before </body> on every page (or only on tv.php):
 *
 *   <script src="https://neolinguameet.com/falf-tv/languages.js" data-room="fala2026" defer></script>
 *
 * Optional attributes on the script tag:
 *   data-room    NeoLinguaMeet room carrying today's programme, e.g. "fala2026".
 *                Without it there is no "Listen in …" button.
 *   data-target  CSS selector of the element to put the menu in. Default: the
 *                live player's status bar on tv.php, else a small button at
 *                the bottom left of the page.
 *   data-base    NeoLinguaMeet's address (default https://neolinguameet.com).
 *   data-captions  The live captions service (default
 *                https://translate.neoconference.app), or "off" for none on
 *                the page.
 *
 * The file may also be copied to falf.tv's own server and loaded from there.
 * It sends nothing about viewers: the choice is kept in this browser only
 * (localStorage "falftv:lang"). Captions are read from the captions service
 * while a caption language is chosen. A link can pick the language:
 * tv.php?lang=sw.
 * window.FalfTvLanguages.set("ha") changes it from other scripts.
 *
 * Translations: written for FALF TV on 19 Dec 2026 (Igbo added the same
 * day); worth a read by a native
 * speaker of each language. Add a phrase by adding a row to ROWS (English
 * first, exactly as the page shows it).
 */
(function () {
  "use strict";

  var w = typeof window !== "undefined" ? window : {};
  if (w.FalfTvLanguages) return;

  /* ---------------------------------------------------------------- data */

  var LANGS = [
    { code: "en", name: "English" },
    { code: "sw", name: "Kiswahili", listen: true, captions: true },
    { code: "ar", name: "العربية", dir: "rtl", listen: true },
    { code: "ha", name: "Hausa", listen: true, captions: true },
    { code: "am", name: "አማርኛ" },
    { code: "yo", name: "Yorùbá" },
    { code: "ig", name: "Igbo", listen: true, captions: true, natural: true },
    { code: "fr", name: "Français", listen: true },
    { code: "pt", name: "Português", listen: true },
  ];
  var CODES = ["sw", "ar", "ha", "am", "yo", "fr", "pt", "ig"];

  // The menu's own words.
  var UI = {
    en: { language: "Language", listen: "", listenNote: "" },
    sw: {
      language: "Lugha",
      listen: "Sikiliza kwa Kiswahili",
      listenNote: "Manukuu mubashara kwenye NeoLinguaMeet (kichupo kipya)",
      voice: "Soma kwa sauti",
    },
    ar: {
      language: "اللغة",
      listen: "استمع بالعربية",
      listenNote: "ترجمة فورية على NeoLinguaMeet (علامة تبويب جديدة)",
    },
    ha: {
      language: "Harshe",
      listen: "Saurara da Hausa",
      listenNote: "Rubutun fassara kai tsaye a NeoLinguaMeet (sabon shafi)",
      voice: "Karanta da murya",
    },
    am: { language: "ቋንቋ", listen: "", listenNote: "" },
    yo: { language: "Èdè", listen: "", listenNote: "" },
    fr: {
      language: "Langue",
      listen: "Écouter en français",
      listenNote: "Interprète en direct sur NeoLinguaMeet (nouvel onglet)",
    },
    pt: {
      language: "Idioma",
      listen: "Ouvir em português",
      listenNote: "Intérprete em direto no NeoLinguaMeet (novo separador)",
    },
    ig: {
      language: "Asụsụ",
      listen: "Gee ntị n'Igbo",
      listenNote: "Ederede ntụgharị ozugbo na NeoLinguaMeet (taabụ ọhụrụ)",
      voice: "Gụọ ya n'olu",
    },
  };

  // [English, Kiswahili, Arabic, Hausa, Amharic, Yorùbá, Français, Português, Igbo]
  var ROWS = [
    // Header, menu and top bar
    ["Skip to content", "Ruka hadi maudhui", "انتقل إلى المحتوى", "Tsallaka zuwa abun ciki", "ወደ ይዘቱ ይዝለሉ", "Fo sí àkóónú", "Aller au contenu", "Saltar para o conteúdo", "Gaa n'ọdịnaya"],
    ["On air now. Watch live", "Tuko hewani sasa. Tazama mubashara", "على الهواء الآن. شاهد البث المباشر", "Muna kan iska yanzu. Kalli kai tsaye", "አሁን በአየር ላይ ነው። በቀጥታ ይመልከቱ", "A wà lórí afẹ́fẹ́ báyìí. Wò ó láàyè", "En direct maintenant. Regarder en direct", "Em direto agora. Veja em direto", "Anyị nọ n'ikuku ugbu a. Kirie ya ndụ"],
    ["Follow us", "Tufuate", "تابعونا", "Ku biyo mu", "ይከተሉን", "Tẹ̀lé wa", "Suivez-nous", "Siga-nos", "Soro anyị"],
    ["Menu", "Menyu", "القائمة", "Menu", "ምናሌ", "Àkójọ", "Menu", "Menu", "Menu"],
    ["Home", "Nyumbani", "الرئيسية", "Gida", "መነሻ", "Ilé", "Accueil", "Início", "Ụlọ"],
    ["Live TV", "TV Mubashara", "البث المباشر", "Talabijin Kai Tsaye", "ቀጥታ ቲቪ", "Tẹlifíṣọ̀n Láàyè", "TV en direct", "TV em direto", "TV Ndụ"],
    ["TV Schedule", "Ratiba ya TV", "جدول البرامج", "Jadawalin Shirye-shirye", "የቲቪ መርሐ ግብር", "Ètò Tẹlifíṣọ̀n", "Programme TV", "Programação", "Usoro Mmemme TV"],
    ["Categories", "Makundi", "الفئات", "Rukunoni", "ምድቦች", "Àwọn Ẹ̀ka", "Catégories", "Categorias", "Ngalaba"],
    ["About", "Kuhusu", "من نحن", "Game da mu", "ስለ እኛ", "Nípa wa", "À propos", "Sobre nós", "Banyere anyị"],
    ["Contact", "Wasiliana", "اتصل بنا", "Tuntuɓe mu", "ያግኙን", "Kàn sí wa", "Contact", "Contacto", "Kpọtụrụ anyị"],
    ["(opens in a new tab)", "(inafunguka kwenye kichupo kipya)", "(يفتح في علامة تبويب جديدة)", "(yana buɗewa a sabon shafi)", "(በአዲስ ትር ይከፈታል)", "(ó ń ṣí ní táàbù tuntun)", "(s'ouvre dans un nouvel onglet)", "(abre num novo separador)", "(na-emepe na taabụ ọhụrụ)"],
    ["Sign in", "Ingia", "تسجيل الدخول", "Shiga", "ይግቡ", "Wọlé", "Se connecter", "Entrar", "Banye"],
    ["Watch Live", "Tazama Mubashara", "شاهد مباشرة", "Kalli Kai Tsaye", "በቀጥታ ይመልከቱ", "Wò ó Láàyè", "Regarder en direct", "Ver em direto", "Kirie Ndụ"],
    ["Watch FALF TV live", "Tazama FALF TV mubashara", "شاهد FALF TV مباشرة", "Kalli FALF TV kai tsaye", "FALF TVን በቀጥታ ይመልከቱ", "Wo FALF TV láàyè", "Regarder FALF TV en direct", "Ver a FALF TV em direto", "Kirie FALF TV ndụ"],
    ["Open menu", "Fungua menyu", "افتح القائمة", "Buɗe menu", "ምናሌውን ክፈት", "Ṣí àkójọ", "Ouvrir le menu", "Abrir o menu", "Mepee menu"],
    ["Close", "Funga", "إغلاق", "Rufe", "ዝጋ", "Padé", "Fermer", "Fechar", "Mechie"],
    ["Back to top", "Rudi juu", "العودة إلى الأعلى", "Koma sama", "ወደ ላይ ተመለስ", "Padà sí òkè", "Retour en haut", "Voltar ao topo", "Laghachi n'elu"],

    // Sign-in box
    ["Welcome to FALF TV", "Karibu FALF TV", "مرحبًا بك في FALF TV", "Barka da zuwa FALF TV", "ወደ FALF TV እንኳን በደህና መጡ", "Ẹ kú àbọ̀ sí FALF TV", "Bienvenue sur FALF TV", "Bem-vindo à FALF TV", "Nnọọ na FALF TV"],
    ["Sign in to watch live, join the chat and comment.", "Ingia ili utazame mubashara, ujiunge na gumzo na utoe maoni.", "سجّل الدخول لمشاهدة البث المباشر والانضمام إلى الدردشة والتعليق.", "Shiga don kallon kai tsaye, shiga hira da yin sharhi.", "በቀጥታ ለመመልከት፣ ውይይቱን ለመቀላቀል እና አስተያየት ለመስጠት ይግቡ።", "Wọlé láti wò ó láàyè, darapọ̀ mọ́ ìjíròrò kí o sì sọ èrò rẹ.", "Connectez-vous pour regarder en direct, rejoindre le chat et commenter.", "Entre para ver em direto, participar no chat e comentar.", "Banye ka ị kirie ndụ, sonye na mkparịta ụka ma kwuo okwu gị."],
    ["Continue with KingsChat", "Endelea na KingsChat", "المتابعة باستخدام KingsChat", "Ci gaba da KingsChat", "በKingsChat ይቀጥሉ", "Tẹ̀síwájú pẹ̀lú KingsChat", "Continuer avec KingsChat", "Continuar com o KingsChat", "Gaa n'ihu na KingsChat"],
    ["or sign in with email", "au ingia kwa barua pepe", "أو سجّل الدخول بالبريد الإلكتروني", "ko shiga da imel", "ወይም በኢሜይል ይግቡ", "tàbí wọlé pẹ̀lú í-meèlì", "ou connectez-vous par e-mail", "ou entre com o e-mail", "ma ọ bụ banye site na email"],
    ["Full name", "Jina kamili", "الاسم الكامل", "Cikakken suna", "ሙሉ ስም", "Orúkọ kíkún", "Nom complet", "Nome completo", "Aha zuru ezu"],
    ["Enter your full name", "Andika jina lako kamili", "أدخل اسمك الكامل", "Rubuta cikakken sunanka", "ሙሉ ስምዎን ያስገቡ", "Kọ orúkọ rẹ kíkún", "Saisissez votre nom complet", "Escreva o seu nome completo", "Dee aha gị zuru ezu"],
    ["Email address", "Anwani ya barua pepe", "البريد الإلكتروني", "Adireshin imel", "የኢሜይል አድራሻ", "Àdírẹ́sì í-meèlì", "Adresse e-mail", "Endereço de e-mail", "Adreesị email"],
    ["We will email you a one-time code. No password needed.", "Tutakutumia msimbo wa mara moja kwa barua pepe. Hakuna nenosiri linalohitajika.", "سنرسل إليك رمزًا لمرة واحدة عبر البريد الإلكتروني. لا حاجة إلى كلمة مرور.", "Za mu aiko maka da lambar shiga ta lokaci ɗaya ta imel. Ba a buƙatar kalmar sirri.", "የአንድ ጊዜ ኮድ በኢሜይል እንልክልዎታለን። የይለፍ ቃል አያስፈልግም።", "A ó fi kóòdù ìgbà-kan ránṣẹ́ sí í-meèlì rẹ. O kò nílò ọ̀rọ̀ aṣínà.", "Nous vous enverrons un code à usage unique par e-mail. Aucun mot de passe n'est nécessaire.", "Enviaremos um código de utilização única para o seu e-mail. Não precisa de palavra-passe.", "Anyị ga-ezitere gị koodu otu oge site na email. Ọ dịghị mkpa paswọọdụ."],
    ["Opening KingsChat...", "Inafungua KingsChat...", "جارٍ فتح KingsChat...", "Ana buɗe KingsChat...", "KingsChat በመክፈት ላይ...", "Ó ń ṣí KingsChat...", "Ouverture de KingsChat...", "A abrir o KingsChat...", "Na-emepe KingsChat..."],
    ["Connecting to KingsChat...", "Inaunganisha na KingsChat...", "جارٍ الاتصال بـ KingsChat...", "Ana haɗawa da KingsChat...", "ከKingsChat ጋር በመገናኘት ላይ...", "Ó ń so pọ̀ mọ́ KingsChat...", "Connexion à KingsChat...", "A ligar ao KingsChat...", "Na-ejikọ na KingsChat..."],
    ["Popups are blocked. Please allow popups and try again.", "Madirisha ibukizi yamezuiwa. Tafadhali yaruhusu kisha ujaribu tena.", "النوافذ المنبثقة محظورة. يُرجى السماح بها والمحاولة مرة أخرى.", "An toshe tagogin da ke fitowa. Da fatan za a ba su izini a sake gwadawa.", "ብቅ-ባይ መስኮቶች ታግደዋል። እባክዎ ይፍቀዱ እና እንደገና ይሞክሩ።", "A ti dí àwọn fèrèsé agbéjáde. Jọ̀wọ́ gbà wọ́n láàyè kí o sì tún gbìyànjú.", "Les fenêtres pop-up sont bloquées. Autorisez-les et réessayez.", "As janelas pop-up estão bloqueadas. Permita-as e tente novamente.", "Egbochiri windo ndị na-apụta. Biko kwe ka ha pụta ma nwaa ọzọ."],
    ["KingsChat window closed. You can try again.", "Dirisha la KingsChat limefungwa. Unaweza kujaribu tena.", "أُغلقت نافذة KingsChat. يمكنك المحاولة مرة أخرى.", "An rufe tagar KingsChat. Za ka iya sake gwadawa.", "የKingsChat መስኮት ተዘግቷል። እንደገና መሞከር ይችላሉ።", "Fèrèsé KingsChat ti padé. O lè tún gbìyànjú.", "La fenêtre KingsChat a été fermée. Vous pouvez réessayer.", "A janela do KingsChat foi fechada. Pode tentar novamente.", "Emechiela windo KingsChat. Ị nwere ike ịnwa ọzọ."],
    ["KingsChat login failed. Please try again.", "Kuingia kwa KingsChat kumeshindikana. Tafadhali jaribu tena.", "فشل تسجيل الدخول عبر KingsChat. يُرجى المحاولة مرة أخرى.", "Shiga ta KingsChat bai yi nasara ba. Da fatan a sake gwadawa.", "በKingsChat መግባት አልተሳካም። እባክዎ እንደገና ይሞክሩ።", "Wíwọlé pẹ̀lú KingsChat kò yọrí sí rere. Jọ̀wọ́ tún gbìyànjú.", "La connexion KingsChat a échoué. Veuillez réessayer.", "O início de sessão com o KingsChat falhou. Tente novamente.", "Ịbanye site na KingsChat agaghị nke ọma. Biko nwaa ọzọ."],
    ["Verifying...", "Inathibitisha...", "جارٍ التحقق...", "Ana tantancewa...", "በማረጋገጥ ላይ...", "Ó ń ṣàyẹ̀wò...", "Vérification...", "A verificar...", "Na-enyocha..."],
    ["Verifying your KingsChat account...", "Inathibitisha akaunti yako ya KingsChat...", "جارٍ التحقق من حسابك على KingsChat...", "Ana tantance asusunka na KingsChat...", "የKingsChat መለያዎን በማረጋገጥ ላይ...", "Ó ń ṣàyẹ̀wò àkáǹtì KingsChat rẹ...", "Vérification de votre compte KingsChat...", "A verificar a sua conta KingsChat...", "Na-enyocha akaụntụ KingsChat gị..."],
    ["Signed in", "Umeingia", "تم تسجيل الدخول", "An shiga", "ገብተዋል", "O ti wọlé", "Connecté", "Sessão iniciada", "Ịbanyela"],
    ["KingsChat connected. Redirecting...", "KingsChat imeunganishwa. Inakuelekeza...", "تم ربط KingsChat. جارٍ التحويل...", "An haɗa KingsChat. Ana tura ka...", "KingsChat ተገናኝቷል። በማዘዋወር ላይ...", "KingsChat ti so pọ̀. Ó ń darí rẹ...", "KingsChat connecté. Redirection...", "KingsChat ligado. A redirecionar...", "Ejikọọla KingsChat. Na-eduga gị..."],
    ["KingsChat login could not be completed.", "Kuingia kwa KingsChat hakukukamilika.", "تعذّر إكمال تسجيل الدخول عبر KingsChat.", "Ba a iya kammala shiga ta KingsChat ba.", "በKingsChat መግባቱ ሊጠናቀቅ አልቻለም።", "Wíwọlé pẹ̀lú KingsChat kò parí.", "La connexion KingsChat n'a pas pu aboutir.", "Não foi possível concluir o início de sessão com o KingsChat.", "Enweghị ike imecha ịbanye site na KingsChat."],
    ["Could not verify KingsChat login. Please try again.", "Imeshindwa kuthibitisha kuingia kwa KingsChat. Tafadhali jaribu tena.", "تعذّر التحقق من تسجيل الدخول عبر KingsChat. يُرجى المحاولة مرة أخرى.", "Ba a iya tantance shigar KingsChat ba. Da fatan a sake gwadawa.", "የKingsChat መግቢያን ማረጋገጥ አልተቻለም። እባክዎ እንደገና ይሞክሩ።", "A kò lè ṣàyẹ̀wò wíwọlé KingsChat. Jọ̀wọ́ tún gbìyànjú.", "Impossible de vérifier la connexion KingsChat. Veuillez réessayer.", "Não foi possível verificar o início de sessão com o KingsChat. Tente novamente.", "Enweghị ike inyocha ịbanye KingsChat. Biko nwaa ọzọ."],

    // Live player and chat
    ["Live now", "Mubashara sasa", "مباشر الآن", "Kai tsaye yanzu", "አሁን በቀጥታ", "Láàyè báyìí", "En direct", "Em direto", "Ndụ ugbu a"],
    ["STREAMING NOW", "INARUSHWA SASA", "يُبث الآن", "ANA WATSAWA YANZU", "አሁን በመተላለፍ ላይ", "Ó Ń LỌ LỌ́WỌ́ BÁYÌÍ", "EN DIFFUSION", "EM TRANSMISSÃO", "NA-AGBASA UGBU A"],
    ["Sign in to watch live", "Ingia ili utazame mubashara", "سجّل الدخول لمشاهدة البث المباشر", "Shiga don kallon kai tsaye", "በቀጥታ ለመመልከት ይግቡ", "Wọlé láti wò ó láàyè", "Connectez-vous pour regarder en direct", "Entre para ver em direto", "Banye ka ị kirie ndụ"],
    ["It is free. Sign in with KingsChat or your email to watch and join the chat.", "Ni bure. Ingia kwa KingsChat au barua pepe yako ili utazame na ujiunge na gumzo.", "إنه مجاني. سجّل الدخول عبر KingsChat أو بريدك الإلكتروني للمشاهدة والانضمام إلى الدردشة.", "Kyauta ne. Shiga da KingsChat ko imel ɗinka don kallo da shiga hira.", "ነጻ ነው። ለመመልከት እና ውይይቱን ለመቀላቀል በKingsChat ወይም በኢሜይልዎ ይግቡ።", "Ọ̀fẹ́ ni. Wọlé pẹ̀lú KingsChat tàbí í-meèlì rẹ láti wò ó kí o sì darapọ̀ mọ́ ìjíròrò.", "C'est gratuit. Connectez-vous avec KingsChat ou votre e-mail pour regarder et rejoindre le chat.", "É grátis. Entre com o KingsChat ou o seu e-mail para ver e participar no chat.", "Ọ bụ n'efu. Banye site na KingsChat ma ọ bụ email gị ka ị kirie ma sonye na mkparịta ụka."],
    ["Sign in to watch", "Ingia ili utazame", "سجّل الدخول للمشاهدة", "Shiga don kallo", "ለመመልከት ይግቡ", "Wọlé láti wò ó", "Se connecter pour regarder", "Entrar para ver", "Banye ka ị kirie"],
    ["Live Chat", "Gumzo Mubashara", "الدردشة المباشرة", "Hira Kai Tsaye", "ቀጥታ ውይይት", "Ìjíròrò Láàyè", "Chat en direct", "Chat em direto", "Mkparịta Ụka Ndụ"],
    ["online", "mtandaoni", "متصل", "a kan layi", "በመስመር ላይ", "lórí ayélujára", "en ligne", "online", "n'ịntanetị"],
    ["Sign in to join the chat", "Ingia ili ujiunge na gumzo", "سجّل الدخول للانضمام إلى الدردشة", "Shiga don shiga hira", "ውይይቱን ለመቀላቀል ይግቡ", "Wọlé láti darapọ̀ mọ́ ìjíròrò", "Connectez-vous pour rejoindre le chat", "Entre para participar no chat", "Banye ka ị sonye na mkparịta ụka"],
    ["Sign in to chat...", "Ingia ili kuzungumza...", "سجّل الدخول للدردشة...", "Shiga don yin hira...", "ለመወያየት ይግቡ...", "Wọlé láti bá wa sọ̀rọ̀...", "Connectez-vous pour discuter...", "Entre para conversar...", "Banye ka ị kparịta ụka..."],
    ["Send", "Tuma", "إرسال", "Aika", "ላክ", "Fi ránṣẹ́", "Envoyer", "Enviar", "Zipu"],

    // Share box
    ["Connect Others", "Unganisha Wengine", "اربط الآخرين", "Haɗa Wasu", "ሌሎችን ያገናኙ", "So Àwọn Míràn Pọ̀", "Invitez d'autres personnes", "Convide outras pessoas", "Jikọọ Ndị Ọzọ"],
    ["Share FALF TV with your family and friends.", "Shiriki FALF TV na familia na marafiki zako.", "شارك FALF TV مع عائلتك وأصدقائك.", "Raba FALF TV da iyalanka da abokanka.", "FALF TVን ከቤተሰብዎ እና ከጓደኞችዎ ጋር ያጋሩ።", "Pín FALF TV pẹ̀lú ẹbí àti àwọn ọ̀rẹ́ rẹ.", "Partagez FALF TV avec votre famille et vos amis.", "Partilhe a FALF TV com a sua família e os seus amigos.", "Kesaa FALF TV na ezinụlọ gị na ndị enyi gị."],
    ["Copy Link", "Nakili Kiungo", "نسخ الرابط", "Kwafi Hanyar", "ሊንኩን ቅዳ", "Ṣẹ̀dà Ìjápọ̀", "Copier le lien", "Copiar ligação", "Detuo Njikọ"],
    ["Copied!", "Imenakiliwa!", "تم النسخ!", "An kwafa!", "ተቀድቷል!", "A ti ṣẹ̀dà rẹ̀!", "Copié !", "Copiado!", "E detuola!"],

    // Partner band and footer
    ["Partner with us", "Shirikiana nasi", "كن شريكًا معنا", "Yi haɗin gwiwa da mu", "ከእኛ ጋር ይተባበሩ", "Bá wa ṣe àjọṣepọ̀", "Devenez partenaire", "Seja nosso parceiro", "Soro anyị rụkọọ ọrụ"],
    ["Help us raise Africa's next generation of leaders", "Tusaidie kulea kizazi kijacho cha viongozi wa Afrika", "ساعدنا في إعداد الجيل القادم من قادة أفريقيا", "Taimaka mana mu raya sabon ƙarni na shugabannin Afirka", "የአፍሪካን ቀጣይ ትውልድ መሪዎች እንድናፈራ ይርዱን", "Ràn wá lọ́wọ́ láti tọ́ ìran aṣáájú tí ń bọ̀ ní Áfíríkà", "Aidez-nous à former la prochaine génération de leaders africains", "Ajude-nos a formar a próxima geração de líderes de África", "Nyere anyị aka ịzụlite ọgbọ ndị ndu Afrịka na-esote"],
    ["Give Now", "Toa Sasa", "تبرّع الآن", "Ba da Gudummawa Yanzu", "አሁን ይለግሱ", "Ṣètọrẹ Báyìí", "Faire un don", "Doar agora", "Nye Onyinye Ugbu a"],
    ["Watch FALF TV", "Tazama FALF TV", "شاهد FALF TV", "Kalli FALF TV", "FALF TV ይመልከቱ", "Wo FALF TV", "Regarder FALF TV", "Ver a FALF TV", "Kirie FALF TV"],
    ["The broadcast home of the Future Africa Leaders Foundation. Live programmes, documentaries and the stories of godly young leaders transforming their communities, nations and the African continent.",
      "Nyumbani kwa matangazo ya Future Africa Leaders Foundation. Vipindi mubashara, makala na hadithi za viongozi vijana wacha Mungu wanaobadilisha jamii zao, mataifa yao na bara la Afrika.",
      "البيت الإعلامي لمؤسسة Future Africa Leaders Foundation. برامج مباشرة وأفلام وثائقية وقصص قادة شباب أتقياء يغيّرون مجتمعاتهم وأوطانهم والقارة الأفريقية.",
      "Gidan watsa shirye-shirye na Future Africa Leaders Foundation. Shirye-shirye kai tsaye, shirye-shiryen gaskiya da labaran matasa shugabanni masu tsoron Allah da ke canza al'ummominsu, ƙasashensu da nahiyar Afirka.",
      "የFuture Africa Leaders Foundation የስርጭት ቤት። ቀጥታ ፕሮግራሞች፣ ዘጋቢ ፊልሞች እና ማህበረሰቦቻቸውን፣ አገሮቻቸውን እና የአፍሪካን አህጉር የሚለውጡ እግዚአብሔርን የሚፈሩ ወጣት መሪዎች ታሪኮች።",
      "Ilé ìgbóhùnsáfẹ́fẹ́ ti Future Africa Leaders Foundation. Àwọn ètò láàyè, àwọn fíìmù àkọsílẹ̀ àti ìtàn àwọn ọ̀dọ́ aṣáájú olùbẹ̀rù Ọlọ́run tí ń yí àwùjọ wọn, orílẹ̀-èdè wọn àti ilẹ̀ Áfíríkà padà.", "La maison de diffusion de la Future Africa Leaders Foundation. Des programmes en direct, des documentaires et les histoires de jeunes leaders pieux qui transforment leurs communautés, leurs nations et le continent africain.", "A casa de transmissão da Future Africa Leaders Foundation. Programas em direto, documentários e as histórias de jovens líderes tementes a Deus que transformam as suas comunidades, nações e o continente africano.", "Ụlọ mgbasa ozi nke Future Africa Leaders Foundation. Mmemme ndụ, ihe nkiri akụkọ eziokwu na akụkọ ndị ntorobịa ndu na-atụ egwu Chineke na-agbanwe obodo ha, mba ha na kọntinent Afrịka."],
    ["Watch", "Tazama", "شاهد", "Kallo", "ይመልከቱ", "Wò ó", "Regarder", "Ver", "Kirie"],
    ["About FALF TV", "Kuhusu FALF TV", "عن FALF TV", "Game da FALF TV", "ስለ FALF TV", "Nípa FALF TV", "À propos de FALF TV", "Sobre a FALF TV", "Banyere FALF TV"],
    ["Popular Categories", "Makundi Maarufu", "الفئات الشائعة", "Shahararrun Rukunoni", "ታዋቂ ምድቦች", "Àwọn Ẹ̀ka Olókìkí", "Catégories populaires", "Categorias populares", "Ngalaba Ndị A Ma Ama"],
    ["Get In Touch", "Wasiliana Nasi", "تواصل معنا", "Tuntuɓe Mu", "ያግኙን", "Kàn sí Wa", "Nous contacter", "Contacte-nos", "Kpọtụrụ Anyị"],
    ["Address", "Anwani", "العنوان", "Adireshi", "አድራሻ", "Àdírẹ́sì", "Adresse", "Morada", "Adreesị"],
    ["Email", "Barua pepe", "البريد الإلكتروني", "Imel", "ኢሜይል", "Í-meèlì", "E-mail", "E-mail", "Email"],
    ["Phone", "Simu", "الهاتف", "Waya", "ስልክ", "Fóònù", "Téléphone", "Telefone", "Ekwentị"],
    ["Main website", "Tovuti kuu", "الموقع الرئيسي", "Babban shafin yanar gizo", "ዋና ድረ-ገጽ", "Ojú-òpó wẹ́ẹ̀bù àkọ́kọ́", "Site principal", "Site principal", "Weebụsaịtị bụ isi"],
    ["Lagos, Nigeria. Broadcasting to young leaders across Africa.", "Lagos, Nigeria. Tunarusha matangazo kwa viongozi vijana kote Afrika.", "لاغوس، نيجيريا. نبث للقادة الشباب في جميع أنحاء أفريقيا.", "Lagos, Najeriya. Muna watsa shirye-shirye ga matasa shugabanni a duk faɗin Afirka.", "ሌጎስ፣ ናይጄሪያ። በመላው አፍሪካ ላሉ ወጣት መሪዎች እናሰራጫለን።", "Èkó, Nàìjíríà. A ń gbé ètò jáde fún àwọn ọ̀dọ́ aṣáájú káàkiri Áfíríkà.", "Lagos, Nigeria. Diffusion pour les jeunes leaders de toute l'Afrique.", "Lagos, Nigéria. A transmitir para jovens líderes de toda a África.", "Lagos, Naịjirịa. Anyị na-agbasa mmemme nye ndị ntorobịa ndu n'Afrịka niile."],
  ];

  // Phrases with a part that changes ($1 is kept).
  var PATTERNS = [
    [
      /^© (\d{4}) Future Africa Leaders Foundation\. FALF TV\. All rights reserved\.$/,
      [
        "© $1 Future Africa Leaders Foundation. FALF TV. Haki zote zimehifadhiwa.",
        "© $1 Future Africa Leaders Foundation. FALF TV. جميع الحقوق محفوظة.",
        "© $1 Future Africa Leaders Foundation. FALF TV. Duk haƙƙoƙi an kiyaye su.",
        "© $1 Future Africa Leaders Foundation. FALF TV. መብቱ በሕግ የተጠበቀ ነው።",
        "© $1 Future Africa Leaders Foundation. FALF TV. Gbogbo ẹ̀tọ́ wà ní ìpamọ́.",
        "© $1 Future Africa Leaders Foundation. FALF TV. Tous droits réservés.",
        "© $1 Future Africa Leaders Foundation. FALF TV. Todos os direitos reservados.",
        "© $1 Future Africa Leaders Foundation. FALF TV. Ikike niile echekwara.",
      ],
    ],
  ];

  var MAP = {};
  ROWS.forEach(function (row) {
    MAP[norm(row[0])] = row;
  });

  function norm(s) {
    return String(s).replace(/\s+/g, " ").trim();
  }

  /** The phrase in `lang`, keeping the text's own leading and trailing spaces; null when unknown. */
  function lookup(text, lang) {
    var i = CODES.indexOf(lang);
    if (i < 0 || text == null) return null;
    var key = norm(text);
    if (!key) return null;
    var out = null;
    var row = MAP[key];
    if (row && row[i + 1]) out = row[i + 1];
    else {
      for (var p = 0; p < PATTERNS.length && out == null; p++) {
        if (PATTERNS[p][0].test(key)) out = key.replace(PATTERNS[p][0], PATTERNS[p][1][i]);
      }
    }
    if (out == null) return null;
    var lead = /^\s*/.exec(text)[0];
    var trail = /\s*$/.exec(text)[0];
    return lead + out + trail;
  }

  function langInfo(code) {
    for (var i = 0; i < LANGS.length; i++) if (LANGS[i].code === code) return LANGS[i];
    return null;
  }

  var api = {
    languages: LANGS.map(function (l) {
      return {
        code: l.code,
        name: l.name,
        listen: Boolean(l.listen),
        captions: Boolean(l.captions),
        natural: Boolean(l.natural),
      };
    }),
    rows: ROWS,
    lookup: lookup,
    get: function () {
      return current;
    },
    set: function (code) {
      setLang(code, true);
    },
  };
  w.FalfTvLanguages = api;

  var doc = w.document;
  if (!doc || !doc.documentElement) return; // loaded for its data only

  /* -------------------------------------------------------------- config */

  var script = doc.currentScript;
  function attr(name) {
    var v = script && script.getAttribute(name);
    return v ? v.trim() : "";
  }
  var base = attr("data-base");
  if (!base) {
    base = "https://neolinguameet.com";
    try {
      var src = script && script.src ? new URL(script.src) : null;
      if (src && /(^|\.)(neolinguameet\.com|neoconference\.app|localhost)$/.test(src.hostname)) base = src.origin;
    } catch (_e) {
      /* keep the default */
    }
  }
  base = base.replace(/\/+$/, "");
  var room = attr("data-room").replace(/[^a-zA-Z0-9._-]/g, "");
  var target = attr("data-target");
  // The translation worker's live captions (server-sent events, open to any
  // site), the same feed NeoLinguaMeet's player reads.
  var feed = attr("data-captions") || "https://translate.neoconference.app";
  feed = feed === "off" ? "" : feed.replace(/\/+$/, "");

  var STORE = "falftv:lang";
  var ATTRS = ["placeholder", "aria-label", "title"];
  var SKIP = "script,style,noscript,textarea,code,pre,[data-falftv-skip],[contenteditable]";
  var CHAT = ".chat-messages";

  var current = "en";
  var originalLang = doc.documentElement.getAttribute("lang") || "en";
  var originalTitle = doc.title;
  var texts = typeof WeakMap === "function" ? new WeakMap() : null;
  var attrsSeen = typeof WeakMap === "function" ? new WeakMap() : null;
  var dirSet = [];
  var observer = null;
  var pending = 0;
  var ui = null;

  /* --------------------------------------------------------- translating */

  function skipped(el) {
    if (!el || !el.closest) return true;
    if (el.closest(SKIP)) return true;
    // People's chat messages stay as written; the chat's own notices do not.
    var chat = el.closest(CHAT);
    return Boolean(chat && !el.closest(".system-message"));
  }

  function textNode(node) {
    var cur = node.nodeValue;
    var rec = texts.get(node);
    // The page wrote new words since: those are the original now.
    if (!rec || cur !== rec.shown) rec = { orig: cur, shown: cur };
    var out = current === "en" ? null : lookup(rec.orig, current);
    var next = out == null ? rec.orig : out;
    if (next !== cur) node.nodeValue = next;
    rec.shown = next;
    texts.set(node, rec);
    var el = node.parentNode;
    if (out != null && langInfo(current).dir === "rtl" && el && !el.hasAttribute("dir")) {
      el.setAttribute("dir", "auto");
      dirSet.push(el);
    }
  }

  function element(el) {
    var seen = attrsSeen.get(el) || {};
    for (var i = 0; i < ATTRS.length; i++) {
      var name = ATTRS[i];
      if (!el.hasAttribute(name)) continue;
      var cur = el.getAttribute(name);
      var rec = seen[name];
      if (!rec || cur !== rec.shown) rec = { orig: cur, shown: cur };
      var out = current === "en" ? null : lookup(rec.orig, current);
      var next = out == null ? rec.orig : out;
      if (next !== cur) el.setAttribute(name, next);
      rec.shown = next;
      seen[name] = rec;
    }
    attrsSeen.set(el, seen);
  }

  function pass() {
    pending = 0;
    if (!doc.body || !texts) return;
    if (observer) observer.disconnect();
    try {
      var walker = doc.createTreeWalker(doc.body, 4 /* NodeFilter.SHOW_TEXT */);
      var node;
      while ((node = walker.nextNode())) {
        if (!node.nodeValue || !/\S/.test(node.nodeValue)) continue;
        if (skipped(node.parentNode)) continue;
        textNode(node);
      }
      var els = doc.body.querySelectorAll("[placeholder],[aria-label],[title]");
      for (var i = 0; i < els.length; i++) if (!skipped(els[i])) element(els[i]);
      if (current === "en") {
        while (dirSet.length) dirSet.pop().removeAttribute("dir");
      }
      var m = /^(.*\S)\s*\|\s*FALF TV$/.exec(originalTitle);
      var titled = m && current !== "en" ? lookup(m[1], current) : null;
      doc.title = titled ? titled + " | FALF TV" : originalTitle;
      doc.documentElement.setAttribute("lang", current === "en" ? originalLang : current);
      // The player can come later (after signing in): captions start then.
      if (!cc.es && captionsFor(current)) {
        startCaptions();
        paintVoice();
      }
    } finally {
      if (observer) {
        observer.observe(doc.body, {
          childList: true,
          subtree: true,
          characterData: true,
          attributes: true,
          attributeFilter: ATTRS,
        });
      }
    }
  }

  function schedule() {
    if (!pending) pending = setTimeout(pass, 30);
  }

  /* ---------------------------------------------------------------- menu */

  function css() {
    if (doc.getElementById("falftv-lang-css")) return;
    var s = doc.createElement("style");
    s.id = "falftv-lang-css";
    s.textContent = [
      ".falftv-lang{display:inline-flex;align-items:center;gap:10px 14px;flex-wrap:wrap;font-family:var(--font-sans,system-ui,sans-serif);font-size:.875rem;color:#fff;letter-spacing:normal;text-transform:none}",
      ".falftv-lang label{display:inline-flex;align-items:center;gap:8px;font-weight:600;color:var(--on-dark-muted,#bcaed0)}",
      ".falftv-lang svg{width:18px;height:18px;flex:none}",
      ".falftv-lang select{appearance:auto;font:inherit;font-weight:600;color:#fff;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.28);border-radius:var(--r,8px);padding:6px 10px;min-height:36px;cursor:pointer}",
      ".falftv-lang select:focus-visible,.falftv-lang a:focus-visible{outline:2px solid var(--gold-bright,#f4b63f);outline-offset:2px}",
      ".falftv-lang option{color:#1f1430;background:#fff}",
      ".falftv-lang a{display:inline-flex;align-items:center;gap:8px;min-height:36px;padding:6px 14px;border-radius:var(--r,8px);background:var(--gold-bright,#f4b63f);color:var(--aubergine,#1d0b31);font-weight:700;text-decoration:none}",
      ".falftv-lang a:hover{background:var(--gold,#e3a92b)}",
      ".falftv-lang a[hidden]{display:none}",
      ".falftv-lang small{display:block;font-weight:500;font-size:.75rem;opacity:.8}",
      ".falftv-lang button{display:inline-flex;align-items:center;gap:8px;min-height:36px;padding:6px 12px;font:inherit;font-weight:600;color:#fff;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.28);border-radius:var(--r,8px);cursor:pointer}",
      ".falftv-lang button[aria-pressed=false]{opacity:.65;text-decoration:line-through}",
      ".falftv-lang button:focus-visible{outline:2px solid var(--gold-bright,#f4b63f);outline-offset:2px}",
      ".falftv-lang button[hidden]{display:none}",
      ".falftv-cc{position:absolute;left:0;right:0;bottom:12%;z-index:5;display:flex;justify-content:center;padding:0 4%;pointer-events:none}",
      ".falftv-cc[hidden]{display:none}",
      ".falftv-cc p{margin:0;max-width:min(960px,100%);padding:.35em .9em;border-radius:8px;background:rgba(0,0,0,.74);color:#fff;font:600 clamp(1rem,2.2vw,1.75rem)/1.35 var(--font-sans,system-ui,sans-serif);text-align:center;text-shadow:0 1px 2px rgba(0,0,0,.6)}",
      ".falftv-lang--float{position:fixed;left:16px;bottom:16px;z-index:900;padding:8px 12px;border-radius:12px;background:var(--aubergine,#1d0b31);box-shadow:0 10px 30px -12px rgba(0,0,0,.6)}",
      "@media print{.falftv-lang,.falftv-cc{display:none!important}}",
    ].join("\n");
    (doc.head || doc.documentElement).appendChild(s);
  }

  var GLOBE =
    '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z"/></svg>';
  var SPEAKER =
    '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9h4l5-4v14l-5-4H4z"/><path d="M16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12"/></svg>';
  var HEADPHONES =
    '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 15v-3a8 8 0 0 1 16 0v3"/><rect x="3" y="14" width="4" height="6" rx="1.5"/><rect x="17" y="14" width="4" height="6" rx="1.5"/></svg>';

  function build() {
    if (ui) return;
    css();
    var host = null;
    try {
      host = doc.querySelector(target || ".live-status-bar, .vod-status-bar");
    } catch (_e) {
      host = null;
    }
    var box = doc.createElement("div");
    box.className = "falftv-lang" + (host ? "" : " falftv-lang--float");
    box.setAttribute("data-falftv-skip", "");

    var label = doc.createElement("label");
    label.innerHTML = GLOBE; // fixed markup, no page or user text
    var labelText = doc.createElement("span");
    label.appendChild(labelText);
    var select = doc.createElement("select");
    select.id = "falftv-lang-select";
    label.setAttribute("for", select.id);
    LANGS.forEach(function (l) {
      var o = doc.createElement("option");
      o.value = l.code;
      o.textContent = l.name;
      o.setAttribute("lang", l.code);
      if (l.dir) o.setAttribute("dir", l.dir);
      select.appendChild(o);
    });
    select.addEventListener("change", function () {
      setLang(select.value, true);
    });

    var listen = doc.createElement("a");
    listen.target = "_blank";
    listen.rel = "noopener";
    listen.hidden = true;
    listen.innerHTML = HEADPHONES; // fixed markup
    var listenText = doc.createElement("span");
    var listenNote = doc.createElement("small");
    listenText.appendChild(doc.createTextNode(""));
    var wrap = doc.createElement("span");
    wrap.appendChild(listenText);
    wrap.appendChild(listenNote);
    listen.appendChild(wrap);

    var voice = doc.createElement("button");
    voice.type = "button";
    voice.hidden = true;
    voice.innerHTML = SPEAKER; // fixed markup
    var voiceText = doc.createElement("span");
    voice.appendChild(voiceText);
    voice.addEventListener("click", function () {
      cc.voice = !cc.voice;
      if (!cc.voice) quiet();
      paintVoice();
    });

    box.appendChild(label);
    box.appendChild(select);
    box.appendChild(voice);
    box.appendChild(listen);
    (host || doc.body).appendChild(box);
    ui = {
      box: box,
      select: select,
      labelText: labelText,
      voice: voice,
      voiceText: voiceText,
      listen: listen,
      listenText: listenText,
      listenNote: listenNote,
    };
  }

  function paintMenu() {
    if (!ui) return;
    var words = UI[current] || UI.en;
    var info = langInfo(current);
    ui.select.value = current;
    ui.labelText.textContent = words.language;
    ui.box.setAttribute("lang", current);
    ui.box.setAttribute("dir", info.dir || "ltr");
    var canListen = Boolean(room && info.listen && words.listen);
    ui.listen.hidden = !canListen;
    if (canListen) {
      ui.listen.href = base + "/video/dashboard?room=" + encodeURIComponent(room) + "&lang=" + current;
      ui.listenText.textContent = words.listen;
      ui.listenNote.textContent = words.listenNote;
    } else {
      ui.listen.removeAttribute("href");
      ui.listenText.textContent = "";
      ui.listenNote.textContent = "";
    }
    paintVoice();
  }

  function paintVoice() {
    if (!ui) return;
    var on = Boolean(cc.es);
    ui.voice.hidden = !on;
    ui.voice.setAttribute("aria-pressed", cc.voice ? "true" : "false");
    ui.voiceText.textContent = on ? (UI[current] || UI.en).voice || "" : "";
  }

  /* ------------------------------------------------------------ captions */

  // The caption over the player, the feed it comes from, and the voice.
  var cc = {
    es: null,
    box: null,
    line: null,
    video: null,
    voice: true,
    natural: true, // false once the natural voice is not to be had this visit
    spoken: 0,
    speaking: 0,
    gen: 0,
    hide: 0,
    volume: null,
    queue: [], // sentences to read, in order; the first is being read
    busy: false,
    audio: null,
  };

  function captionsFor(code) {
    var info = langInfo(code);
    return Boolean(feed && room && info && info.captions && typeof w.EventSource === "function");
  }

  // The programme's own sound dips while a caption is read, as on NeoLinguaMeet.
  function setSpeaking(n) {
    var was = cc.speaking > 0;
    cc.speaking = Math.max(0, n);
    var now = cc.speaking > 0;
    var v = cc.video;
    if (was === now || !v) return;
    if (now) {
      cc.volume = v.volume;
      v.volume = Math.min(v.volume, 0.25);
    } else if (cc.volume != null) {
      v.volume = cc.volume;
      cc.volume = null;
    }
  }

  // Stops whatever is being read, now, and forgets what was waiting.
  function quiet() {
    cc.gen += 1;
    var q = cc.queue;
    cc.queue = [];
    for (var i = 0; i < q.length; i++) {
      q[i].dropped = true;
      if (q[i].url) w.URL.revokeObjectURL(q[i].url);
    }
    if (cc.audio) {
      try {
        cc.audio.pause();
      } catch (_e) {
        /* already stopped */
      }
      cc.audio = null;
    }
    cc.busy = false;
    try {
      if (w.speechSynthesis) w.speechSynthesis.cancel();
    } catch (_e) {
      /* nothing to stop */
    }
    setSpeaking(0);
  }

  function naturalFor(lang) {
    var info = langInfo(lang);
    return Boolean(info && info.natural && cc.natural && typeof w.fetch === "function" && w.URL && w.URL.createObjectURL);
  }

  // The sentence in a natural voice, from NeoLinguaMeet; item.url stays empty
  // when there is none, and the browser's voice reads it instead.
  function fetchClip(item) {
    var url = base + "/api/video/speak?lang=" + encodeURIComponent(item.lang) + "&text=" + encodeURIComponent(item.text);
    return w
      .fetch(url)
      .then(function (r) {
        if (r.status === 200) {
          return r.blob().then(function (b) {
            if (!item.dropped) item.url = w.URL.createObjectURL(b);
          });
        }
        // Not to be had today (no key, not offered, the day's cap): stop asking.
        if (/^(language|not_configured|capped)$/.test(r.headers.get("X-Voice-Status") || "")) cc.natural = false;
      })
      .catch(function () {
        /* the browser's voice, this once */
      });
  }

  function speak(line, lang) {
    if (!cc.voice) return;
    if (typeof line.seq === "number") {
      if (line.seq <= cc.spoken) return;
      cc.spoken = line.seq;
    }
    var item = { text: line.text, lang: lang, url: null };
    item.ready = naturalFor(lang) ? fetchClip(item) : Promise.resolve();
    cc.queue.push(item);
    setSpeaking(cc.speaking + 1);
    // Fallen behind the speaker: drop the oldest waiting sentences, not the live ones.
    while (cc.queue.length > 4) {
      var dropped = cc.queue.splice(1, 1)[0];
      dropped.dropped = true;
      if (dropped.url) w.URL.revokeObjectURL(dropped.url);
      setSpeaking(cc.speaking - 1);
    }
    next();
  }

  // Reads the first waiting sentence, then the next, one at a time.
  function next() {
    if (cc.busy || !cc.queue.length) return;
    cc.busy = true;
    var item = cc.queue[0];
    var gen = cc.gen;
    item.ready.then(function () {
      if (gen !== cc.gen) return;
      var finished = false;
      function done(blocked) {
        if (finished || gen !== cc.gen) return;
        finished = true;
        cc.queue.shift();
        if (item.url) w.URL.revokeObjectURL(item.url);
        cc.audio = null;
        cc.busy = false;
        setSpeaking(cc.speaking - 1);
        // A browser that wants a click first: the button says the voice is
        // off, and pressing it is that click.
        if (blocked) {
          cc.voice = false;
          paintVoice();
          quiet();
          return;
        }
        next();
      }
      if (item.url) playClip(item, done);
      else readAloud(item, done);
    });
  }

  function playClip(item, done) {
    var a;
    try {
      a = new w.Audio(item.url);
    } catch (_e) {
      return readAloud(item, done);
    }
    cc.audio = a;
    a.onended = function () {
      done(false);
    };
    a.onerror = function () {
      done(false);
    };
    var p = a.play();
    if (p && typeof p.catch === "function") {
      p.catch(function (err) {
        done(Boolean(err && err.name === "NotAllowedError"));
      });
    }
  }

  function readAloud(item, done) {
    var synth = w.speechSynthesis;
    if (!synth || typeof w.SpeechSynthesisUtterance !== "function") return done(false);
    var u = new w.SpeechSynthesisUtterance(item.text);
    u.lang = item.lang;
    // Few browsers have an Igbo or Hausa voice; the default one reads it then.
    var voices = synth.getVoices ? synth.getVoices() : [];
    for (var i = 0; i < voices.length; i++) {
      if (String(voices[i].lang).toLowerCase().indexOf(item.lang) === 0) {
        u.voice = voices[i];
        break;
      }
    }
    u.rate = 1.05;
    u.onend = function () {
      done(false);
    };
    u.onerror = function (e) {
      done(Boolean(e && e.error === "not-allowed"));
    };
    try {
      synth.speak(u);
    } catch (_e) {
      done(false);
    }
  }

  function stopCaptions() {
    if (cc.es) cc.es.close();
    cc.es = null;
    clearTimeout(cc.hide);
    quiet();
    if (cc.box) cc.box.hidden = true;
  }

  function startCaptions() {
    stopCaptions();
    if (!captionsFor(current)) return;
    var video = doc.getElementById("livePlayer") || doc.querySelector("video");
    var host = video && video.parentElement;
    if (!host) return;
    if (!cc.box || cc.box.parentNode !== host) {
      if (cc.box && cc.box.parentNode) cc.box.parentNode.removeChild(cc.box);
      cc.box = doc.createElement("div");
      cc.box.className = "falftv-cc";
      cc.box.setAttribute("data-falftv-skip", "");
      cc.line = doc.createElement("p");
      cc.box.appendChild(cc.line);
      if (w.getComputedStyle && w.getComputedStyle(host).position === "static") host.style.position = "relative";
      host.appendChild(cc.box);
    }
    cc.video = video;
    cc.box.hidden = true;
    cc.box.setAttribute("lang", current);
    cc.spoken = 0;
    var lang = current;
    var es = new w.EventSource(feed + "/translations/" + encodeURIComponent(room) + "/" + encodeURIComponent(lang));
    cc.es = es;
    es.onmessage = function (ev) {
      if (cc.es !== es) return;
      var line;
      try {
        line = JSON.parse(ev.data);
      } catch (_e) {
        return;
      }
      if (!line || typeof line.text !== "string" || !/\S/.test(line.text)) return;
      cc.line.textContent = line.text;
      cc.box.hidden = false;
      // Gone when nobody has spoken for a while.
      clearTimeout(cc.hide);
      cc.hide = setTimeout(function () {
        if (cc.box) cc.box.hidden = true;
      }, 9000);
      if (line.final) speak(line, lang);
    };
    // EventSource reconnects by itself.
  }

  /* --------------------------------------------------------------- state */

  function setLang(code, remember) {
    var info = langInfo(code);
    if (!info) return;
    current = code;
    if (remember) {
      try {
        w.localStorage.setItem(STORE, code);
      } catch (_e) {
        /* private mode: this visit only */
      }
    }
    if (code !== "en" && !observer && typeof MutationObserver === "function") {
      observer = new MutationObserver(schedule);
    }
    startCaptions();
    paintMenu();
    pass();
  }

  function initial() {
    var fromLink = null;
    try {
      fromLink = new URLSearchParams(w.location.search).get("lang");
    } catch (_e) {
      fromLink = null;
    }
    if (fromLink && langInfo(fromLink.toLowerCase())) return fromLink.toLowerCase();
    try {
      var saved = w.localStorage.getItem(STORE);
      if (saved && langInfo(saved)) return saved;
    } catch (_e) {
      /* none kept */
    }
    return "en";
  }

  function start() {
    build();
    var code = initial();
    if (code === "en") paintMenu();
    else setLang(code, false);
  }

  if (doc.readyState === "loading") doc.addEventListener("DOMContentLoaded", start);
  else start();
})();
