# Changes

## 1.0.8

Russian commas

- A small network now reads the whole sentence and puts the commas. It closes what the rules only opened (кнопка которую ты добавил не работает → кнопка, которую ты добавил, не работает) and finds commas that need no special word: прочитав письмо я сразу ответил → прочитав письмо, я сразу ответил; программа судя по всему не видит сеть → программа, судя по всему, не видит сеть; хлеб молоко сыр и яйца → хлеб, молоко, сыр и яйца.
- In 4 691 public texts checked by editors, with all commas taken out, KLC puts back 5 543 of 8 609 commas; 1.0.7 put back 3 469. It adds 268 commas that the editors don't have (1.0.7 added 109), and about half of them are right all the same.
- Everyday openers get their comma: если что я дома → если что, я дома; как думаешь получится → как думаешь, получится; о привет → о, привет. Short forms count as the full words: кст я завтра не смогу → кст, я завтра не смогу; здарова ты где → здарова, ты где.
- So do questions inside a sentence: можете объяснить как это работает → можете объяснить, как это работает; ты знаешь где он живет → ты знаешь, где он живет.
- Commas that don't belong are removed: Он ответил, что, не придёт → Он ответил, что не придёт; сегодня, мы пойдем в кино → сегодня мы пойдем в кино. A click on the word brings the comma back.
- The dash before «это»: лучшая игра это шахматы → лучшая игра — это шахматы. Like a comma, it can be taken out with a click.

Russian: the sentence decides

- KLC now weighs every possible fix against the words around it. For this it has a table of which words go together, made from 612 million words of comments, questions, news and subtitles. The table and the networks take 9 MB, lie next to the dictionary and work offline.
- A real word typed for another one is found without a list of pairs: это осень смешно → это очень смешно, ели вам не нравится → если вам не нравится, живем в частом доме → живем в частном доме, погладил кожку → погладил кошку. When KLC is less sure, the word turns yellow and the other one is only an option.
- -тся and -ться: both forms are weighed against the words around. With every such ending in comments swapped on purpose KLC brings back 67% of them, 1.0.7 brought back 46%; in news it is 85% and 64%. если получиться напиши → если получится, напиши; как научится программировать → как научиться программировать; где находиться магазин → где находится магазин. Endings such as ые and ое (технические задание → техническое задание) and pairs such as нечего and ничего are found more often in the same way.
- When a misspelled word has several possible fixes, KLC takes the one that fits, and when none fits, it leaves the word alone.
- Two slips in one word are found more often, and so are mistakes in the first word of a sentence.
- A word cut by a space is joined again: зав тра → завтра, встре тимся → встретимся, пото му → потому. A space that slipped by a letter goes back: н ехочу → не хочу, ест ьидея → есть идея. With such slips made in comments on purpose KLC repairs 95% of the cut words (1.0.7 repaired 66%) and 80% of the slipped spaces (1.0.7 repaired 39%).
- A missing space is found next to short words too: я дажев магазине не был → я даже в магазине не был, ядумал, ты спишь → я думал, ты спишь. Before, KLC often dropped the letter (дажев → даже).
- что то gets its hyphen before «не» and at the end of a sentence too: у меня что то не работает → у меня что-то не работает.
- Glued particles: тогдато → тогда-то, давайка → давай-ка, откудаж → откуда ж.
- Words written as they sound: пользоваццо → пользоваться, касаецо → касается; ы after ж and ш is always fixed.
- Wrong verb endings: они смотрют → они смотрят, желаящих → желающих, он стригёт → он стрижёт, я ходю → я хожу, слышил → слышал. Of such endings made wrong on purpose KLC repairs 93%; 1.0.7 repaired 52% and often put another word instead.
- 180 more everyday mistakes: поехай → поезжай, ихний and егошний → их and его, были в кине → были в кино, наврятли → навряд ли, по другому нельзя → по-другому нельзя, придел терпения → предел терпения.
- On two public test sets with 6 115 sentences from comments and posts KLC now fixes 3 367 misspelled words, 1.0.7 fixed 3 041. Changes that the sets don't have went from 806 to 741, and many of those are real mistakes that nobody marked.

Fewer wrong changes

- 31 500 more word forms of chat, games, IT and trades and 40 000 more names are known. поинтер became принтер, фастапи became фастами, скамер became с камер, бустить became пустить. Of 3 454 such words 1.0.7 changed 163, now 14 are changed.
- 7 100 words of everyday talk and work (файл, код, скрипт) were rated too rare; now their mistakes are fixed first.
- кода stays кода: чем меньше кода придётся писать became чем меньше, когда придётся писать.
- Words with a star instead of a letter (п*здец) are left alone.
- No comma after просто, чисто, особенно and тупо before где, когда or чтобы: просто где взять время became просто, где взять время, now it stays as it is.
- A word that is repeated in the text in the same unusual spelling is taken for a term, not for a typo.
- 5 комнатных растений and 3 литровых банки stay as they are, they became 5-комнатных and 3-литровых.

English

- 41 600 names from the news and 7 000 more words are known. In 160 000 sentences of news KLC now changes 872, 1.0.7 changed 1 147; most of the changes left are real mistakes.
- A sentence in another language inside an English text is left alone.
- 320 more patterns of mistakes that learners make: do you know where is the station → do you know where the station is, i work like a programmer → I work as a programmer, i have two brother → I have two brothers, most of people → most people, despite of the rain → despite the rain, i didn't expected it → I didn't expect it.
- A space instead of an apostrophe: i m sorry → I'm sorry, it s ok → it's ok, he do nt know → he doesn't know.
- 255 more misspellings (begined → began, firstable → first of all), and their going home → they're going home.

Two Cyrillic layouts, neighbouring languages

- Ukrainian typed with the Russian layout on, and Russian typed with the Ukrainian one, is put right: дякую за пыдтримку → дякую за підтримку, Ти маэш це прийняти → Ти маєш це прийняти, я хотел чтобі ві біли дома → я хотел, чтобы вы были дома. The same for Belarusian: прывитанне, як справы → прывітанне, як справы. Of sentences turned like this on purpose KLC restores 92–94% of the Ukrainian ones, 94–96% of the Russian and 87% of the Belarusian; 1.0.7 left them as they were.
- English typed with the wrong one of the two is read too: in the Ukrainian pair ершы шы ф еуые → this is a test.
- A sentence in a neighbouring language is left alone. Of 3 000 Russian sentences in the Ukrainian pair 1.0.7 changed 22%, now KLC changes 4%; Ukrainian news in the Russian pair 8% and 1%, Bulgarian news in the Russian pair 76% and 11%, Russian in the Bulgarian pair 24% and 4%.
- A Russian ы in a Ukrainian sentence: у мене новый телефон і дуже гарный → у мене новий телефон і дуже гарний.

Accents in 16 languages

- Accents come back when only some of them are missing, not only in a text with none: Mă duc la piata să cumpăr paine → Mă duc la piață să cumpăr pâine, Perché la citta è così bella → Perché la città è così bella. The table shows how many missing accents KLC restores in sentences from the news. In all these tests together it spoils about one right word in 4 000.

| | All missing, 1.0.7 → now | Half missing, 1.0.7 → now |
|---|---|---|
| Croatian | 83% → 91% | 34% → 86% |
| Czech | 81% → 88% | 68% → 80% |
| French | 74% → 89% | 40% → 82% |
| German | 81% → 88% | 63% → 73% |
| Greek | 86% → 90% | 87% → 90% |
| Hungarian | 78% → 90% | 70% → 83% |
| Italian | 67% → 86% | 25% → 78% |
| Polish | 85% → 92% | 48% → 88% |
| Portuguese | 80% → 88% | 57% → 78% |
| Romanian | 64% → 86% | 9% → 81% |
| Spanish | 82% → 90% | 25% → 82% |
| Turkish | 80% → 93% | 75% → 88% |

- After an apostrophe too: l'annee → l'année, dell'universita → dell'università, c'e → c'è, jusqu'a → jusqu'à.
- Inside long words: Videokonferenzlosungen → Videokonferenzlösungen, vilagjarvanyugyi → világjárványügyi. Greek gets the second accent where it belongs: το διαβατηριο μου → το διαβατήριό μου.
- Endings after a number are left alone: 2016'da became 2016ida, 2024-es became 2024-és. Im Marz is Im März now, not Im Mary.
- A name without an accent stays in a text that has accents: Heinz Hoenig, Rishi Sunak.
- Portuguese is restored in the spelling the text is written in: economica → económica or econômica.

Other languages

- 5 500 ordinary words that 1.0.7 took for typos are left alone in 20 languages: exdiputado became diputado, letalidad became legalidad, zusammenzuhalten became zusammenhalten, fruchtige became richtige. So are 32 000 rare word forms that differ from another word only by an accent.
- 530 more patterns of common mistakes and 1 470 misspellings in Spanish, German, French, Italian, Polish, Portuguese, Ukrainian and Czech: Fazem dois anos → Faz dois anos, Haber si nos vemos → A ver si nos vemos, Quoiqu'il en soit → Quoi qu'il en soit, tą książkę → tę książkę.
- Verb forms that learners and children make up are among them: pedió → pidió, j'ai prendu → j'ai pris, geschreibt → geschrieben, wziełem → wziąłem.
- Ukrainian verb endings: вони бачуть → вони бачать, він робе → він робить, я ходю → я ходжу, вони люблють → вони люблять, що він говорит → що він говорить. Made wrong on purpose, 91% of them are repaired (1.0.7 repaired 26%). Russian sentences are left alone.
- A misspelling from the lists is fixed inside a sentence too when English has the same word: das ist standart → das ist Standard, faça asim mesmo → faça assim mesmo.
- Swiss spelling stays when the text has no ß at all: Die Massnahme war grossartig.
- Ukrainian words with a quotation mark for an apostrophe are fixed: об"єкт → об'єкт.
- Pairs that sound alike (ihn and in, hay and ahí) are swapped only with more evidence than before.

Korean

- Korean is the 47th language, 2-set layout. dkssudgktpdy → 안녕하세요, ㅗ디ㅣㅐ → hello, github에서 zhemfmf 받았다 → github에서 코드를 받았다. Of 1 841 test sentences typed with the English layout on it restores all but two.
- 180 common Korean mistakes are fixed: 되요 → 돼요, 몇일 → 며칠, 오랫만에 → 오랜만에, 역활 → 역할, 않 먹어요 → 안 먹어요. Other Korean words are not checked for typos.
- The window is translated into Korean, so it now speaks 36 languages.

Other

- One or two words in Latin letters get their Cyrillic or Greek row too: privet → привет, pryvit → привіт, blagodarya → благодаря, 8a pame → θα πάμε. Short Bulgarian and Greek sentences in Latin letters are left alone instead of half converted (Echemikyt e gotov became Ецхемикът е готож).
- KLC opens faster with Russian: the first check takes 0.39 s on the test machine instead of 0.47 s.
- When the window crashes, for example because a system library is missing, KLC says so and writes the reason to the log. Before, nothing appeared on the screen.

## 1.0.7

The words around

- KLC now reads the words around a word and fixes a real word typed for another one, in 17 languages. Russian: они вышли за приделы города → за пределы, флаг развивается на ветру → развевается, предвыборная компания → кампания, он пришел с роботы → с работы. English: better then ever → better than ever, loose weight → lose weight. German: ich weiß, das du → dass du. French: il a manger → il a mangé. For Russian there are 228 pairs of words that sound alike (посвятить and посветить, честь and часть).
- Commas in 22 languages, not only in Russian: Ukrainian Я думаю що → Я думаю, що, German Wenn du willst komme ich → Wenn du willst, komme ich, Polish Myślę że → Myślę, że, English Yes I know → Yes, I know, and also Belarusian, Czech, Slovak, Bulgarian, Hungarian, French, Spanish, Portuguese, Italian, Slovenian, Croatian, Serbian, Macedonian, Lithuanian, Latvian, Estonian and Romanian. KLC adds a comma only when it is sure, so it misses many, above all in French, Italian, Spanish, English and Romanian.
- Russian commas before an address and in more turns of speech: Привет Саша → Привет, Саша; Если хочешь приходи → Если хочешь, приходи. Wrong commas are gone from тем более что and кстати говоря.
- Common mistakes in phrases, about 3 200 patterns in 22 languages. English: an university → a university, he dont know → he doesn't know, I am student → I am a student, too much people → too many people. Russian: согласно договора → согласно договору, обоими руками → обеими руками, это более лучше → это лучше, у меня нет не друзей не денег → у меня нет ни друзей, ни денег. Ukrainian: самий кращий → найкращий. German: größer wie ich → größer als ich. Spanish: hubieron muchos problemas → hubo. Italian: se avrei tempo → se avessi tempo. Portuguese: para mim fazer → para eu fazer.

Split words and hyphens

- Words written apart are joined, and missing hyphens are added. Russian: соц сети → соцсети, тех поддержка → техподдержка, не кто → никто, на сколько это важно → насколько, 15 летний → 15-летний, два три дня → два-три дня, чай с льдом → чай со льдом; a mistake in one half of a word with a hyphen is found too (девченка-продавец → девчонка-продавец).
- The same in other languages. English: be cause → because, mother in law → mother-in-law, a part time job → a part-time job. German: Haupt Bahnhof → Hauptbahnhof, 60 jährige → 60-jährige, auf gehört → aufgehört. French: à ce moment là → à ce moment-là, as tu → as-tu, vingt deux → vingt-deux. Ukrainian: будь який → будь-який, як що → якщо. Polish: chciał bym → chciałbym. Czech: ne vím → nevím. Romanian: mi a spus → mi-a spus. And also Belarusian, Slovak, Spanish, Italian, Portuguese, Hungarian and Bulgarian.
- A stray space inside a word is found in 22 languages (Italian gr ande → grande, Turkish ta rafından → tarafından).

Fewer wrong changes

- A name at the start of a sentence is left alone much more often. Мерц заявил became Меры заявил, Aryna Sabalenka became Rayna Sabalenka, and Akor Adams became Amor Adams.
- Modern words are known: дипфейк, дроновод, самозапрет and релокант in Russian, шахед in Ukrainian, okupación in Spanish, and about 2 600 more in 21 languages.
- Russian: fewer wrong changes in edited text. в тихую погоду, ничего не известно, на совсем другие and деньги на счет суда stay as they are. In 14 000 sentences of news and Tatoeba KLC changed 371 before and now changes 140, and a third of those are missing commas.
- Russian: about 36 000 more words of chat, games and IT and 55 000 more word forms from news are known, so съелось, просрочился, мусоровозка, гепатолог or хочешь покодить are no longer "corrected". Misspelled words that had got into the dictionary are gone.
- Russian: long words are no longer cut in two when no one writes them that way (рендерили → рендер или, купончик → купон чик, замкомвзвода → замком взвода). A missing space between real words is still found (управлятьрасходами, всеголишь).
- Tweets, chat and Latin spellings of Serbian, Belarusian and Mongolian change far less often into something else.

Layout

- Letters typed with a dead key are read. ¿Cómo estás? typed with the English layout on comes out as +C'omo est'as_, and KLC used to leave it like that. This covers Spanish, Portuguese (Voc|e n\ao → Você não), French (for[et → forêt), Czech (Te+d → Teď), Slovak, German, Estonian, Turkish (h#al#a → hâlâ), Macedonian and Greek (ΐ), and also the layouts of Latin America and Brazil, the Latvian apostrophe layout and the Hungarian í key.
- In 17 languages with Latin letters KLC now looks at the whole line, so no words are left half typed in the middle of it: French qu → au, Hungarian 3` → 30, Lithuanian A6 → Aš, Italian per; → però, Croatian 'u → ću. Of 22 889 sentences typed with the English layout on it restores 97% in full; it was 65% (Spanish 6%, now 98%).
- Correct words are taken for the other layout less often: Hungarian Dunát became Dun't, Turkish Ofis became Of's, German US-Sänger became US'Sänger, Italian V-Team became V'Team.
- Vietnamese: VNI typed without a Vietnamese keyboard (Tie61ng Vie65t → Tiếng Việt) and text from the Vietnamese layout (T4i 0a7 → Tôi đã).
- Russian: KLC decides the layout of a whole line at once and knows which Latin words people really write inside Russian text. Before, поставь vps на debian became поставь мзы на debian, and rx 580 и ddr4 became rx 580 и ввк4. On 90 000 comments and chat messages it had never seen, KLC turned 2 509 Latin words into Cyrillic; now it does that to 57. Texts where Russian words became Latin: 270 before, 33 now. English typed in the Russian layout inside a Russian line is found more often. The price: a very short line typed in the wrong layout is missed a little more often.
- Russian abbreviations from the news (МСД, ЗАЭС, ТЦК) are known and stay Russian.

More mistakes found

- The first word of a sentence, a line or a message is now checked in every language: Зделай пожалуйста → Сделай, пожалуйста; Обнавил драйвер → Обновил драйвер.
- Common misspellings in 20 languages, 5 600 of them: Polish napewno → na pewno, Bulgarian незнам → не знам, Turkish herşey → her şey, Italian qual'è → qual è, German garnicht → gar nicht, Spanish haber si → a ver si, Ukrainian будьласка → будь ласка, Arabic إنشاء الله → إن شاء الله, and also Czech, Slovak, Serbian, Croatian, Macedonian, Slovenian, Romanian, Hungarian, Greek, French, Portuguese and Azerbaijani.
- Words written by ear are fixed in English and 17 other languages, also when only the last letters change: Polish muj samochud → mój samochód, Czech jazik → jazyk, Spanish nuebo → nuevo, Portuguese presizo → preciso, Bulgarian мъшки → мъжки, Croatian čovijek → čovjek, English companys → companies, Russian обратитса → обратиться.
- Russian: по моему ты не прав → по-моему, ты не прав; не верный пароль → неверный пароль; я не давно приехал → я недавно приехал; просвященный → просвещенный; 5го → 5-го, 90х → 90-х, 25лет → 25 лет, 80тыс → 80 тыс; places written with a mistake inside a sentence (в Екатеренбурге → в Екатеринбурге).
- German: nouns get their capital letter (Ich habe zwei hunde → Hunde), and nouns inside a sentence are checked too.
- Serbian in Latin letters: missing accents are restored (vec sam otisao → već sam otišao).
- Ukrainian: ь or ъ in place of an apostrophe is fixed (пьять → п'ять, компьютер → комп'ютер).
- Greek: ότι θες → ό,τι θες. Persian: می خواهم → می‌خواهم with a half-space. Arabic: a wrong hamza is fixed (إستخدام → استخدام). Italian: E' tardi, perche' → È tardi, perché.
- A fix no longer loses its accents (Polish bendzie became bedzie, now będzie).

Other

- Russian: long texts with many unknown words are checked faster (20 000 characters of news took 2.4 s, now 1.5 s).
- Greek in capitals stays without accents.
- Screen readers: the buttons, options, fixes and styles in the window have names and roles.
- English: about 2 000 more tech words are known.

## 1.0.6

- Greek: missing accents are restored (καλημερα → καλημέρα, ειναι → είναι, προιον → προϊόν). When two words differ only in the accent (αλλά and άλλα, ποτέ and πότε), the word turns yellow with both options, and so does Που or Πως at the start of a question (Πού, Πώς).
- Greek names typed without accents stay Greek (η Ασια → η Ασία, not η Asia).
- Russian, Ukrainian and Bulgarian written in Latin letters (privet, kak dela) are left as they are. KLC used to change a third of such Russian sentences, half of the Ukrainian ones and nearly all Bulgarian ones, often into nonsense: ochen → cohen, i → I, kto → лещ. A new row rewrites them in Cyrillic (privet kak dela → привет как дела); KLC suggests it but doesn't pick it on its own.
- In the Cyrillic, Greek and other non-Latin pairs, a sentence in Latin letters with almost no English words in it is no longer corrected as English (havo → havoc, bergan → began).
- Uzbek in Latin letters (the official alphabet) is left as it is in the Uzbek pair, and a row rewrites it in Cyrillic (Bugun havo juda issiq → Бугун ҳаво жуда иссиқ). KLC used to change 120 of 500 such sentences; now none.
- Greeklish is left as it is too, and a row rewrites it in Greek with accents (8a pame avrio → θα πάμε αύριο, efxaristo poli → ευχαριστώ πολύ). Before, KLC changed almost every Greeklish sentence into a mix of Greek and garbage (afto → αφτο, swsto → σςστο).
- Russian: ordinary chat words are switched to Latin letters much less often: РФ, вк, ЖК, мб, гифку, Гы-гы, 59-ФЗ stay as written. On 30 000 real comments KLC made 487 such changes before and 51 now.
- Azerbaijani and Turkish typed in the wrong layout: a word that ends in ş or ç before the full stop is fixed too (etmi.dir/ → etmişdir.). KLC used to take it for a web address.
- Azerbaijani: correct text is left alone more often. İran, İbrahim and İsa no longer turn into Iran, Ibrahim and Isa, and one English word no longer changes the punctuation of the whole sentence.
- German: E-Mail, U-Bahn, T-Shirt and C-Waffen are no longer changed to E'Mail and the like.
- Common English words with a hyphen or a number stay as they are in every pair: Wi-Fi no longer became Ви-Фи or Σι-Φι, GPT-4 no longer became ПЗЕ-4, v1.0.6 stays, and T-shirt no longer becomes T'shirt in French and Italian. In Hungarian, Merry Christmas! is no longer corrected to Jerry Christmas!. A Cyrillic abbreviation with a number typed in the wrong layout is still fixed (NJG-3 → ТОП-3).
- French, Italian and Portuguese: e-mail, terça-feira, fala-se, norte-americanos and Envoie-moi keep their hyphen. KLC used to change it to an apostrophe (e'mail, terça'feira), taking it for a key of a national layout; only real elisions (l', d', qu', dell', un'…) count now.
- Azerbaijani, Turkish, Hungarian and other languages with long word forms: a word typed in the wrong layout is fixed even when the dictionary lacks that exact form (qa,may;n → qaçmayın).
- French typed on an AZERTY keyboard with the English layout on: the full stop at the end is fixed too (Taipei< → Taipei.).
- Serbian in Latin letters: brackets stay brackets ([vlast] no longer turns into švlastđ), and Serbian words are not "corrected" into English (problema stays).
- Armenian: a word that starts with Փ typed as # is fixed in full (#ariz → Փարիզ).
- Georgian, Uyghur and other pairs: an English word is never half converted (Yes and SAGE stay as they are), and a native word is never half converted into Latin letters either (Pashto گونوکوک no longer became گ,k,;,;).
- Russian, Ukrainian, Greek, Hebrew and the other non-Latin pairs: an abbreviation in capitals after an English word stays English (Do they watch TV? no longer becomes Do they watch ЕМ,).
- Line breaks and tabs between words are kept when KLC fixes something around them.
- A space after a comma is added only between two real words (gəldi,sonra → gəldi, sonra), so a word typed in the wrong layout with a comma inside is no longer split in two.
- A long message at the top of the window now wraps onto a second line instead of running under the Settings button (it happened in Russian, Greek and other languages when KLC also pointed at a sentence starting with a small letter).
- The check is faster. Hungarian and Czech take about 0.15 s instead of 0.5–1.3 s, other languages under 0.25 s. The longest text KLC accepts (200 000 characters) takes under a second: Russian used to take 28 s, and long Greek text typed in the wrong layout failed.
- Turkish and Azerbaijani: a capital I typed for İ is fixed (Iyi → İyi, Istanbul → İstanbul). The Turkish dictionary lost about 160 wrong i/ı forms, so Isik now becomes Işık, not İşık.
- Hebrew: a final letter written in its middle form is fixed (שלומ → שלום, אותכ → אותך).
- Greek: a final σ is fixed (κόσμοσ → κόσμος).
- Vietnamese Telex works again (Vieejt Nam → Việt Nam, Xin chaof → Xin chào).
- Text typed without accents keeps its punctuation: Turkish nasilsin? no longer ends with a colon, and German hallo! no longer turns into hallo+.
- A correct word is no longer switched to another layout when the result is only a word ending (Turkish isi became nin).
- New README in English and Russian, with a new demo.

## 1.0.5 and earlier

See the [releases page](https://github.com/SatoshiMota/klc/releases).
