# Changes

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
