# Changes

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
