// User-facing messages from the shared code and the add-in's task pane, in
// English and Japanese. mermaid's own error messages stay in English.

export type Locale = "en" | "ja";

const EN = {
  pleaseRenderFirst: "Please render first",
  diagramChanged: "Diagram changed. Try again.",
  sheetChanged: "The sheet was switched during the insertion, so the diagram was not inserted. Try again.",
  shapesFlowchartOnly: "Shapes format supports flowcharts only.",
  sizeUnknown: "The diagram's size is unknown.",
  svgLoadFailed: "Failed to load SVG image.",
  previewHint: "Type Mermaid code, or start from {menu}",
  tableTwoColumns: "Select at least two columns.",
  tableEmpty: "The selection is empty.",
  tableNoDataRows: "The selection has no data rows.",
  tableTaskEmpty: "Row {row}: the task name is empty.",
  tableStartNotDate: "Row {row}: the start must be a date.",
  tableEndInvalid: "Row {row}: the end must be a date or a number of days.",
  tableValueNotNumber: "Row {row}: the value must be a number.",
  textEmpty: "Enter some text.",
  textNotMessage: 'Line {line}: write a message as "A -> B: message".',
  // Diagram types (templates, From cells, From text)
  typeFlowchart: "Flowchart",
  typeSequence: "Sequence",
  typeClass: "Class",
  typeState: "State",
  typeEr: "Entity relationship",
  typeGantt: "Gantt",
  typePie: "Pie",
  typeMindmap: "Mindmap",
  typeTimeline: "Timeline",
  // Task pane
  ribbonTemplateMenu: "Diagrams > Template on the ribbon",
  labelDiagram: "Diagram",
  // The inserted diagram in the list, until Excel tells its name.
  insertedDiagram: "Diagram",
  diagramSelectLabel: "Select Mermaid diagram in active sheet",
  noDiagramSelected: "(No diagram selected)",
  loadConfirm: 'Load "{name}"? The code in the editor has unsaved changes and will be replaced.',
  buttonLoad: "Replace",
  buttonReplace: "Replace",
  buttonKeep: "Keep",
  codeLabel: "Mermaid code",
  splitterLabel: "Resize editor",
  labelSize: "Size",
  sizeLabel: "Output size",
  sizeWidth: "Width (pt)",
  widthLabel: "Width in points",
  keepCurrentSize: "Keep current size",
  formatLabel: "Output format",
  formatSvgOffice: "SVG (for shape conversion)",
  formatShapes: "Shapes (editable)",
  buttonInsert: "Insert to Excel",
  buttonDownload: "Download",
  goToLine: "Go to line {line}",
  renderError: "Render error: {message}",
  insertError: "Insert error: {message}",
  downloadError: "Download error: {message}",
  generateError: "Generate error: {message}",
  enterWidth: "Enter a width greater than 0.",
  shapesCannotBeDownloaded: "Shapes cannot be downloaded.",
  svgNotSupported: "SVG insertion is not supported in this version of Excel. Use PNG or JPEG.",
  diagramNoLongerExists: "Selected diagram no longer exists.",
  diagramHasNoShapes: "The diagram has no shapes.",
  insertedShapeUnknown: "Could not identify the inserted shape.",
  selectCellRange: "Select a cell range on the sheet.",
  selectionTooManyRows: "The selection has more than {max} rows.",
  fromTextTitle: "Diagram from text",
  fromTextHint: "Write steps (one per line or sentence), arrows (A -> B), an indented list, or messages (A -> B: message).",
  fromTextKind: "Diagram",
  fromTextAuto: "Auto",
  buttonCreate: "Create",
  buttonClose: "Close",
  buttonCancel: "Cancel",
  fromTextUseAi: "Use AI (runs in this browser)",
  fromTextHintAi: "Write what the diagram should show in plain sentences: steps and branches, who sends what to whom, or tasks with dates. A small AI model in this browser makes the diagram; nothing is sent anywhere.",
  aiDownloadConfirm: "The AI model ({size} MB) is downloaded once from this add-in's site and kept in this browser. Your text is never sent.",
  aiUpdateConfirm: "A new version of the AI model ({size} MB) is available. It is downloaded once from this add-in's site and replaces the old one in this browser. Your text is never sent.",
  aiDownloading: "Downloading the AI model... {percent}%",
  aiGenerating: "Creating with AI...",
  aiError: "AI could not create a diagram: {message}",
  aiNoCode: "The answer had no Mermaid code.",
  aiTextTooLong: "The text is too long for the AI. Shorten it or split it into several diagrams.",
  aiEditorChanged: "The diagram is ready, but the editor was changed meanwhile. Replace its code?",
};

export type MessageId = keyof typeof EN;

const JA: Record<MessageId, string> = {
  pleaseRenderFirst: "先に図を描画してください",
  diagramChanged: "図が変わりました。もう一度実行してください。",
  sheetChanged: "挿入中にシートが切り替わったため、図を挿入しませんでした。もう一度実行してください。",
  shapesFlowchartOnly: "「Excel の図形」形式はフローチャートだけに対応しています。",
  sizeUnknown: "図の大きさが分かりません。",
  svgLoadFailed: "SVG 画像を読み込めませんでした。",
  previewHint: "Mermaid のコードを入力するか、{menu} から始めてください",
  tableTwoColumns: "2 列以上を選択してください。",
  tableEmpty: "選択範囲が空です。",
  tableNoDataRows: "選択範囲にデータの行がありません。",
  tableTaskEmpty: "{row} 行目: タスク名が空です。",
  tableStartNotDate: "{row} 行目: 開始は日付にしてください。",
  tableEndInvalid: "{row} 行目: 終了は日付か日数にしてください。",
  tableValueNotNumber: "{row} 行目: 値は数値にしてください。",
  textEmpty: "文章を入力してください。",
  textNotMessage: "{line} 行目: 「A → B: メッセージ」か「AがBに〇〇する」の形で書いてください。",
  typeFlowchart: "フローチャート",
  typeSequence: "シーケンス図",
  typeClass: "クラス図",
  typeState: "状態遷移図",
  typeEr: "ER 図",
  typeGantt: "ガントチャート",
  typePie: "円グラフ",
  typeMindmap: "マインドマップ",
  typeTimeline: "タイムライン",
  ribbonTemplateMenu: "リボンの [ダイアグラム] > [テンプレート]",
  labelDiagram: "編集する図",
  insertedDiagram: "図",
  diagramSelectLabel: "アクティブ シートの Mermaid の図を選択",
  noDiagramSelected: "(新しい図)",
  loadConfirm: "「{name}」を読み込みますか? 入力欄のコードには保存していない変更があり、置き換えられます。",
  buttonLoad: "読み込む",
  buttonReplace: "置き換える",
  buttonKeep: "キャンセル",
  codeLabel: "Mermaid のコード",
  splitterLabel: "入力欄の大きさを変更",
  labelSize: "サイズ",
  sizeLabel: "出力サイズ",
  sizeWidth: "幅 (pt)",
  widthLabel: "幅 (ポイント)",
  keepCurrentSize: "現在のサイズを維持",
  formatLabel: "出力形式",
  formatSvgOffice: "SVG（図形に変換する用）",
  formatShapes: "Excel の図形（編集可能）",
  buttonInsert: "Excel に挿入",
  buttonDownload: "ダウンロード",
  goToLine: "{line} 行目へ移動",
  renderError: "描画エラー: {message}",
  insertError: "挿入エラー: {message}",
  downloadError: "ダウンロード エラー: {message}",
  generateError: "生成エラー: {message}",
  enterWidth: "0 より大きい幅を入力してください。",
  shapesCannotBeDownloaded: "「Excel の図形」形式はダウンロードできません。",
  svgNotSupported: "この Excel では SVG を挿入できません。PNG か JPEG を使ってください。",
  diagramNoLongerExists: "選択した図はもうありません。",
  diagramHasNoShapes: "図に図形がありません。",
  insertedShapeUnknown: "挿入した図形を特定できませんでした。",
  selectCellRange: "シートでセル範囲を選択してください。",
  selectionTooManyRows: "選択範囲が {max} 行を超えています。",
  fromTextTitle: "文章から図を作成",
  fromTextHint: "手順（1 行か 1 文ごと）、矢印（A → B）、字下げした箇条書き、メッセージ（AがBに〇〇する、A → B: メッセージ）を図にします。",
  fromTextKind: "図の種類",
  fromTextAuto: "自動",
  buttonCreate: "作成",
  buttonClose: "閉じる",
  buttonCancel: "キャンセル",
  fromTextUseAi: "AI で作る（このブラウザーの中で動きます）",
  fromTextHintAi: "図にしたい内容を普通の文章で書いてください。手順と分岐、誰が誰に何を送るか、日付つきの作業などを図にします。このブラウザーの中の小さな AI が作り、外へは何も送りません。",
  aiDownloadConfirm: "AI のモデル（{size} MB）を、このアドインのサイトから一度だけダウンロードし、このブラウザーに保存します。入力した文章は送信しません。",
  aiUpdateConfirm: "AI のモデルが新しくなりました（{size} MB）。このアドインのサイトから一度だけダウンロードし、このブラウザーにある古いモデルと入れ替えます。入力した文章は送信しません。",
  aiDownloading: "AI のモデルをダウンロード中... {percent}%",
  aiGenerating: "AI で作成中...",
  aiError: "AI で作れませんでした: {message}",
  aiNoCode: "答えに Mermaid のコードがありませんでした。",
  aiTextTooLong: "文章が AI には長すぎます。短くするか、いくつかの図に分けてください。",
  aiEditorChanged: "図ができましたが、そのあいだに入力欄が変わりました。入力欄のコードを置き換えますか?",
};

export const MESSAGES: Record<Locale, Record<MessageId, string>> = { en: EN, ja: JA };

let current: Locale = "en";

export function setLocale(locale: Locale) {
  current = locale;
}

export function getLocale(): Locale {
  return current;
}

/** "ja" for Japanese language tags such as "ja-JP", otherwise "en". */
export function toLocale(language: string | undefined): Locale {
  return /^ja\b/i.test(language ?? "") ? "ja" : "en";
}

/** The message in the current locale, with {name} placeholders filled in. */
export function t(id: MessageId, params: Record<string, string | number> = {}): string {
  return MESSAGES[current][id].replace(/\{(\w+)\}/g, (match, name: string) =>
    name in params ? String(params[name]) : match,
  );
}
