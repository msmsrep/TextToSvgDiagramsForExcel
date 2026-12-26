# TextToMermaidEval

文章から Mermaid を作る処理を `cases.ja.json`（日本語 150 件）と `cases.en.json`（英語 90 件）で測るツール。ルールベース（`src/core/textToMermaid.ts`）と、ONNX Runtime GenAI で動かすローカルモデル（`src/TextToSvgDiagramsForExcel.Generation`）を比べる。

- コードの検証は `scripts/mermaid-validate.mjs`（Node で `mermaid.parse`）を標準入出力でつないで行う。サーバーは立てず、外へ通信もしない。
- 結果は `desktop/out/eval/<日時>.json`（生成したコードとモデルの回答全文）と `.md`（表）に保存する。

## 実行

```bash
# ルールベースだけ
dotnet run --project desktop/tools/TextToMermaidEval

# ローカルモデルも測る（作り直しは最大 2 回）
dotnet run --project desktop/tools/TextToMermaidEval -c Release -- --model desktop/models/mermaid-0.8b-jaen7r64-s3-qat128 --repairs 2
```

英語のケースで測るときは `--cases` を付ける。正解は、同じフォルダの `references.en.txt` を使う（`cases.<言語>.json` に `references.<言語>.txt` が対応する）。

```bash
dotnet run --project desktop/tools/TextToMermaidEval -c Release -- --cases desktop/tools/TextToMermaidEval/cases.en.json --model desktop/models/mermaid-0.8b-jaen7r64-s3-qat128 --repairs 0
```

使うモデルは、この用途に学習させた `mermaid-0.8b-jaen7r64-s3-qat128`（作り方は `desktop/tools/MermaidTraining/README.md`）。フォルダに `text-to-mermaid.json` があれば、指示や例を付けずに文章だけを送る。

## 指標

| 列 | 意味 |
|---|---|
| valid | mermaid が読めたコードの数 |
| valid & right type | そのうち期待した図の種類（flowchart / sequence / gantt）のもの |
| structure | 種類が合ったうえで、文章にある分岐（フローチャート）、参加者（シーケンス図）、作業（ガント）が、ケースに書いた数以上あるものの数。分岐は、2 つ以上の行き先へ矢印が出ているノードを数える |
| content | 正解の図（`references.ja.txt`）と中身がどれだけ合うか。0〜1 の平均。読めない答えと種類の違う答えは 0（下の「中身の採点」） |
| conditions | フローチャートの分岐で、正解と同じ矢印についた条件（「はい」「いいえ」など）が正解と合った数 |
| valid on 1st try | 作り直しなしで読めた数 |
| keyword recall | 期待する語（`keywords`）がコードに含まれた割合。内容の目安で、分岐の正しさまでは見ない |
| foreign words | 文章にない語がラベルに出たケースの数。固有名詞の写し間違い（「GitHub」→「GraphQL」）と、つづりの崩れ（「Reqest」）を見る（下の「文章にない語」） |
| avg s / max s | 1 件あたりの時間（作り直しを含む） |

`structure` は数が足りているかを見るだけで、分岐の向きや並びの正しさまでは見ない。そこは `content` と `conditions` で見る。

## 中身の採点（`content`）

`references.ja.txt` に、ケースごとの正解の図を置く（`=== ケースの id` の下に Mermaid のコード。書き方は学習データと同じ）。作られた図と正解の図をどちらも mermaid のパーサーで読み、ID ではなくラベルの言葉で対応づけて比べる（`scripts/mermaid-graph.mjs`）。

| 種類 | 比べるもの |
|---|---|
| フローチャート | （ノードの一致）×（矢印の一致）。矢印は、両方の図にあるノードどうしのつながりで比べる。片方にしかないノードは飛ばしてつなぐので、1 つの手順を 2 つに分けただけなら矢印では減点しない（ノードの一致で少し減る） |
| シーケンス図 | 順番を保ったまま対応するメッセージの割合。送り手と受け手が同じなら 0.5、文言が近いほど 1 に近づく。`alt` / `opt` / `loop` / `par` も 1 つとして数える |
| ガント | 作業ごとに、名前・開始日・終了日が合った割合（`after` は日付に直してから比べる）。日だけの作業は節目でも 1 日の作業でもよい。28 日以上の作業は終了日の 1 日の差を許す（「1か月」は 30 日でも 31 日でもよい） |

- どれも適合率と再現率から F1 を出す。余計なものを足しても、必要なものを落としても下がる。
- ラベルは、ひらがなを除いた文字（漢字・カタカナ・英数字）が順にどれだけ共通するかで対応づける。「在庫を確認する」と「在庫確認」は同じとみなす。片方がもう片方を含むとき（「アプリ」と「フードデリバリーのアプリ」）も同じとみなす。
- 英語のラベル（日本語の文字がなく、どちらかが 2 語以上）は、文字ではなく語で比べる。a / the / to などの小さい語を除き、語尾（-s、-ed、-ing）を落として、順番によらず共通する語の割合を見る。"Check stock" と "Stock check"、"Approve the refund" と "Refund approval" は同じとみなす。日本語のラベルの採点は変わらない（採用中のモデルの結果を採点し直して、0.807 と 116/130 のままであることを確かめた）。
- `conditions` は、「はい」と「いいえ」が逆になっていないかを見る。英語では not / no / out of / fail / reject などを否定として扱う。問いの否定が逆のとき（「不備がある？」と「不備がない？」）は答えも逆で合っているとみなす。「はい」と「在庫あり」のように比べられない組は数えない。
- 正解は 1 つの読み方にすぎない。文章があいまいなケースでは、正しい図でも満点にならないことがある。値そのものより、モデルどうしの差を見る。
- ツールは始めに正解を確かめる（読めること、種類、`structure` の数、自分自身と比べて満点になること）。合わないものがあれば止まる。

保存済みの結果を、モデルを動かさずに採点し直せる（正解や採点を変えたあとに使う）。

```bash
dotnet run --project desktop/tools/TextToMermaidEval -c Release -- --rescore desktop/out/eval/<日時>.json
```

- `--kind given` を付けると、ケースの図の種類を指定して作らせる（アプリで種類を選んだときと同じ）。付けなければ種類もモデルが選ぶ。
- 学習済みのモデルの作り直しは、種類をモデルが選んだときは、まずその種類を付けてもう一度出す（温度 0）。それでも読めないときと、種類を指定したときは、同じ依頼を温度 0.7 でもう一度出す（毎回結果が変わる）。モデルそのものを比べるときは `--repairs 0` にする。アプリは最大 2 回作り直させる。
- 英語のケースは 90 件（フローチャート 50、シーケンス 28、ガント 12）。日本語のケースの翻訳ではなく、同じ型（分岐のある業務、システムや担当者が出てくる手順、機器の動きや状態の移り変わり、主語のない短い手順、矢印・箇条書き・番号つき、階層、やり取り、日程）を英語で書き起こした。正解の書き方は日本語と同じで、分岐は "Yes" / "No"。
- 日本語のケースは 150 件（フローチャート 82、シーケンス 48、ガント 20）。2026-11-13 に足した 50 件は、小さいモデルが種類を取り違えやすい文章（システムや担当者が出てくる手順、機器の動き、状態の移り変わり、矢印や箇条書き、手順のように読めるやり取り）。
- `--grammar off` を付けると、学習済みのモデルを `MermaidGrammar` で縛らずに作らせる（既定は縛る。アプリと同じ）。
- `--ff on` を付けると、文法が 1 通りしか許さないトークンを早送りする（既定は切。アプリと同じ）。

## 文章にない語（`foreign words`）

- 日本語の文章では、ラベルの中の 3 文字以上の英字とカタカナの語のうち、文章にも正解の図にもないものを数える。漢字に化けたもの（「SAML」→「サ姆」）は拾えない。
- 英語の文章では、言い換え（"sent" → "Send"）を拾わないように、英語のケースと正解のどれかに出てくる語は数えない。途中に大文字のある語（"GraphQL"）は、ほかのケースにあっても数える。ふつうの言い換えが少し混ざるので、値そのものより、モデルどうしの差を見る。

## 長文と固有名詞のケース（`cases.long.*.json`、`cases.names.*.json`）

2026-12-24 に足した。ふだんの評価は短い文章（日本語は最長 131 字）だけなので、別の組にした。ふだんの評価の値は、これまでの結果とそのまま比べられる。

| 組 | 件数 | 中身 |
|---|---|---|
| `long.ja` / `long.en` | 16 / 10 | 日本語 322〜380 字、英語 728〜959 字。1 つの図に手順・やり取り・作業が 10〜20 |
| `names.ja` / `names.en` | 16 / 10 | 製品名、会社名、人名、型番の多い短い文章。`keywords` は写すべき名前なので、`keyword recall` が名前を正しく写せた割合になる |

外したケースを見て学習データを足してよい（取り置きのケースとは違う）。件数が少ないので、幅は広い。

## アドイン版を測る（`web/`）

アドイン版は WebGPU で動き、文法の縛りもないので、デスクトップ版とは答えが違う。アドインと同じコード（Worker、作り直し、`mermaid.parse`）でケースを解き、同じ採点をする。

```bash
npm run build:dev
node desktop/tools/TextToMermaidEval/web/serve.mjs
```

表示されたアドレスを WebGPU のあるブラウザーで開く。`?cases=ja,long.ja` のように組を選ぶ。答えは組ごとに `desktop/out/eval/web/<組>.json` に入る。サーバーはこの PC からしか見えない。

```bash
dotnet run --project desktop/tools/TextToMermaidEval -c Release -- --cases desktop/tools/TextToMermaidEval/cases.long.ja.json --answers desktop/out/eval/web/long.ja.json
```

## 誤差の幅と、2 つの結果の比べ方

`content` の列の括弧の中は、95% の幅。ケースを選び直したとき（同じ件数を、重なりを許して 4,000 回引き直す）に平均が動く範囲で、150 件ではおよそ ±0.03、24 件では ±0.1 になる。

2 つのモデルや設定を比べるときは、同じケースの差を見る `--compare` を使う（モデルは動かさない。それぞれのファイルの最後の結果、つまりモデルの結果を比べる）。

```bash
dotnet run --project desktop/tools/TextToMermaidEval -c Release -- --compare desktop/out/eval/<前>.json desktop/out/eval/<後>.json
```

差の平均と、その 95% の幅が出る。幅が 0 をまたぐときは「within chance」で、良くなったとも悪くなったとも言えない。たとえば `jaen2` → `jaen3`（日本語）は +0.015（−0.012〜+0.043）で誤差の範囲。24 層 → 16 層は −0.116（−0.160〜−0.074）ではっきり悪い。

## 複数の答えから選ぶ（`consensus.mjs`）

`--samples 4` を付けると、いつもの答えのほかに、温度 0.7（`--sample-temp` で変える）の答えを 4 つ作って保存する。`consensus.mjs` は、ほかの答えと最も似たものを選んだときの `content` を出す。結果は [MermaidTraining](../MermaidTraining/README.md) に書いた（不採用）。

```powershell
dotnet run --project desktop/tools/TextToMermaidEval -c Release -- --model <フォルダー> --samples 4
node desktop/tools/TextToMermaidEval/consensus.mjs <保存した .json> desktop/tools/TextToMermaidEval/references.ja.txt
```

## 取り置きのケース（`cases.holdout.*.json`）

日本語 40 件（フローチャート 22、シーケンス 12、ガント 6）と英語 24 件（13、8、3）。これまでの評価で外したケースに合わせて学習データを足してきたため、評価のケースに合わせ込んでいないかを確かめるために作った（2026-11-19）。

- 長文の取り置き（`cases.holdout.long.*.json`、日本語 8 件と英語 6 件）は 2026-12-24 に足した。長い学習データを足し始めたので、その採用を決めるときにだけ使う。
- 採用を決める前の確認にだけ使う。外したケースを見て学習データを足すのは、ふだんの評価（`cases.ja.json` と `cases.en.json`）だけにする。取り置きのケースに合わせて足すと、確かめる役に立たなくなる。
- 型はふだんの評価と同じ（分岐、3 つ以上に分かれる分岐、繰り返し、「先に」「〜の前に」、状態の移り変わり、矢印・箇条書き・番号つき、階層、仲介役を通すやり取り、`alt` / `opt` / `loop`、並行と節目のあるガント）。題材は、学習データとふだんの評価のどちらとも重ならないものにした（文章の 3 文字の並びの重なり（Jaccard）がどれとも 0.25 未満）。
- `make_data.py` は `cases.*.json` をすべて読むので、取り置きのケースに似た組も学習データから落とされる。

```bash
dotnet run --project desktop/tools/TextToMermaidEval -c Release -- --cases desktop/tools/TextToMermaidEval/cases.holdout.ja.json --model desktop/models/mermaid-0.8b-jaen3 --repairs 2
```

`mermaid-0.8b-jaen3`（文法なし、作り直しあり）の結果: 日本語 0.835（0.775〜0.889）、英語 0.860（0.757〜0.942）。ふだんの評価（0.822、0.861）と同じ水準で、評価のケースへの合わせ込みは見えない。

## モデルの用意（`desktop/models/`、Git の管理外）

ONNX Runtime GenAI の形式（`genai_config.json` のあるフォルダ）が要る。

### Qwen3.5-2B / 4B（Apache 2.0、比べる用）

genai 形式の配布がないため、model builder で int4 に変換する。
- builder に `-m` でモデル名を渡すと Hugging Face のトークンを求められる。そのため、重みは先に `hf download` で取得し、`-i` でフォルダを渡す。
- Qwen3.5 は画像も扱うモデルなので、`text_only=true` を付けて文章の部分だけを変換する。
- `exclude_mtp=true` も付けて、投機的デコード用の MTP ヘッドを外す。付けないと、読み込むときに "GetMemoryInfo for CPU should not be used." で失敗する（0.19.0、CPU で確認）。

```bash
py -3.12 -m venv desktop/out/venv
desktop/out/venv/Scripts/pip install torch --index-url https://download.pytorch.org/whl/cpu
desktop/out/venv/Scripts/pip install onnxruntime-genai==0.19.0 transformers huggingface_hub onnx onnx_ir
desktop/out/venv/Scripts/hf download Qwen/Qwen3.5-2B --local-dir desktop/out/hf/Qwen3.5-2B
desktop/out/venv/Scripts/python -m onnxruntime_genai.models.builder -i desktop/out/hf/Qwen3.5-2B -o desktop/models/qwen3.5-2b -p int4 -e cpu -c desktop/out/hf/cache --extra_options int4_accuracy_level=4 text_only=true exclude_mtp=true
```

4B は、上の 2 か所の `2B` を `4B` に、`2b` を `4b` に変えて実行する。

### Phi-4-mini-instruct（MIT）

Microsoft が genai 形式で配布している。

```bash
desktop/out/venv/Scripts/pip install huggingface_hub
desktop/out/venv/Scripts/hf download microsoft/Phi-4-mini-instruct-onnx --include "cpu_and_mobile/cpu-int4-rtn-block-32-acc-level-4/*" --local-dir desktop/out/phi4
```

`desktop/out/phi4/cpu_and_mobile/cpu-int4-rtn-block-32-acc-level-4` を `--model` に渡す。
